import assert from "node:assert/strict";
import { test } from "node:test";
import { isBoxTimeLocked, toBoxView, type BoxRow } from "@/lib/mystery/store";
import { buildSchedule } from "@/lib/mystery/schedule";
import { findLeak, renderTeaser, safeTeaser } from "@/lib/mystery/teaser";
import { pickFallback, type FallbackCandidate } from "@/lib/mystery/fallback";
import { decodeRef, encodeRef } from "@/lib/mystery/types";
import { projectMysteryTransport } from "@/lib/mystery/access";
import {
  domesticFlightFare,
  drawTransport,
  mixedTransportWeights,
  type MysteryTicketOption,
} from "@/lib/mystery/transport";
import { emptyDNA, type TravelerDNA } from "@/lib/profile/dna";
import type { IntercityMode, TripPlan } from "@/lib/types/trip";

/**
 * 盲盒的不变式。
 *
 * 整个功能的价值压在两条上：
 *   ① **服务端遮蔽** —— 未开的盒，响应里根本没有 content 键
 *   ② **teaser 不泄底** —— 开盒前那句话不能出现地点标识
 * 这两条破了，盲盒就是假的。
 */

const NOW = "2026-09-01T10:00:00+08:00";

function ticket(id: string, mode: IntercityMode): MysteryTicketOption {
  return {
    id, mode, providerRef: id, departTime: "08:00", arriveTime: "10:00",
    durationMinutes: 120, vehicleMinutes: 120,
    amount: { kind: "exact", cents: 50_000 }, sourceType: "live",
    provider: mode === "flight" ? "variflight" : "12306-mcp", fetchedAt: NOW,
    bookingUrl: null, fromStation: null, toStation: null, seatName: null,
    availability: "有", note: null, segments: [], flightFare: null,
  };
}

function boxRow(over: Partial<BoxRow> = {}): BoxRow {
  return {
    id: "b1", trip_id: "t1", seq: 1, day_index: 1,
    unlock_at: "2026-09-01T09:00:00+08:00",
    primary_ref: "activity:1:1", fallback_json: null,
    teaser: "09:00 出门", fit_score: 70,
    tier: "main", opened_at: null, chosen: null, reaction_json: null,
    ...over,
  };
}

/** buildSchedule / toBoxView 只用到 citySegments 与 days，其余字段测试里不需要。 */
function planWith(days: TripPlan["days"]): TripPlan {
  return {
    citySegments: [{ cityName: "杭州", location: { lng: 120.15, lat: 30.27 } }],
    days,
  } as unknown as TripPlan;
}

function activity(over: Partial<TripPlan["days"][number]["activities"][number]> = {}) {
  return {
    order: 1, poiId: "P1", name: "某个地方", category: "风景名胜",
    location: { lng: 120.15, lat: 30.27 }, address: "某条路 1 号", amapUri: "",
    startTime: "09:00", durationMinutes: 120, ticketCents: 0,
    suitableFor: [], reason: "",
    ...over,
  } as TripPlan["days"][number]["activities"][number];
}

function day(dayIndex: number, activities: ReturnType<typeof activity>[]) {
  return {
    dayIndex, date: `2026-09-0${dayIndex}`, cityName: "杭州", theme: null,
    activities, transits: [], dailyTotalMinutes: 0,
  } as unknown as TripPlan["days"][number];
}

// ── ① 服务端遮蔽 ──

test("★★ 未到点的盒：响应里根本没有 content 这个键", () => {
  const view = toBoxView(boxRow({ unlock_at: "2026-09-01T18:00:00+08:00" }), planWith([]), NOW);
  assert.equal(view.state, "locked");
  // 不是「content 为空」，是**这个键不存在** —— 前端藏不住的东西才是真的藏住了
  assert.equal("content" in view, false);
});

test("★★ 到点但没点开：依然不给内容，必须用户亲手开", () => {
  const view = toBoxView(boxRow({ unlock_at: "2026-09-01T09:00:00+08:00" }), planWith([]), NOW);
  assert.equal(view.state, "openable");
  assert.equal("content" in view, false,
    "到点只是可以开了，不等于已经开了 —— 开盒必须是用户的动作");
});

