import { get, nowIso, run, tx, uuid } from "@/lib/db";
import {
  emptyDNA, zTravelerDNA, type DNAPatch, type TravelerDNA,
} from "./dna";

/**
 * Traveler DNA 的持久化与增量合并。
 *
 * ★ 只从用户明说的话里更新。每个字段都必须附一句用户原话，
 *   而且那句话要能在本轮用户消息里【真的找到】——模型编出来的「用户说不喜欢人多」
 *   会被直接丢掉。这是对主观抽取做确定性校验，和管线里
 *   「模型不许编车次」是同一个思路。
 */

/** 已体验清单上限，避免无限膨胀。 */
const MAX_EXPERIENCED = 200;

interface ProfileRow {
  user_id: string;
  dna: string;
  version: number;
  created_at: string;
  updated_at: string;
}

export function loadDNA(userId: string): TravelerDNA {
  const row = get<ProfileRow>("select * from traveler_profiles where user_id = ?", userId);
  if (!row) return emptyDNA(nowIso());
  const parsed = zTravelerDNA.safeParse(JSON.parse(row.dna));
  // 结构升级或数据损坏时退回空画像，而不是让整条链路崩掉
  return parsed.success ? parsed.data : emptyDNA(nowIso());
}

export function saveDNA(userId: string, dna: TravelerDNA): void {
  const ts = nowIso();
  run(
    `insert into traveler_profiles (user_id, dna, version, created_at, updated_at)
     values (?,?,?,?,?)
     on conflict(user_id) do update set
       dna = excluded.dna, version = traveler_profiles.version + 1, updated_at = excluded.updated_at`,
    userId, JSON.stringify({ ...dna, updatedAt: ts }), 1, ts, ts,
  );
}

