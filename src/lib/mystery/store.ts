import { all, get, nowIso, run, tx, uuid } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { loadDNA, saveDNA } from "@/lib/profile/store";
import {
  zTripPlan,
  type IntercityMode,
  type TripPlan,
  type TripRequest,
} from "@/lib/types/trip";
import { buildFallbackPool, pickFallback, type FallbackCandidate } from "./fallback";
import { buildSchedule } from "./schedule";
import { checkDayLastBus } from "@/lib/pipeline/last-bus";
import { extractFacts, safeTeaser } from "./teaser";
import {
  decodeRef, encodeRef, zBoxReaction,
  type BoxContent, type BoxItem, type BoxReaction, type BoxView,
  type ConstraintAssurance, type RejectReason,
} from "./types";
import { REJECT_REASON_LABEL } from "./types";
import {
  projectMysteryTransport,
  lockedMysteryTripId,
  type MysteryTransportView,
} from "./access";
import { discardMysteryDrafts } from "./discard";
import {
  MAX_TRANSPORT_REFRESHES,
  buildTransportPool,
  drawTransport,
  fallbackTransportPool,
  parseTransportDraw,
  parseTransportPool,
  type MysteryTransportDraw,
  type MysteryTransportPool,
} from "./transport";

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
  teaser: string; fit_score: number; tier: string;
  opened_at: string | null; chosen: string | null; reaction_json: string | null;
}

interface TransportStateRow {
  trip_id: string;
  pool_json: string;
  current_draw_json: string;
  refreshes_used: number;
  confirmed_at: string | null;
  confirmed_draw_json: string | null;
  updated_at: string;
}

/**
 * The time gate applies only to a box's first reveal. Once a box has an
 * opened_at timestamp, later reactions and primary/fallback switches must
 * remain available even if test data was opened with an injected future time.
 */
