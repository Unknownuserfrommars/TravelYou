import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MODE_WEIGHTS, generalizedCost, rankCandidates, explainChoice,
  FLIGHT_ACCESS_MINUTES, RAIL_ACCESS_MINUTES, isOvernightSleeper,
} from "@/lib/pipeline/intercity";
import { scheduleLossMinutes } from "@/lib/pipeline/intercity/cost";
import type { RouteCandidate } from "@/lib/pipeline/intercity";
import type { DirectTrain } from "@/lib/providers/train/12306";

const FETCHED = "2026-08-08T00:00:00.000Z";

function candidate(over: Partial<RouteCandidate> & {
  strategy: string; departTime: string; arriveTime: string;
  vehicleMinutes: number; totalCostCents: number;
}): RouteCandidate {
  const kind = over.kind ?? "rail";
  const access = kind === "rail" ? RAIL_ACCESS_MINUTES : FLIGHT_ACCESS_MINUTES;
  return {
    kind, mode: kind === "rail" ? "highspeed_rail" : "flight",
    segments: [], arriveDayOffset: 0,
    doorToDoorMinutes: over.vehicleMinutes + access,
    transferCount: 0, savesHotelNight: false,
    options: [], provider: "test", fetchedAt: FETCHED, note: "",
    ...over,
  } as RouteCandidate;
}

/** 上海→北京实测：高铁乘坐 277 分 ¥661/人，航班飞行 125 分 ¥590/人。 */
const shanghaiBeijingRail = candidate({
  strategy: "direct-rail", kind: "rail",
  departTime: "07:00", arriveTime: "11:37",
  vehicleMinutes: 277, totalCostCents: 132200,
});
const shanghaiBeijingFlight = candidate({
  strategy: "direct-flight", kind: "flight",
  departTime: "10:00", arriveTime: "12:05",
  vehicleMinutes: 125, totalCostCents: 118000,
});

test("★ 比的是门到门 + 误点余量，不是时刻表上的乘坐时长", () => {
  // 上海→北京：飞行 125 分 vs 高铁 277 分，只看这两个数会以为飞机快一倍。
  // 实际参与比较的是 125+180+45=350 与 277+40=317。
  assert.ok(
    shanghaiBeijingFlight.vehicleMinutes < shanghaiBeijingRail.vehicleMinutes,
    "前提：纯飞行时间更短",
  );
  const railCost = generalizedCost(shanghaiBeijingRail, "balanced", false, 38000);
  const flightCost = generalizedCost(shanghaiBeijingFlight, "balanced", false, 38000);

  // 时间成本 = 有效分钟 × 时间价值，据此反推有效分钟
  const railMinutes = railCost.timeCents / MODE_WEIGHTS.balanced.timeValueCentsPerMinute;
  const flightMinutes = flightCost.timeCents / MODE_WEIGHTS.balanced.timeValueCentsPerMinute;
  assert.equal(railMinutes, 277 + RAIL_ACCESS_MINUTES);
  assert.equal(flightMinutes, 125 + FLIGHT_ACCESS_MINUTES + 45);
  assert.ok(flightMinutes > railMinutes, "计入两端与误点后，飞机并不更快");
});

test("★ 票价相当时，门到门更短的高铁胜出", () => {
  // 把航班票价调到与高铁相当（真实低价票才会更便宜）
  const pricierFlight = { ...shanghaiBeijingFlight, totalCostCents: 140000 };
  const [best] = rankCandidates(
    [shanghaiBeijingRail, pricierFlight], "balanced", false, 38000,
  );
  assert.equal(best.candidate.strategy, "direct-rail");
});

test("★ 同一组候选，穷游与舒适选出不同方案", () => {
  // 长线：普速 15 小时 ¥800 vs 航班 3h20 ¥1600（2 人合计）
  const rail = candidate({
    strategy: "direct-rail", kind: "rail",
    departTime: "08:00", arriveTime: "23:00",
    vehicleMinutes: 900, totalCostCents: 80000,
  });
  const flight = candidate({
    strategy: "direct-flight", kind: "flight",
    departTime: "09:00", arriveTime: "12:20",
    vehicleMinutes: 200, totalCostCents: 160000,
  });

  const budgetPick = rankCandidates([rail, flight], "budget", false, 24000)[0];
  const comfortPick = rankCandidates([rail, flight], "comfortable", false, 24000)[0];

  assert.equal(budgetPick.candidate.strategy, "direct-rail", "穷游看重省钱");
  assert.equal(comfortPick.candidate.strategy, "direct-flight", "舒适看重省时间");
});

test("时间价值随档位递增", () => {
  assert.ok(MODE_WEIGHTS.budget.timeValueCentsPerMinute
    < MODE_WEIGHTS.balanced.timeValueCentsPerMinute);
  assert.ok(MODE_WEIGHTS.balanced.timeValueCentsPerMinute
    < MODE_WEIGHTS.comfortable.timeValueCentsPerMinute);
});