test("已开的盒可以继续评价，即使它由测试时钟提前打开", () => {
  const futureUnlock = "2026-09-09T18:00:00+08:00";
  assert.equal(isBoxTimeLocked({ opened_at: null, unlock_at: futureUnlock }, NOW), true);
  assert.equal(isBoxTimeLocked({
    opened_at: "2099-01-01T00:00:00+08:00",
    unlock_at: futureUnlock,
  }, NOW), false, "opened_at 已存在时，时间门不能再拦反馈或切换备选");
});

test("已开的盒才有内容", () => {
  const plan = planWith([day(1, [activity({ name: "灵隐寺" })])]);
  const view = toBoxView(
    boxRow({ opened_at: "2026-09-01T09:05:00+08:00", chosen: "primary" }), plan, NOW,
  );
  assert.equal(view.state, "opened");
  assert.ok("content" in view);
  assert.equal(view.state === "opened" && view.content.primary.title, "灵隐寺");
});

test("锁着的盒即使行程里有内容也不会泄出去", () => {
  const plan = planWith([day(1, [activity({ name: "绝密景点" })])]);
  const view = toBoxView(boxRow({ unlock_at: "2026-09-09T00:00:00+08:00" }), plan, NOW);
  assert.equal(JSON.stringify(view).includes("绝密景点"), false);
});

test("★★ 普通行程入口只能给盲盒暴露跨城交通，不能带出活动", () => {
  const plan = {
    summary: {
      title: "杭州盲盒", startDate: "2026-09-01", endDate: "2026-09-02", totalDays: 2,
    },
    citySegments: [{ cityName: "杭州" }],
    intercityLegs: [{
      legIndex: 0, fromCity: "上海", toCity: "杭州", departDate: "2026-09-01",
      mode: "highspeed_rail", durationMinutes: 90, options: [],
    }],
    days: [day(1, [activity({ name: "绝密景点", address: "秘密路 88 号" })])],
  } as unknown as TripPlan;

  const safe = JSON.stringify(projectMysteryTransport(plan));
  assert.ok(safe.includes("上海") && safe.includes("杭州"), "订票所需城市必须保留");
  assert.equal(safe.includes("绝密景点"), false);
  assert.equal(safe.includes("秘密路 88 号"), false);
});

test("机票票面价、民航发展基金和燃油附加费能组成清楚的含税算式", () => {
  const short = domesticFlightFare(62_000, 700_000, 1);
  assert.deepEqual(short, {
    baseFareCents: 62_000,
    civilAviationFundCents: 5_000,
    fuelSurchargeCents: 8_000,
    totalCents: 75_000,
    estimated: true,
    policyAsOf: "2026-06-05",
  });
  assert.equal(domesticFlightFare(62_000, 900_000, 2).totalCents, 102_000);
  assert.equal(
    domesticFlightFare(100_000, 900_000, { count: 2, children: 1 }).totalCents,
    127_500,
    "儿童免民航发展基金且燃油附加减半",
  );
});

test("火车和飞机同池抽取，少量航班被增权但总概率不做成五五开", () => {
  const candidates = [
    ticket("G1", "highspeed_rail"),
    ticket("G2", "highspeed_rail"),
    ticket("K1", "train"),
    ticket("MU1", "flight"),
  ];
  const weights = mixedTransportWeights(candidates);
  const flight = weights.find((entry) => entry.ticket.mode === "flight")!;
  const share = flight.weight / weights.reduce((sum, entry) => sum + entry.weight, 0);
  assert.equal(share, 0.4);
  assert.notEqual(share, 0.5);

  const draw = drawTransport({
    enriched: true,
    legs: [{ legIndex: 0, fromCity: "上海", toCity: "北京", departDate: "2026-09-01", candidates }],
  }, null, () => 0.7);
  assert.equal(draw.legs[0].ticket.id, "MU1");
});

test("刷新时有其它候选就不会抽回同一张票", () => {
  const candidates = [ticket("G1", "highspeed_rail"), ticket("MU1", "flight")];
  const pool = {
    enriched: true,
    legs: [{ legIndex: 0, fromCity: "上海", toCity: "北京", departDate: "2026-09-01", candidates }],
  };
  const first = drawTransport(pool, null, () => 0);
  const second = drawTransport(pool, first, () => 0);
  assert.notEqual(second.legs[0].ticket.id, first.legs[0].ticket.id);
});

// ── ② teaser 不泄底 ──

