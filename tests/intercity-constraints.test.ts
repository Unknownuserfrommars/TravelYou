import assert from "node:assert/strict";
import { test } from "node:test";
import { STRATEGIES, planIntercityLeg } from "@/lib/pipeline/intercity";
import type { RouteStrategy, StrategyContext } from "@/lib/pipeline/intercity";

/**
 * P1 硬需求（「我不坐飞机」）的执行。
 *
 * 这一层的要求比「排序里给个大惩罚」严格得多：
 * 惩罚项在票价差足够大时会被翻盘，那就等于悄悄违反了用户的明确要求。
 * 所以这些测试全部围绕一句话——**被排除的方式绝不出现在结果里，
 * 哪怕代价是这一段给不出方案**。
 */

const FETCHED = "2026-08-08T00:00:00.000Z";

function ctx(over: Partial<StrategyContext> = {}): StrategyContext {
  return {
    from: { name: "上海", adcode: "310000", tier: "t1", location: { lng: 121.47, lat: 31.23 } },
    to: { name: "北京", adcode: "110000", tier: "t1", location: { lng: 116.4, lat: 39.9 } },
    date: "2026-09-01",
    travelers: 2,
    budgetMode: "balanced",
    distanceMeters: 1_060_000,
    isReturnLeg: false,
    hotelNightCents: 40_000,
    flightQuotaLeft: 4,
    ...over,
  } as StrategyContext;
}

/** 造一个固定产出的假策略，避免测试打真实接口。 */
function fakeStrategy(
  name: string,
  mode: "flight" | "highspeed_rail",
  totalCostCents: number,
  onRun?: () => void,
): RouteStrategy {
  const kind = mode === "flight" ? "flight" : "rail";
  return {
    name,
    description: name,
    produces: [mode],
    applies: () => true,
    async run() {
      onRun?.();
      return {
        candidates: [{
          strategy: name, kind, mode,
          segments: [{
            kind: kind === "flight" ? "flight" : "rail",
            ref: kind === "flight" ? "MU5100" : "G2",
            fromName: "上海", toName: "北京",
            departTime: "09:00", arriveTime: "13:00",
            departDayOffset: 0, arriveDayOffset: 0,
            durationMinutes: 240, costCents: totalCostCents,
            seatName: null, note: null,
          }],
          departTime: "09:00", arriveTime: "13:00", arriveDayOffset: 0,
          vehicleMinutes: 240,
          doorToDoorMinutes: kind === "flight" ? 420 : 280,
          totalCostCents,
          transferCount: 0, savesHotelNight: false,
          options: [{
            kind: "exact" as const, amount: { kind: "exact" as const, cents: totalCostCents },
            providerRef: kind === "flight" ? "MU5100" : "G2",
            seatName: null, sourceType: "live" as const,
          }],
          provider: "test", fetchedAt: FETCHED, note: "",
        }],
        flightLookupsUsed: kind === "flight" ? 1 : 0,
      };
    },
  } as unknown as RouteStrategy;
}

function emptyRailStrategy(): RouteStrategy {
  return {
    name: "rail",
    description: "empty rail",
    produces: ["train", "highspeed_rail"],
    applies: () => true,
    async run() { return { candidates: [], flightLookupsUsed: 0 }; },
  };
}

/** 临时替换注册表内容，测完还原。 */
async function withStrategies<T>(list: RouteStrategy[], fn: () => Promise<T>): Promise<T> {
  const saved = STRATEGIES.splice(0, STRATEGIES.length, ...list);
  try {
    return await fn();
  } finally {
    STRATEGIES.splice(0, STRATEGIES.length, ...saved);
  }
}

test("★ 禁飞时即使航班便宜得多，也绝不会被选中", async () => {
  // 故意让飞机比高铁便宜一半——如果只是「加个惩罚项」，这里就会翻车
  const list = [
    fakeStrategy("fake-flight", "flight", 30_000),
    fakeStrategy("fake-rail", "highspeed_rail", 120_000),
  ];

  const free = await withStrategies(list, () => planIntercityLeg(ctx()));
  assert.equal(free?.winner?.mode, "flight", "前提检查：不设限时飞机确实更优");

  const banned = await withStrategies(list, () => planIntercityLeg(ctx({ avoidModes: ["flight"] })));
  assert.equal(banned?.winner?.mode, "highspeed_rail");
  assert.equal(banned?.ranked.some((r) => r.candidate.mode === "flight"), false,
    "被排除的方式连候选列表都不该出现");
});