/** 归一化后比对，容忍标点与空白差异。 */
function normalize(text: string): string {
  return text.toLowerCase().replace(/[\s，。！？、,.!?"'「」“”]/g, "");
}

/**
 * 出处校验：这句原话必须真的出现在用户本轮说过的内容里。
 * 找不到就说明是模型自己脑补的，该字段不予采纳。
 */
export function evidenceIsGrounded(quote: string, userMessages: string[]): boolean {
  const needle = normalize(quote);
  if (needle.length < 2) return false;
  return userMessages.some((m) => normalize(m).includes(needle));
}

export interface MergeResult {
  dna: TravelerDNA;
  /** 实际被采纳的字段 */
  applied: string[];
  /** 因为找不到出处被丢弃的字段 */
  rejected: { field: string; quote: string }[];
}

/**
 * 把模型给的增量合并进画像。
 * 没有出处的字段一律不写入——宁可画像少一点，也不要塞进用户没说过的东西。
 */
export function mergeDNA(
  current: TravelerDNA,
  patch: DNAPatch,
  userMessages: string[],
): MergeResult {
  const ts = nowIso();
  const next: TravelerDNA = structuredClone(current);
  const applied: string[] = [];
  const rejected: { field: string; quote: string }[] = [];

  // 建立 field → 原话 的索引，并逐条校验出处
  const grounded = new Map<string, string>();
  for (const e of patch.evidence) {
    if (evidenceIsGrounded(e.quote, userMessages)) grounded.set(e.field, e.quote);
    else rejected.push({ field: e.field, quote: e.quote });
  }

  const accept = (field: string): string | null => grounded.get(field) ?? null;

  const record = (field: string, quote: string) => {
    applied.push(field);
    next.evidence = [
      ...next.evidence.filter((e) => e.field !== field),
      { field, quote, at: ts },
    ].slice(-40); // 只保留最近 40 条出处，避免无限膨胀
  };

  // ── 兴趣 ──
  for (const [key, weight] of Object.entries(patch.interests ?? {})) {
    const field = `interests.${key}`;
    const quote = accept(field);
    if (!quote) continue;
    next.interests[key] = weight;
    record(field, quote);
  }

  // ── 体验领域权重 ──
  for (const [key, weight] of Object.entries(patch.domains ?? {})) {
    if (weight === undefined) continue;
    const field = `domains.${key}`;
    const quote = accept(field);
    if (!quote) continue;
    (next.domains as Record<string, number>)[key] = weight;
    record(field, quote);
  }

  // ── 行为倾向 ──
  for (const [key, value] of Object.entries(patch.behavior ?? {})) {
    if (value === undefined) continue;
    const field = `behavior.${key}`;
    const quote = accept(field);
    if (!quote) continue;
    (next.behavior as Record<string, number>)[key] = value;
    record(field, quote);
  }

  // ── 执念 ──
  // ★ 执念比偏好更容易被过度解读（「累」不等于「要轻松」），
  //   所以这里同样一条一条核出处，核不上就不写。
  for (const [key, value] of Object.entries(patch.obsession ?? {})) {
    if (value === undefined) continue;
    const field = `obsession.${key}`;
    const quote = accept(field);
    if (!quote) continue;
    (next.obsession as Record<string, number>)[key] = value;
    record(field, quote);
  }

  // ── 已体验清单（访谈来源，需出处；卡片点「已去过」走 markExperienced）──
  if (patch.experienced?.length) {
    const quote = accept("experienced");
    if (quote) {
      const known = new Set(next.experienced.map((e) => e.ref));
      for (const ref of patch.experienced) {
        if (!known.has(ref)) next.experienced.push({ ref, at: ts });
      }
      next.experienced = next.experienced.slice(-MAX_EXPERIENCED);
      record("experienced", quote);
    }
  }

  // ── 硬约束：并集合并，不覆盖已有的 ──
  const c = patch.constraints;
  if (c?.avoidModes?.length) {
    const quote = accept("constraints.avoidModes");
    if (quote) {
      next.constraints.avoidModes = [...new Set([...next.constraints.avoidModes, ...c.avoidModes])];
      record("constraints.avoidModes", quote);
    }
  }
  if (c?.mustVisit?.length) {
    const quote = accept("constraints.mustVisit");
    if (quote) {
      next.constraints.mustVisit = [...new Set([...next.constraints.mustVisit, ...c.mustVisit])].slice(0, 10);
      record("constraints.mustVisit", quote);
    }
  }
  if (c?.avoidCities?.length) {
    const quote = accept("constraints.avoidCities");
    if (quote) {
      next.constraints.avoidCities = [...new Set([...next.constraints.avoidCities, ...c.avoidCities])].slice(0, 10);
      record("constraints.avoidCities", quote);
    }
  }

  // ── 表单预填 ──
  for (const key of ["pace", "budgetMode", "groupType"] as const) {
    const value = patch.defaults?.[key];
    if (!value) continue;
    const field = `defaults.${key}`;
    const quote = accept(field);
    if (!quote) continue;
    (next.defaults as Record<string, string>)[key] = value;
    record(field, quote);
  }

  // ── 本次行程表单预填 ──
  const tripDraft = patch.tripDraft;
  for (const key of [
    "originCity", "returnCity", "startDate", "endDate", "budgetYuan", "specialRequirements",
  ] as const) {
    const value = tripDraft?.[key];
    if (value === undefined) continue;
    const field = `tripDraft.${key}`;
    const quote = accept(field);
    if (!quote) continue;
    (next.tripDraft as Record<string, unknown>)[key] = value;
    record(field, quote);
  }
  if (tripDraft?.destinations?.length) {
    const field = "tripDraft.destinations";
    const quote = accept(field);
    if (quote) {
      next.tripDraft.destinations = [...new Set(tripDraft.destinations)];
      record(field, quote);
    }
  }
  if (tripDraft?.travelers && Object.keys(tripDraft.travelers).length) {
    const field = "tripDraft.travelers";
    const quote = accept(field);
    if (quote) {
      next.tripDraft.travelers = { ...next.tripDraft.travelers, ...tripDraft.travelers };
      record(field, quote);
    }
  }

  // summary 是对已采纳内容的复述，不单独要求出处；没有任何字段被采纳时也不更新
  if (patch.summary && applied.length) next.summary = patch.summary;

  next.updatedAt = ts;
  return { dna: next, applied, rejected };
}

/** 合并并落库，同时写一条不可变的变更记录。 */
export function applyPatch(
  userId: string,
  patch: DNAPatch,
  userMessages: string[],
): MergeResult {
  return tx(() => {
    const current = loadDNA(userId);
    const result = mergeDNA(current, patch, userMessages);
    if (result.applied.length) {
      saveDNA(userId, result.dna);
      run(
        `insert into traveler_profile_events (id, user_id, applied, rejected, created_at)
         values (?,?,?,?,?)`,
        uuid(), userId,
        JSON.stringify(result.applied), JSON.stringify(result.rejected), nowIso(),
      );
    }
    return result;
  });
}

/**
 * 直接把某个体验标记为「已经去过」。
 *
 * ★ 不走出处校验，这是**故意**的：出处校验防的是「模型从聊天里瞎推断」，
 *   而这里是用户在卡片上亲手点的，本身就是第一手事实，没有可疑的中间环节。
 *   把两条路径分开，才不会为了统一而给直接行为套上无意义的门槛。
 */
export function markExperienced(userId: string, ref: string): TravelerDNA {
  return tx(() => {
    const dna = loadDNA(userId);
    if (!dna.experienced.some((e) => e.ref === ref)) {
      dna.experienced = [...dna.experienced, { ref, at: nowIso() }].slice(-MAX_EXPERIENCED);
      saveDNA(userId, dna);
    }
    return dna;
  });
}

export function resetDNA(userId: string): void {
  run("delete from traveler_profiles where user_id = ?", userId);
}
