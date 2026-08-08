import { all, get, nowIso, run, tx, uuid } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { loadDNA } from "@/lib/profile/store";
import { zTripPlan, type TripPlan, type TripRequest } from "@/lib/types/trip";
import { buildFallbackPool, pickFallback, type FallbackCandidate } from "./fallback";
import { buildSchedule } from "./schedule";
import { safeTeaser } from "./teaser";
import {
  decodeRef, encodeRef,
  type BoxContent, type BoxItem, type BoxView, type ConstraintAssurance,
} from "./types";

/**
 * 盲盒状态读写。
 *
 * ★★ **服务端遮蔽在这里把关，这是唯一的真相来源。**
 *   未到 `unlock_at` 的盒子，返回的对象里**根本没有 content 这个键** ——
 *   不是有但为空。前端隐藏一按 F12 就穿帮，盲盒就是假的。
 *   任何绕过 `toBoxView` 直接把行程发给前端的路径都等于毁掉整个功能。
 */

interface TripRow {
  id: string; user_id: string; itinerary_id: string;
  status: string; created_at: string; updated_at: string;
}

export interface BoxRow {
  id: string; trip_id: string; seq: number; day_index: number;
  unlock_at: string; primary_ref: string; fallback_json: string | null;
  teaser: string; fit_score: number;
  opened_at: string | null; chosen: string | null; reaction: string | null;
}

// ─────────────────────────────────────────────────────────────
// 创建
// ─────────────────────────────────────────────────────────────

export interface CreateResult {
  tripId: string;
  boxCount: number;
  /** 首盒是不是全程最强 —— 为 false 时调用方应提示，见 schedule.ts */
  headlineIsFirst: boolean;
  assurances: ConstraintAssurance[];
}

export async function createMysteryTrip(userId: string, itineraryId: string): Promise<CreateResult> {
  const row = get<{ trip_plan: string; trip_request: string; user_id: string }>(
    "select trip_plan, trip_request, user_id from itineraries where id = ?",
    itineraryId,
  );
  if (!row || row.user_id !== userId) throw new AppError("E-JOB-404");

  const parsed = zTripPlan.safeParse(JSON.parse(row.trip_plan));
  if (!parsed.success) throw new AppError("E-INTERNAL-001", "行程数据不合法");
  const plan = parsed.data;
  const request = JSON.parse(row.trip_request) as TripRequest;

  const dna = loadDNA(userId);
  const schedule = buildSchedule(plan, dna);
  if (!schedule.boxes.length) throw new AppError("E-INPUT-006", "这份行程没有可做成盲盒的内容");

  const pool = await buildFallbackPool(plan, dna, request.interests ?? []);
  const takenFallbacks = new Set<string>();

  const tripId = uuid();
  const ts = nowIso();

  tx(() => {
    run(
      `insert into mystery_trips (id, user_id, itinerary_id, status, created_at, updated_at)
       values (?,?,?,'active',?,?)`,
      tripId, userId, itineraryId, ts, ts,
    );

    for (const box of schedule.boxes) {
      const activity = resolveActivity(plan, box.primaryRef);
      if (!activity) continue;

      const cityName = plan.days.find((d) => d.dayIndex === box.dayIndex)?.cityName ?? "";
      const fallback = pickFallback(pool.get(cityName), activity.durationMinutes, takenFallbacks);
      if (fallback) takenFallbacks.add(fallback.poiId);

      // ★ teaser 生成后立刻自检泄漏，泄底就退回兜底文案
      const teaser = safeTeaser({
        domain: box.experience.domain,
        startTime: box.startTime,
        durationMinutes: activity.durationMinutes,
        ticketCents: activity.ticketCents,
        revealsDayBefore: box.unlockAt.slice(0, 10) < (
          plan.days.find((d) => d.dayIndex === box.dayIndex)?.date ?? box.unlockAt.slice(0, 10)
        ),
      }, { name: activity.name, address: activity.address });

      run(
        `insert into mystery_boxes
           (id, trip_id, seq, day_index, unlock_at, primary_ref, fallback_json,
            teaser, fit_score, created_at)
         values (?,?,?,?,?,?,?,?,?,?)`,
        uuid(), tripId, box.seq, box.dayIndex, box.unlockAt,
        encodeRef(box.primaryRef), fallback ? JSON.stringify(fallback) : null,
        teaser, box.fitScore, ts,
      );
    }
  });

  const boxCount = all<{ n: number }>(
    "select count(*) n from mystery_boxes where trip_id = ?", tripId,
  )[0]?.n ?? 0;

  return {
    tripId, boxCount,
    headlineIsFirst: schedule.headlineIsFirst,
    assurances: buildAssurances(plan, request, dna.constraints.avoidModes),
  };
}