test("★ 禁飞时根本不去查航班接口，省的是真金白银的配额", async () => {
  let flightRuns = 0;
  const list = [
    fakeStrategy("fake-flight", "flight", 30_000, () => { flightRuns++; }),
    fakeStrategy("fake-rail", "highspeed_rail", 120_000),
  ];

  await withStrategies(list, () => planIntercityLeg(ctx()));
  assert.equal(flightRuns, 1, "前提检查：不设限时会查航班");

  flightRuns = 0;
  const banned = await withStrategies(list, () => planIntercityLeg(ctx({ avoidModes: ["flight"] })));
  assert.equal(flightRuns, 0, "禁飞后不应发出任何航班查询");
  assert.equal(banned?.flightLookupsUsed, 0);
});

test("★ 全部候选都被排除时不降级，而是明确告知没有合规方案", async () => {
  const list = [fakeStrategy("fake-flight", "flight", 30_000)];
  const result = await withStrategies(list, () => planIntercityLeg(ctx({ avoidModes: ["flight"] })));

  // 关键：不能因为「总得给个方案」就把飞机还回去
  assert.equal(result?.winner, null);
  assert.equal(result?.blockedByConstraint, true);
  assert.ok(result?.reason.includes("flight"));
});

test("排除一种方式不影响其他方式的正常排序", async () => {
  const list = [
    fakeStrategy("fake-flight", "flight", 30_000),
    fakeStrategy("rail-cheap", "highspeed_rail", 80_000),
    fakeStrategy("rail-pricey", "highspeed_rail", 200_000),
  ];
  const result = await withStrategies(list, () => planIntercityLeg(ctx({ avoidModes: ["flight"] })));

  assert.equal(result?.ranked.length, 2);
  assert.equal(result?.winner?.strategy, "rail-cheap");
});

test("没有硬约束时行为与之前完全一致", async () => {
  const list = [
    fakeStrategy("fake-flight", "flight", 30_000),
    fakeStrategy("fake-rail", "highspeed_rail", 120_000),
  ];
  const undefinedAvoid = await withStrategies(list, () => planIntercityLeg(ctx()));
  const emptyAvoid = await withStrategies(list, () => planIntercityLeg(ctx({ avoidModes: [] })));

  assert.equal(undefinedAvoid?.winner?.strategy, emptyAvoid?.winner?.strategy);
  assert.equal(undefinedAvoid?.ranked.length, emptyAvoid?.ranked.length);
  assert.equal(emptyAvoid?.blockedByConstraint, undefined);
});

test("真实注册表里每个策略都声明了 produces，否则禁用判断会漏", () => {
  for (const s of STRATEGIES) {
    assert.ok(Array.isArray(s.produces) && s.produces.length > 0,
      `策略 ${s.name} 未声明 produces`);
  }
});

test("★ 铁路无方案时即使低于航空距离阈值也会自动尝试飞机", async () => {
  let flightRuns = 0;
  const flight = fakeStrategy("flight", "flight", 40_000, () => { flightRuns++; });
  flight.applies = () => false; // 模拟距离低于常规 800km 阈值

  const result = await withStrategies(
    [emptyRailStrategy(), flight],
    () => planIntercityLeg(ctx({ distanceMeters: 500_000 })),
  );

  assert.equal(flightRuns, 1);
  assert.equal(result?.winner?.mode, "flight");
});

test("铁路有可售方案时仍遵守航空距离阈值，不浪费查询配额", async () => {
  let flightRuns = 0;
  const rail = fakeStrategy("rail", "highspeed_rail", 80_000);
  const flight = fakeStrategy("flight", "flight", 40_000, () => { flightRuns++; });
  flight.applies = () => false;

  const result = await withStrategies(
    [rail, flight],
    () => planIntercityLeg(ctx({ distanceMeters: 500_000 })),
  );

  assert.equal(flightRuns, 0);
  assert.equal(result?.winner?.mode, "highspeed_rail");
});