export function isBoxTimeLocked(
  row: Pick<BoxRow, "opened_at" | "unlock_at">,
  now: string,
): boolean {
  return !row.opened_at && now < row.unlock_at;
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
  if (lockedMysteryTripId(userId)) throw new AppError("E-MYSTERY-001");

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

  const [pool, transportPool] = await Promise.all([
    buildFallbackPool(plan, dna, request.interests ?? []),
    buildTransportPool(
      plan,
      request,
      dna.constraints.avoidModes.filter((mode): mode is IntercityMode =>
        ["flight", "highspeed_rail", "train", "bus", "car"].includes(mode)),
    ),
  ]);
  const transportDraw = drawTransport(transportPool);
  const takenFallbacks = new Set<string>();

  /**
   * ★ 末班车必须在事务外先算好 —— `tx()` 是同步的，await 进不去。
   *
   *   这条在盲盒里比在普通行程里更要命：用户不知道下一个盒是什么，
   *   没法自己核「这个点还回得去吗」。只对**当天最后一个盒**提，
   *   而且 checkDayLastBus 内部只在收得晚的日子才真的发请求。
   */
  const lastBusByDay = new Map<number, string | null>();
  for (const day of plan.days) {
    try {
      const segment = plan.citySegments.find((s) => s.cityName === day.cityName);
      const result = await checkDayLastBus(day, segment);
      // 查不到就留空 —— 宁可少说一行，也不能让人以为「没写就是没问题」
      if (result && !result.check.unknown) {
        lastBusByDay.set(day.dayIndex, result.check.earliestLastTime);
      }
    } catch { /* 末班车查不到不该挡住盲盒创建 */ }
  }
  const lastBoxOfDay = new Map<number, number>();
  for (const box of schedule.boxes) lastBoxOfDay.set(box.dayIndex, box.seq);

  const tripId = uuid();
  const ts = nowIso();

  tx(() => {
    if (lockedMysteryTripId(userId)) throw new AppError("E-MYSTERY-001");
    // ★ 删而不是标记为「已放弃」：标记之后行还在，列表里会长出一排用户
    //   根本不认识的「已放弃」。没确认也没开过的草稿里没有任何他做过的选择。
    discardMysteryDrafts(userId);

    run(
      `insert into mystery_trips (id, user_id, itinerary_id, status, created_at, updated_at)
       values (?,?,?,'active',?,?)`,
      tripId, userId, itineraryId, ts, ts,
    );

    const autoConfirmed = transportDraw.legs.length === 0 ? ts : null;
    run(
      `insert into mystery_transport_state
         (trip_id, pool_json, current_draw_json, refreshes_used,
          confirmed_at, confirmed_draw_json, updated_at)
       values (?,?,?,0,?,?,?)`,
      tripId,
      JSON.stringify(transportPool),
      JSON.stringify(transportDraw),
      autoConfirmed,
      autoConfirmed ? JSON.stringify(transportDraw) : null,
      ts,
    );

    for (const box of schedule.boxes) {
      const activity = resolveActivity(plan, box.primaryRef);
      if (!activity) continue;

      const day = plan.days.find((d) => d.dayIndex === box.dayIndex);
      const cityName = day?.cityName ?? "";
      const fallback = pickFallback(pool.get(cityName), activity.durationMinutes, takenFallbacks);
      if (fallback) takenFallbacks.add(fallback.poiId);

      // ★ Minimum Necessary Reveal：出门时间就是解锁时刻（已含赶路提前量）
      const leaveBy = box.unlockAt.slice(11, 16);
      const facts = day
        ? {
          ...extractFacts(day, activity, leaveBy, box.unlockAt.slice(0, 10) < day.date),
          // 只在当天最后一个盒上提末班车 —— 中间的盒提了是噪音
          lastBusAt: lastBoxOfDay.get(box.dayIndex) === box.seq
            ? lastBusByDay.get(box.dayIndex) ?? null
            : null,
        }
        : null;
      // ★ teaser 生成后立刻自检泄漏，泄底就逐级降解
      const teaser = facts
        ? safeTeaser(facts, { name: activity.name, address: activity.address })
        : leaveBy;

      run(
        `insert into mystery_boxes
           (id, trip_id, seq, day_index, unlock_at, primary_ref, fallback_json,
            teaser, fit_score, tier, created_at)
         values (?,?,?,?,?,?,?,?,?,?,?)`,
        uuid(), tripId, box.seq, box.dayIndex, box.unlockAt,
        encodeRef(box.primaryRef), fallback ? JSON.stringify(fallback) : null,
        teaser, box.fitScore, box.tier, ts,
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
  trip: { id: string; status: string; itineraryId: string | null; trial?: boolean };
  transport: MysteryTransportView;
  boxes: BoxView[];
  openedCount: number;
  totalCount: number;
}

/** 为旧盲盒补上交通状态；已经开过盒子的旧行程视为已确认，避免升级后倒退。 */
function ensureTransportState(trip: TripRow, plan: TripPlan): TransportStateRow {
  const existing = get<TransportStateRow>(
    "select * from mystery_transport_state where trip_id = ?",
    trip.id,
  );
  if (existing) return existing;

  const pool = fallbackTransportPool(plan);
  const draw = drawTransport(pool, null, () => 0);
  const opened = get<{ n: number }>(
    "select count(*) n from mystery_boxes where trip_id = ? and opened_at is not null",
    trip.id,
  )?.n ?? 0;
  const ts = nowIso();
  const confirmedAt = opened > 0 || trip.status !== "active" || draw.legs.length === 0 ? ts : null;
  run(
    `insert into mystery_transport_state
       (trip_id, pool_json, current_draw_json, refreshes_used,
        confirmed_at, confirmed_draw_json, updated_at)
     values (?,?,?,0,?,?,?)
     on conflict(trip_id) do nothing`,
    trip.id,
    JSON.stringify(pool),
    JSON.stringify(draw),
    confirmedAt,
    confirmedAt ? JSON.stringify(draw) : null,
    ts,
  );
  return get<TransportStateRow>(
    "select * from mystery_transport_state where trip_id = ?",
    trip.id,
  )!;
}

export function getTripView(userId: string, tripId: string, now = nowIso()): TripView {
  const trip = get<TripRow>(
    "select * from mystery_trips where id = ? and user_id = ?", tripId, userId,
  );
  if (!trip) throw new AppError("E-JOB-404");

  const plan = loadPlan(trip.itinerary_id);
  const transportState = ensureTransportState(trip, plan);
  const currentDraw = parseTransportDraw(
    transportState.confirmed_draw_json ?? transportState.current_draw_json,
  );
  const rows = all<BoxRow>(
    "select * from mystery_boxes where trip_id = ? order by seq", tripId,
  );

  // 交通尚未确认时连 teaser 也不下发；用户确认整趟行程后才进入活动揭晓阶段。
  const boxes = transportState.confirmed_at
    ? rows.map((r) => toBoxView(r, plan, now))
    : [];
  return {
    trip: { id: trip.id, status: trip.status, itineraryId: trip.itinerary_id },
    transport: projectMysteryTransport(
      plan,
      currentDraw,
      transportState.refreshes_used,
      transportState.confirmed_at,
    ),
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
    tier: (row.tier === "main" ? "main" : "side") as "main" | "side",
  };

  if (row.opened_at) {
    let reaction: BoxReaction | null = null;
    if (row.reaction_json) {
      const parsed = zBoxReaction.safeParse(JSON.parse(row.reaction_json));
      if (parsed.success) reaction = parsed.data;
    }
    return {
      ...base,
      state: "opened",
      openedAt: row.opened_at,
      chosen: (row.chosen as "primary" | "fallback") ?? "primary",
      reaction,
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
// 交通抽取、刷新与确认
// ─────────────────────────────────────────────────────────────

function ownedTrip(userId: string, tripId: string): TripRow {
  const trip = get<TripRow>(
    "select * from mystery_trips where id = ? and user_id = ?",
    tripId, userId,
  );
  if (!trip) throw new AppError("E-JOB-404");
  return trip;
}

function hasAnotherDraw(pool: MysteryTransportPool, current: MysteryTransportDraw): boolean {
  const currentByLeg = new Map(current.legs.map((leg) => [leg.legIndex, leg.ticket.id]));
  return pool.legs.some((leg) =>
    leg.candidates.some((candidate) => candidate.id !== currentByLeg.get(leg.legIndex)));
}

export async function refreshMysteryTransport(userId: string, tripId: string): Promise<TripView> {
  const trip = ownedTrip(userId, tripId);
  if (trip.status !== "active") throw new AppError("E-MYSTERY-002");
  const plan = loadPlan(trip.itinerary_id);
  const initialState = ensureTransportState(trip, plan);
  if (initialState.confirmed_at) throw new AppError("E-MYSTERY-002");
  if (initialState.refreshes_used >= MAX_TRANSPORT_REFRESHES) {
    throw new AppError("E-MYSTERY-003");
  }

  let pool = parseTransportPool(initialState.pool_json) ?? fallbackTransportPool(plan);
  if (!pool.enriched) {
    const itinerary = get<{ trip_request: string }>(
      "select trip_request from itineraries where id = ?",
      trip.itinerary_id,
    );
    if (itinerary) {
      const request = JSON.parse(itinerary.trip_request) as TripRequest;
      const dna = loadDNA(userId);
      pool = await buildTransportPool(plan, request, dna.constraints.avoidModes);
    }
  }

  const initialDraw = parseTransportDraw(initialState.current_draw_json);
  if (!initialDraw || !hasAnotherDraw(pool, initialDraw)) {
    throw new AppError("E-MYSTERY-005");
  }

  tx(() => {
    const latest = get<TransportStateRow>(
      "select * from mystery_transport_state where trip_id = ?",
      tripId,
    );
    if (!latest) throw new AppError("E-INTERNAL-001", "交通抽取状态不存在");
    if (latest.confirmed_at) throw new AppError("E-MYSTERY-002");
    if (latest.refreshes_used >= MAX_TRANSPORT_REFRESHES) {
      throw new AppError("E-MYSTERY-003");
    }
    const current = parseTransportDraw(latest.current_draw_json);
    if (!current) throw new AppError("E-INTERNAL-001", "交通抽取数据不合法");
    const latestPool = parseTransportPool(latest.pool_json);
    const effectivePool = latestPool?.enriched ? latestPool : pool;
    if (!hasAnotherDraw(effectivePool, current)) throw new AppError("E-MYSTERY-005");
    const next = drawTransport(effectivePool, current);
    run(
      `update mystery_transport_state
          set pool_json = ?, current_draw_json = ?, refreshes_used = refreshes_used + 1,
              updated_at = ?
        where trip_id = ?`,
      JSON.stringify(effectivePool), JSON.stringify(next), nowIso(), tripId,
    );
  });

  return getTripView(userId, tripId);
}

export function confirmMysteryTransport(userId: string, tripId: string): TripView {
  const trip = ownedTrip(userId, tripId);
  if (trip.status !== "active") throw new AppError("E-MYSTERY-002");
  const plan = loadPlan(trip.itinerary_id);
  const state = ensureTransportState(trip, plan);
  if (!state.confirmed_at) {
    const ts = nowIso();
    run(
      `update mystery_transport_state
          set confirmed_at = ?, confirmed_draw_json = current_draw_json, updated_at = ?
        where trip_id = ? and confirmed_at is null`,
      ts, ts, tripId,
    );
  }
  return getTripView(userId, tripId);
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

  const trip = get<TripRow>("select * from mystery_trips where id = ?", row.trip_id);
  if (!trip) throw new AppError("E-JOB-404");
  const transportState = ensureTransportState(trip, loadPlan(row.itinerary_id));
  if (!row.opened_at && !transportState.confirmed_at) {
    throw new AppError("E-MYSTERY-004");
  }

  // ★ 时间门在服务端校验。前端算错或被改都不影响这里。
  if (isBoxTimeLocked(row, now)) {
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

  const remaining = get<{ n: number }>(
    "select count(*) n from mystery_boxes where trip_id = ? and opened_at is null",
    row.trip_id,
  )?.n ?? 0;
  if (remaining === 0) {
    run("update mystery_trips set status = 'completed', updated_at = ? where id = ?", now, row.trip_id);
  }

  const fresh = get<BoxRow>("select * from mystery_boxes where id = ?", boxId)!;
  return toBoxView(fresh, loadPlan(row.itinerary_id), now);
}

/**
 * 开盒后的反馈 —— **这就是 Discovery Hit 的测量点**。
 *
 * ★★ 存结构化对象而不是一个枚举字符串。这里沉淀的是整个产品最宝贵的数据：
 *   **什么样的人，对什么样的 Experience，在付出什么代价时，会真正心动。**
 *
 * ★ 「换一个」时问的那句「哪一点没打动你」尤其值钱 ——
 *   它把兜底变成了 Traveler DNA 的学习机会：不问，我们只知道他不喜欢；
 *   问了，我们知道**为什么**，下一个盒才可能不一样。
 */
export function recordReaction(
  userId: string,
  boxId: string,
  input: {
    reaction: "love" | "maybe" | "meh" | "reject";
    wasKnownBefore: boolean;
    reason?: RejectReason | null;
  },
): BoxReaction & { adjustedBoxes: number } {
  const row = get<{ user_id: string; opened_at: string | null }>(
    `select t.user_id, b.opened_at from mystery_boxes b
       join mystery_trips t on t.id = b.trip_id where b.id = ?`,
    boxId,
  );
  if (!row || row.user_id !== userId) throw new AppError("E-JOB-404");
  if (!row.opened_at) throw new AppError("E-INPUT-006", "还没开的盒不能评价");

  const reaction: BoxReaction = {
    reaction: input.reaction,
    // ★ Discovery Hit 的定义：原本不知道 **且** 现在真想去。缺一不可。
    discoveryHit: !input.wasKnownBefore
      && (input.reaction === "love" || input.reaction === "maybe"),
    wasKnownBefore: input.wasKnownBefore,
    fallbackRequested: input.reaction === "reject",
    reason: input.reason ?? null,
    at: nowIso(),
  };

  run("update mystery_boxes set reaction_json = ? where id = ?",
    JSON.stringify(reaction), boxId);

  let adjusted = 0;
  if (reaction.reason) {
    learnFromRejection(userId, reaction.reason);
    // ★ 闭环的最后一环：画像变了，**后面还没开的盒子**立刻重算
    adjusted = rescoreUnopenedBoxes(userId, boxId);
  }
  return { ...reaction, adjustedBoxes: adjusted };
}

/**
 * 用最新的画像重算**还没开**的盒子。
 *
 * ★ 只动没开的。已经开过的是历史 —— 改它等于篡改用户看过的东西，
 *   而且开盒时刻是 Discovery Hit 的测量点，不能事后移动。
 *
 * 重算两件事：Fit 分，以及由它决定的 main/side 分级。
 * 于是「太折腾」之后，步行多、耗时长的盒会掉出主盒位，轻松的顶上来。
 */
export function rescoreUnopenedBoxes(userId: string, boxId: string): number {
  const meta = get<{ trip_id: string; itinerary_id: string; user_id: string }>(
    `select b.trip_id, t.itinerary_id, t.user_id from mystery_boxes b
       join mystery_trips t on t.id = b.trip_id where b.id = ?`,
    boxId,
  );
  if (!meta || meta.user_id !== userId) return 0;

  const plan = loadPlan(meta.itinerary_id);
  const dna = loadDNA(userId); // ★ 已经被 learnFromRejection 更新过
  const fresh = buildSchedule(plan, dna);
  const byRef = new Map(fresh.boxes.map((b) => [encodeRef(b.primaryRef), b]));

  const rows = all<BoxRow>(
    "select * from mystery_boxes where trip_id = ? and opened_at is null", meta.trip_id,
  );

  let changed = 0;
  for (const row of rows) {
    const next = byRef.get(row.primary_ref);
    if (!next) continue;
    if (next.fitScore === row.fit_score && next.tier === row.tier) continue;
    run("update mystery_boxes set fit_score = ?, tier = ? where id = ?",
      next.fitScore, next.tier, row.id);
    changed++;
  }
  return changed;
}

/**
 * 从「哪一点没打动你」学习。
 *
 * ★ 这是**用户亲手点的按钮**，不是模型从聊天里推断的 ——
 *   所以不走出处校验（和 `markExperienced` 同理）：直接行为本身就是第一手事实。
 *
 * ★ 「就是想看另一个」不代表任何偏好，故意不学 ——
 *   把好奇心当成厌恶，会把画像越调越窄。
 */
function learnFromRejection(userId: string, reason: RejectReason): void {
  if (reason === "just_curious") return;

  const dna = loadDNA(userId);
  const next = structuredClone(dna);

  switch (reason) {
    case "too_tiring":
      // 更怕折腾 → 降低绕路容忍、提高舒适需求
      next.behavior.detourTolerance = clamp01((next.behavior.detourTolerance ?? 0.5) - 0.2);
      next.behavior.comfortNeed = clamp01((next.behavior.comfortNeed ?? 0.5) + 0.2);
      break;
    case "want_easy":
      next.defaults.pace = "relaxed";
      next.behavior.comfortNeed = clamp01((next.behavior.comfortNeed ?? 0.5) + 0.15);
      break;
    case "not_my_thing":
      // 主题不对味是**领域**信号，但一次拒绝不足以断定领域，先小幅下调执念强度
      next.obsession.intensity = clamp01((next.obsession.intensity ?? 0.5) - 0.1);
      break;
  }

  next.evidence = [
    ...next.evidence.filter((e) => e.field !== "mystery.rejection"),
    { field: "mystery.rejection", quote: REJECT_REASON_LABEL[reason], at: nowIso() },
  ].slice(-40);
  next.updatedAt = nowIso();
  saveDNA(userId, next);
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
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