test("★ 泄漏检查抓得住地点名", () => {
  assert.equal(findLeak("今天去大黄庄早市看看", { name: "大黄庄便民早市" }), "大黄庄便民早市".slice(0, 3));
  assert.equal(findLeak("09:00 前后，留出 2 小时。", { name: "大黄庄便民早市" }), null);
});

test("★ 泄漏检查也抓地址", () => {
  assert.notEqual(findLeak("到荣和巷集合", { name: "某市场", address: "荣和巷" }), null);
});

test("★ 模板生成的 teaser 天然不含地点标识", () => {
  const teaser = renderTeaser({
    leaveBy: "06:30", durationMinutes: 90, walkingMeters: 1500,
    outdoor: true, costCents: 0, emptyStomach: true,
    transitInvolved: false, intensity: "medium", revealsDayBefore: true,
  });
  assert.equal(findLeak(teaser, { name: "大黄庄便民早市", address: "荣和巷" }), null);
  // 但要真的有用：给了时间和准备提示
  assert.ok(teaser.includes("06:30"));
  assert.ok(teaser.length > 8);
  assert.equal(teaser.includes("今天"), false, "列表里会提前几天看到，不能写死「今天」");
});

test("★ 万一泄底，退回兜底文案而不是照发", () => {
  // 构造一个必然命中的情况：地点名就叫「留出」
  const out = safeTeaser(
    { leaveBy: "14:00", durationMinutes: 120, walkingMeters: null, outdoor: null,
      costCents: 0, emptyStomach: false, transitInvolved: false,
      intensity: "low", revealsDayBefore: false },
    { name: "出门" },
  );
  assert.equal(findLeak(out, { name: "出门" }), null, "宁可无聊，也不能剧透");
});

test("teaser 会带上要花多少钱，让人能准备", () => {
  const teaser = renderTeaser({
    leaveBy: "10:00", durationMinutes: 60, walkingMeters: null, outdoor: false,
    costCents: 6000, emptyStomach: false, transitInvolved: false,
    intensity: "low", revealsDayBefore: false,
  });
  assert.ok(teaser.includes("60"));
});

// ── ③ 开盒排序与提前量 ──

function dnaWith(over: Partial<TravelerDNA> = {}): TravelerDNA {
  return { ...emptyDNA(NOW), ...over };
}

test("★ 提前量不能为零 —— 正好在开始时刻揭晓，人根本赶不到", () => {
  const plan = planWith([day(1, [activity({ startTime: "14:00" })])]);
  const { boxes } = buildSchedule(plan, dnaWith());
  assert.equal(boxes.length, 1);
  assert.ok(boxes[0].unlockAt < "2026-09-01T14:00:00+08:00");
});

test("★ 每天恰好一个主盒，且是当天 Fit 最高的", () => {
  const plan = planWith([
    day(1, [
      activity({ order: 1, startTime: "09:00", category: "风景名胜" }),
      activity({ order: 2, startTime: "14:00", category: "餐饮服务" }),
    ]),
  ]);
  // 只喜欢吃的 → 餐饮那项应当成为当天主盒
  const { boxes } = buildSchedule(plan, dnaWith({ domains: { food: 0.95, outdoor: 0.05 } }));
  const headlines = boxes.filter((b) => b.isDayHeadline);
  assert.equal(headlines.length, 1, "每天只能有一个主盒");
  assert.equal(headlines[0].primaryRef.kind === "activity" && headlines[0].primaryRef.order, 2);
});

test("盒子按时间线排 —— Fit 再高也不能提前到人还没到的时候", () => {
  const plan = planWith([
    day(1, [activity({ order: 1, startTime: "09:00" })]),
    day(2, [activity({ order: 1, startTime: "09:00" })]),
  ]);
  const { boxes } = buildSchedule(plan, dnaWith());
  assert.deepEqual(boxes.map((b) => b.dayIndex), [1, 2]);
});

test("headlineIsFirst 如实报告首盒是不是全程最强", () => {
  const plan = planWith([
    day(1, [activity({ order: 1, startTime: "09:00", category: "风景名胜" })]),
    day(2, [activity({ order: 1, startTime: "09:00", category: "餐饮服务" })]),
  ]);
  // 吃货：最强的在第 2 天 → 首盒不是最强，必须如实报 false
  const res = buildSchedule(plan, dnaWith({ domains: { food: 0.95, outdoor: 0.05 } }));
  assert.equal(res.headlineIsFirst, false,
    "最强体验被排到后面时要报出来，否则首盒开出哑弹用户就不玩了");
});