test("★ 夕发朝至：省下的住宿计入后才可能翻盘", () => {
  // 白天高铁 6 小时 ¥800；夜车 11 小时 ¥400，但省一晚住宿
  const day = candidate({
    strategy: "direct-rail", kind: "rail",
    departTime: "09:00", arriveTime: "15:00",
    vehicleMinutes: 360, totalCostCents: 80000,
  });
  const night = candidate({
    strategy: "overnight-rail", kind: "rail",
    departTime: "20:00", arriveTime: "07:00",
    vehicleMinutes: 660, totalCostCents: 40000,
    savesHotelNight: true, arriveDayOffset: 1,
  });

  const hotelCents = 38000; // 一线城市均衡档一晚
  const withSaving = rankCandidates([day, night], "budget", false, hotelCents)[0];
  assert.equal(withSaving.candidate.strategy, "overnight-rail", "穷游档夜车应胜出");
  assert.equal(withSaving.cost.hotelSavingCents, hotelCents);

  // 同样两个候选，若不省住宿（hotelCents=0）则夜车的优势小得多
  const noSaving = rankCandidates([day, night], "comfortable", false, 0)[0];
  assert.equal(noSaving.candidate.strategy, "direct-rail", "舒适档且无住宿收益时应选白天车");
});

test("换乘按档位罚分：舒适档罚得最重", () => {
  const direct = candidate({
    strategy: "direct-flight", kind: "flight",
    departTime: "09:00", arriveTime: "12:00",
    vehicleMinutes: 180, totalCostCents: 200000,
  });
  const transfer = candidate({
    strategy: "transfer-flight", kind: "flight",
    departTime: "08:00", arriveTime: "12:30",
    vehicleMinutes: 200, totalCostCents: 150000, transferCount: 1,
  });

  assert.equal(
    rankCandidates([direct, transfer], "budget", false, 0)[0].candidate.strategy,
    "transfer-flight", "穷游愿意为省钱换乘",
  );
  assert.equal(
    rankCandidates([direct, transfer], "comfortable", false, 0)[0].candidate.strategy,
    "direct-flight", "舒适档避免换乘",
  );
});

test("★ 返程越早出发，当天损失越大（取代硬性过滤）", () => {
  const early = candidate({
    strategy: "direct-flight", kind: "flight",
    departTime: "06:05", arriveTime: "07:50",
    vehicleMinutes: 105, totalCostCents: 100000,
  });
  const evening = candidate({
    strategy: "direct-flight", kind: "flight",
    departTime: "17:15", arriveTime: "19:15",
    vehicleMinutes: 120, totalCostCents: 100000,
  });

  assert.ok(
    scheduleLossMinutes(early, true) > scheduleLossMinutes(evening, true),
    "早班机应损失更多当天时间",
  );
  const [best] = rankCandidates([early, evening], "balanced", true, 0);
  assert.equal(best.candidate.departTime, "17:15", "同价时应选傍晚返程");
});

test("去程越晚到达，当天损失越大", () => {
  const noon = candidate({
    strategy: "direct-rail", kind: "rail",
    departTime: "08:00", arriveTime: "12:00",
    vehicleMinutes: 240, totalCostCents: 100000,
  });
  const night = candidate({
    strategy: "direct-rail", kind: "rail",
    departTime: "18:00", arriveTime: "22:00",
    vehicleMinutes: 240, totalCostCents: 100000,
  });
  assert.ok(scheduleLossMinutes(noon, false) < scheduleLossMinutes(night, false));
  assert.equal(rankCandidates([night, noon], "balanced", false, 0)[0].candidate.arriveTime, "12:00");
});

test("成本明细可解释：各项相加等于广义成本", () => {
  const c = generalizedCost(shanghaiBeijingRail, "balanced", false, 38000);
  assert.equal(
    c.ticketCents + c.timeCents + c.transferCents + c.scheduleCents - c.hotelSavingCents,
    c.generalizedCents,
  );
});

test("解释文案说明为什么选它", () => {
  const ranked = rankCandidates(
    [shanghaiBeijingRail, shanghaiBeijingFlight], "balanced", false, 38000,
  );
  const reason = explainChoice(ranked[0], ranked[1]);
  assert.match(reason, /门到门/);
  assert.ok(reason.length > 5);
});

// ── 夕发朝至判定 ────────────────────────────────────────────────────────

function train(over: Partial<DirectTrain> = {}): DirectTrain {
  return {
    trainNumber: "K1234", fromStation: "北京西", toStation: "西安",
    departTime: "20:00", arriveTime: "07:20", durationMinutes: 11 * 60 + 20,
    fares: [{ seatName: "硬卧", priceCents: 30000, availability: "有", bookable: true }],
    fetchedAt: FETCHED,
    ...over,
  };
}