/**
 * 出发前的约束确认。
 * ★ 不剧透，但让用户看到我们守住了什么 —— 盲盒的信任从这里开始建立。
 */
function buildAssurances(
  plan: TripPlan, request: TripRequest, avoidModes: string[],
): ConstraintAssurance[] {
  const out: ConstraintAssurance[] = [];

  if (avoidModes.length) {
    const label = { flight: "飞机", highspeed_rail: "高铁", train: "普通火车", bus: "长途汽车", car: "自驾" };
    const banned = avoidModes.map((m) => label[m as keyof typeof label] ?? m);
    const violated = plan.intercityLegs.some((l) => avoidModes.includes(l.mode));
    out.push({
      label: `全程无${banned.join("/")}`,
      detail: violated ? "⚠️ 这趟行程未能完全避开，请查看警告" : "已确认整份行程都没有用到",
    });
  }

  out.push({
    label: `共 ${plan.days.length} 天 · ${plan.citySegments.length} 座城市`,
    detail: "跨城交通对你可见（你要自己订票），到了之后的一切才是盲的",
  });

  const total = plan.budget?.totalBudgetCents;
  if (typeof total === "number" && total > 0) {
    out.push({
      label: `预计总花费 ¥${Math.round(total / 100)}`,
      detail: request.totalBudget?.amountCents && request.totalBudget.amountCents > 0
        ? `你的预算是 ¥${Math.round(request.totalBudget.amountCents / 100)}`
        : "你没有设定预算上限",
    });
  }

  return out;
}

// ─────────────────────────────────────────────────────────────
// 读取（★ 遮蔽发生在这里）
// ─────────────────────────────────────────────────────────────

export interface TripView {
  trip: { id: string; status: string; itineraryId: string };
  boxes: BoxView[];
  openedCount: number;
  totalCount: number;
}

export function getTripView(userId: string, tripId: string, now = nowIso()): TripView {
  const trip = get<TripRow>(
    "select * from mystery_trips where id = ? and user_id = ?", tripId, userId,
  );
  if (!trip) throw new AppError("E-JOB-404");

  const plan = loadPlan(trip.itinerary_id);
  const rows = all<BoxRow>(
    "select * from mystery_boxes where trip_id = ? order by seq", tripId,
  );

  const boxes = rows.map((r) => toBoxView(r, plan, now));
  return {
    trip: { id: trip.id, status: trip.status, itineraryId: trip.itinerary_id },
    boxes,
    openedCount: rows.filter((r) => r.opened_at).length,
    totalCount: rows.length,
  };
}

/**
 * ★★ 遮蔽的唯一实现点。
 *   未开的盒子返回的对象里**不存在 content 键** —— 这是整个功能的安全边界。
 */
export function toBoxView(row: BoxRow, plan: TripPlan, now: string): BoxView {
  const base = {
    id: row.id, seq: row.seq, dayIndex: row.day_index,
    unlockAt: row.unlock_at, teaser: row.teaser,
  };

  if (row.opened_at) {
    return {
      ...base,
      state: "opened",
      openedAt: row.opened_at,
      chosen: (row.chosen as "primary" | "fallback") ?? "primary",
      reaction: (row.reaction as "excited" | "meh" | "been" | null) ?? null,
      content: revealContent(row, plan),
    };
  }

  // 到点了但还没点开 —— 依然**不给内容**，必须用户亲手开
  return { ...base, state: now >= row.unlock_at ? "openable" : "locked" };
}