// ── ④ B 方案 ──

function candidate(over: Partial<FallbackCandidate>): FallbackCandidate {
  return {
    poiId: "F1", name: "备选", category: "", address: "",
    location: { lng: 120, lat: 30 }, suggestedMinutes: 120, ticketCents: 0,
    fitScore: 50, ...over,
  };
}

test("★ B 方案要时长可互换，否则换上去会撞乱当天后面的安排", () => {
  const pool = [
    candidate({ poiId: "long", suggestedMinutes: 480, fitScore: 99 }),
    candidate({ poiId: "fit", suggestedMinutes: 110, fitScore: 40 }),
  ];
  const picked = pickFallback(pool, 120, new Set());
  assert.equal(picked?.poiId, "fit", "分高但时长差太多的不能选");
});

test("同一个备选不会被两个盒同时占用", () => {
  const pool = [candidate({ poiId: "only", suggestedMinutes: 120 })];
  const taken = new Set<string>();
  assert.equal(pickFallback(pool, 120, taken)?.poiId, "only");
  taken.add("only");
  assert.equal(pickFallback(pool, 120, taken), null);
});

test("候选池空时诚实返回 null，不硬凑一个", () => {
  assert.equal(pickFallback([], 120, new Set()), null);
  assert.equal(pickFallback(undefined, 120, new Set()), null);
});

// ── 引用编解码 ──

test("ref 编解码可往返", () => {
  const ref = { kind: "activity", dayIndex: 3, order: 2 } as const;
  assert.deepEqual(decodeRef(encodeRef(ref)), ref);
  assert.deepEqual(decodeRef(encodeRef({ kind: "stay", cityName: "杭州" })),
    { kind: "stay", cityName: "杭州" });
  assert.equal(decodeRef("garbage"), null);
});

// ── ⑤ 盒子分级：一天 2–4 次有意义的 Reveal，而不是每个对象都开一次 ──

test("★ 一天最多 2 个主盒，其余降为小盒", () => {
  const plan = planWith([day(1, [
    activity({ order: 1, startTime: "09:00" }),
    activity({ order: 2, startTime: "11:00" }),
    activity({ order: 3, startTime: "14:00" }),
    activity({ order: 4, startTime: "16:00" }),
    activity({ order: 5, startTime: "18:00" }),
  ])]);
  const { boxes } = buildSchedule(plan, dnaWith());
  assert.equal(boxes.filter((b) => b.tier === "main").length, 2,
    "11:00 开、12:30 开、14:00 又开 —— 那是从惊喜变任务");
  assert.equal(boxes.filter((b) => b.tier === "side").length, 3);
});

test("主盒选的是当天 Fit 最高的那两个", () => {
  const plan = planWith([day(1, [
    activity({ order: 1, startTime: "09:00", category: "风景名胜" }),
    activity({ order: 2, startTime: "11:00", category: "餐饮服务" }),
    activity({ order: 3, startTime: "14:00", category: "风景名胜" }),
  ])]);
  const { boxes } = buildSchedule(plan, dnaWith({ domains: { food: 0.95, outdoor: 0.02 } }));
  const mainOrders = boxes.filter((b) => b.tier === "main")
    .map((b) => b.primaryRef.kind === "activity" ? b.primaryRef.order : -1);
  assert.ok(mainOrders.includes(2), "最对味的那项必须是主盒");
});

// ── ⑥ Minimum Necessary Reveal ──

test("★ teaser 给出行动所必需的一切，但不给地点", () => {
  const teaser = renderTeaser({
    leaveBy: "06:30", durationMinutes: 120, walkingMeters: 1500,
    outdoor: true, costCents: 0, emptyStomach: true,
    transitInvolved: true, intensity: "medium", revealsDayBefore: true,
  });
  // 必需信息都在
  assert.ok(teaser.includes("06:30"), "几点出门");
  assert.ok(teaser.includes("室外"), "室内还是室外");
  assert.ok(teaser.includes("1.5 km"), "步行强度");
  assert.ok(teaser.includes("空腹"), "要不要空腹");
  assert.ok(teaser.includes("公共交通"), "会不会坐车");
  assert.ok(teaser.includes("天气"), "是否受天气影响");
  // 但一个地点标识都没有
  assert.equal(findLeak(teaser, { name: "大黄庄便民早市", address: "荣和巷" }), null);
});