test("★ 夕发朝至：晚发、次日早到、有卧铺", () => {
  assert.equal(isOvernightSleeper(train()), true);
});

test("白天车次不算夕发朝至", () => {
  assert.equal(isOvernightSleeper(train({
    departTime: "08:00", arriveTime: "14:00", durationMinutes: 360,
  })), false);
});

test("没有卧铺席别的不算", () => {
  assert.equal(isOvernightSleeper(train({
    fares: [{ seatName: "硬座", priceCents: 12000, availability: "有", bookable: true }],
  })), false);
});

test("次日下午才到的不算（睡过头了）", () => {
  assert.equal(isOvernightSleeper(train({
    departTime: "20:00", arriveTime: "16:00", durationMinutes: 20 * 60,
  })), false);
});

test("跨两晚的不算", () => {
  assert.equal(isOvernightSleeper(train({
    departTime: "20:00", arriveTime: "08:00", durationMinutes: 36 * 60,
  })), false);
});

test("卧铺票不可售时不算", () => {
  assert.equal(isOvernightSleeper(train({
    fares: [{ seatName: "硬卧", priceCents: 30000, availability: "无", bookable: false }],
  })), false);
});

// ── 跨天的代价 ──────────────────────────────────────────────────────────

test("★ 跨天到达要计入丢掉的一整天", () => {
  // 次日 07:00 到：当天钟点看起来很早（零损失），
  // 但出发那天整天不在目的城，那一天的游玩时间全没了。
  const overnight = candidate({
    strategy: "overnight-rail", kind: "rail",
    departTime: "21:15", arriveTime: "07:00",
    vehicleMinutes: 590, totalCostCents: 110000,
    savesHotelNight: true, arriveDayOffset: 1,
  });
  const sameDay = candidate({
    strategy: "direct-rail", kind: "rail",
    departTime: "07:00", arriveTime: "11:37",
    vehicleMinutes: 277, totalCostCents: 132200,
  });

  // 跨天必须整整多罚一天的可游玩时间
  const lossGap = scheduleLossMinutes(overnight, false) - scheduleLossMinutes(sameDay, false);
  assert.ok(lossGap >= 500, `跨天应多罚约一整天，实际只多 ${lossGap} 分钟`);

  // 票价差不大时，早班高铁应胜出（省一晚住宿盖不过白丢一天）
  const closelyPricedOvernight = { ...overnight, totalCostCents: 125000 };
  const [balancedBest] = rankCandidates(
    [closelyPricedOvernight, sameDay], "balanced", false, 38000,
  );
  assert.equal(balancedBest.candidate.strategy, "direct-rail");

  // 舒适档时间很贵，无论如何都不该选夜车
  const [comfortBest] = rankCandidates([overnight, sameDay], "comfortable", false, 38000);
  assert.equal(comfortBest.candidate.strategy, "direct-rail");
});

test("★ 晚间到达会吃掉当天全部可游玩时间", () => {
  // 20:15 落地 + 120 分钟机场缓冲 = 22:15，当天一分钟都用不上。
  // 按「比中午晚多久」只罚 495 分钟，会低估近一半。
  const lateFlight = candidate({
    strategy: "direct-flight", kind: "flight",
    departTime: "18:15", arriveTime: "20:15",
    vehicleMinutes: 120, totalCostCents: 92000,
  });
  assert.equal(scheduleLossMinutes(lateFlight, false), 900, "应罚满一整天");

  const middayFlight = candidate({
    strategy: "direct-flight", kind: "flight",
    departTime: "09:15", arriveTime: "11:20",
    vehicleMinutes: 125, totalCostCents: 118000,
  });
  assert.ok(scheduleLossMinutes(middayFlight, false) < 500, "中午到达应保留大半天");
});

test("长途且没有当日到达的选项时，夕发朝至仍然胜出", () => {
  // 北京→乌鲁木齐：白天车也要跑到第二天，那就不如睡一觉
  const overnight = candidate({
    strategy: "overnight-rail", kind: "rail",
    departTime: "20:00", arriveTime: "09:00",
    vehicleMinutes: 780, totalCostCents: 60000,
    savesHotelNight: true, arriveDayOffset: 1,
  });
  const daytime = candidate({
    strategy: "direct-rail", kind: "rail",
    departTime: "08:00", arriveTime: "21:00",
    vehicleMinutes: 780, totalCostCents: 60000,
  });
  const [best] = rankCandidates([overnight, daytime], "budget", false, 18000);
  assert.equal(best.candidate.strategy, "overnight-rail", "同价同时长时夜车省住宿又不占白天");
});