function revealContent(row: BoxRow, plan: TripPlan): BoxContent {
  const activity = resolveActivity(plan, decodeRef(row.primary_ref));
  const primary: BoxItem = activity
    ? {
      title: activity.name, category: activity.category,
      startTime: activity.startTime, durationMinutes: activity.durationMinutes,
      ticketCents: activity.ticketCents, address: activity.address,
      reason: activity.reason,
    }
    : { title: "（这一项已从行程中移除）", category: "", startTime: null,
      durationMinutes: null, ticketCents: null, address: null, reason: "" };

  let fallback: BoxItem | null = null;
  if (row.fallback_json) {
    try {
      const f = JSON.parse(row.fallback_json) as FallbackCandidate;
      fallback = {
        title: f.name, category: f.category, startTime: null,
        durationMinutes: f.suggestedMinutes, ticketCents: f.ticketCents,
        address: f.address, reason: "不想去主选的话，这个在附近且同样合你口味",
      };
    } catch { /* 快照坏了就当没有备选 */ }
  }

  return { primary, fallback };
}

// ─────────────────────────────────────────────────────────────
// 开盒
// ─────────────────────────────────────────────────────────────

export function openBox(
  userId: string, boxId: string, chosen: "primary" | "fallback", now = nowIso(),
): BoxView {
  const row = get<BoxRow & { user_id: string; itinerary_id: string }>(
    `select b.*, t.user_id, t.itinerary_id
       from mystery_boxes b join mystery_trips t on t.id = b.trip_id
      where b.id = ?`,
    boxId,
  );
  if (!row || row.user_id !== userId) throw new AppError("E-JOB-404");

  // ★ 时间门在服务端校验。前端算错或被改都不影响这里。
  if (now < row.unlock_at) {
    throw new AppError("E-INPUT-006", `这个盒还没到开启时间（${row.unlock_at}）`);
  }
  if (chosen === "fallback" && !row.fallback_json) {
    throw new AppError("E-INPUT-006", "这个盒没有备选方案");
  }

  if (!row.opened_at) {
    run(
      "update mystery_boxes set opened_at = ?, chosen = ? where id = ?",
      now, chosen, boxId,
    );
  } else if (row.chosen !== chosen) {
    // 已经开过的盒允许改选主选/备选，但开盒时刻不变（那是 Discovery Hit 的测量点）
    run("update mystery_boxes set chosen = ? where id = ?", chosen, boxId);
  }

  const fresh = get<BoxRow>("select * from mystery_boxes where id = ?", boxId)!;
  return toBoxView(fresh, loadPlan(row.itinerary_id), now);
}

/** 开盒后的反馈 —— 这就是 Discovery Hit 的测量点。 */
export function recordReaction(
  userId: string, boxId: string, reaction: "excited" | "meh" | "been",
): void {
  const row = get<{ user_id: string; opened_at: string | null }>(
    `select t.user_id, b.opened_at from mystery_boxes b
       join mystery_trips t on t.id = b.trip_id where b.id = ?`,
    boxId,
  );
  if (!row || row.user_id !== userId) throw new AppError("E-JOB-404");
  if (!row.opened_at) throw new AppError("E-INPUT-006", "还没开的盒不能评价");
  run("update mystery_boxes set reaction = ? where id = ?", reaction, boxId);
}

// ─────────────────────────────────────────────────────────────

function loadPlan(itineraryId: string): TripPlan {
  const row = get<{ trip_plan: string }>(
    "select trip_plan from itineraries where id = ?", itineraryId,
  );
  if (!row) throw new AppError("E-JOB-404");
  const parsed = zTripPlan.safeParse(JSON.parse(row.trip_plan));
  if (!parsed.success) throw new AppError("E-INTERNAL-001", "行程数据不合法");
  return parsed.data;
}

function resolveActivity(plan: TripPlan, ref: ReturnType<typeof decodeRef>) {
  if (!ref || ref.kind !== "activity") return null;
  return plan.days.find((d) => d.dayIndex === ref.dayIndex)
    ?.activities.find((a) => a.order === ref.order) ?? null;
}