test("拿不到步行距离时不猜 —— 宁可少说一行", () => {
  const teaser = renderTeaser({
    leaveBy: "10:00", durationMinutes: 60, walkingMeters: null, outdoor: null,
    costCents: 0, emptyStomach: false, transitInvolved: false,
    intensity: "low", revealsDayBefore: false,
  });
  assert.equal(teaser.includes("步行约"), false);
});

// ── ⑦ 闭环：反馈真的改变后面的盒子 ──

test("★★ 「太折腾」之后，同一个体验的 Fit 必须下降", async () => {
  const { scoreFit } = await import("@/lib/experience/fit");
  const exp = {
    id: "x", domain: "outdoor" as const, title: "远处的山", modality: "",
    window: { kind: "always" } as const, facts: { 建议时长小时: 3 },
    anchors: [{ lng: 120.5, lat: 30.45 }],
    value: { rarity: 0, uniqueness: 0, seasonality: 0, timeScarcity: 0, score: 0 },
    trust: { source: "amap" as const, confidence: 0.85, fetchedAt: NOW, sponsored: false },
  };
  const ctx = { routeAnchors: [{ name: "杭州", location: { lng: 120.15, lat: 30.27 } }] };

  const before = scoreFit(exp, dnaWith(), ctx);
  // learnFromRejection 对「太折腾」做的正是这两步
  const after = scoreFit(exp, dnaWith({
    behavior: { detourTolerance: 0.3, comfortNeed: 0.7 },
  }), ctx);

  assert.ok(after.score < before.score,
    `怕折腾之后同一个远处体验该掉分，实际 ${before.score} → ${after.score}。`
    + "如果这里不变，画像里写的「太折腾」就是空转的");
});

test("不怕折腾的人，同一个体验的 Fit 反而更高", async () => {
  const { scoreFit } = await import("@/lib/experience/fit");
  const exp = {
    id: "x", domain: "outdoor" as const, title: "远处的山", modality: "",
    window: { kind: "always" } as const, facts: { 建议时长小时: 3 },
    anchors: [{ lng: 120.5, lat: 30.45 }],
    value: { rarity: 0, uniqueness: 0, seasonality: 0, timeScarcity: 0, score: 0 },
    trust: { source: "amap" as const, confidence: 0.85, fetchedAt: NOW, sponsored: false },
  };
  const ctx = { routeAnchors: [{ name: "杭州", location: { lng: 120.15, lat: 30.27 } }] };

  const neutral = scoreFit(exp, dnaWith(), ctx);
  const tough = scoreFit(exp, dnaWith({
    behavior: { detourTolerance: 0.9, comfortNeed: 0.2 },
  }), ctx);
  assert.ok(tough.score > neutral.score);
});

test("★ 分级会随画像改变 —— 怕折腾之后，轻松的那个顶上主盒位", () => {
  const plan = planWith([day(1, [
    // 一个要走很远的（远离锚点），一个就在旁边的
    activity({ order: 1, startTime: "09:00", category: "风景名胜",
      location: { lng: 121.5, lat: 31.2 }, durationMinutes: 360 }),
    activity({ order: 2, startTime: "14:00", category: "风景名胜",
      location: { lng: 120.16, lat: 30.28 }, durationMinutes: 90 }),
    activity({ order: 3, startTime: "17:00", category: "风景名胜",
      location: { lng: 121.4, lat: 31.1 }, durationMinutes: 300 }),
  ])]);

  const tough = buildSchedule(plan, dnaWith({
    behavior: { detourTolerance: 0.9, comfortNeed: 0.2 },
  }));
  const afraid = buildSchedule(plan, dnaWith({
    behavior: { detourTolerance: 0.2, comfortNeed: 0.9 },
  }));

  const mainOrders = (r: typeof tough) => r.boxes.filter((b) => b.tier === "main")
    .map((b) => (b.primaryRef.kind === "activity" ? b.primaryRef.order : -1)).sort();

  assert.ok(mainOrders(afraid).includes(2),
    "怕折腾的人，就在旁边那个短行程必须进主盒位");
  assert.notDeepEqual(mainOrders(tough), mainOrders(afraid),
    "两种画像下的主盒不该一模一样，否则学习没有生效");
});
