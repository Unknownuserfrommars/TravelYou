import assert from "node:assert/strict";
import { test } from "node:test";
import { parseFlights, selectCabin, toFlightOption } from "@/lib/providers/flight/variflight";
import { cityIataCode, hasAirport } from "@/lib/providers/flight/city-codes";
import {
  chooseIntercity, flightDoorToDoor, railDoorToDoor, scheduleByTimeOfDay,
  FLIGHT_ACCESS_MINUTES, RAIL_ACCESS_MINUTES,
} from "@/lib/pipeline/intercity";
import type { DirectTrain } from "@/lib/providers/train/12306";
import type { DirectFlight } from "@/lib/providers/flight/variflight";

const FETCHED = "2026-08-08T00:00:00.000Z";

/** 取自 VariFlight 真实响应（上海虹桥 → 北京大兴 MU6874）。 */
function rawFlight(over: Record<string, unknown> = {}) {
  return {
    flightcompany: "MU", flightno: "MU6874",
    flightdepcode: "SHA", flightarrcode: "PKX",
    depaptcname: "上海虹桥", arraptcname: "北京大兴",
    flightdeptimeplandate: 1786764000, // 2026-08-15 18:00 Asia/Shanghai
    flightarrtimeplandate: 1786771500, // +125 分钟
    depdate: "2026-08-15", distance: 1178, stopflag: 0, shareflag: 0,
    cabins: [
      { cabinclass: "C", classname: "公务舱", cabincode: "I", seatnum: 4, stprice: 8390, price: 1245, discount: 0.15 },
      { cabinclass: "Y", classname: "经济舱", cabincode: "V", seatnum: 10, stprice: 2150, price: 590, discount: 0.27 },
    ],
    ...over,
  };
}

test("解析真实响应：时刻换算到 Asia/Shanghai，时长由时间戳算出", () => {
  const [flight] = parseFlights([rawFlight()], FETCHED);
  assert.equal(flight.flightNo, "MU6874");
  assert.equal(flight.fromAirportName, "上海虹桥");
  assert.equal(flight.toAirportName, "北京大兴");
  assert.equal(flight.durationMinutes, 125);
  assert.match(flight.departTime, /^\d{2}:\d{2}$/);
  assert.match(flight.arriveTime, /^\d{2}:\d{2}$/);
  assert.equal(flight.distanceKm, 1178);
});

test("舱位按价格升序，价格转成分", () => {
  const [flight] = parseFlights([rawFlight()], FETCHED);
  assert.deepEqual(flight.cabins.map((c) => c.className), ["经济舱", "公务舱"]);
  assert.equal(flight.cabins[0].priceCents, 59000);
  assert.equal(flight.cabins[1].priceCents, 124500);
});

test("经停航班被剔除 —— 会让「到站即可活动」的时间窗失真", () => {
  assert.equal(parseFlights([rawFlight({ stopflag: 1 })], FETCHED).length, 0);
  assert.equal(parseFlights([rawFlight({ stopflag: 0 })], FETCHED).length, 1);
});

test("无有效票价的航班被剔除", () => {
  assert.equal(parseFlights([rawFlight({ cabins: [] })], FETCHED).length, 0);
  assert.equal(parseFlights([rawFlight({ cabins: [{ classname: "经济舱", price: 0 }] })], FETCHED).length, 0);
});

test("选舱：穷游/均衡取最便宜，舒适优先公务舱", () => {
  const [flight] = parseFlights([rawFlight()], FETCHED);
  assert.equal(selectCabin(flight, "budget")?.className, "经济舱");
  assert.equal(selectCabin(flight, "balanced")?.className, "经济舱");
  assert.equal(selectCabin(flight, "comfortable")?.className, "公务舱");
});

test("PricedOption 按人数计总价，来源标 live", () => {
  const [flight] = parseFlights([rawFlight()], FETCHED);
  const option = toFlightOption(flight, 2, "balanced");
  assert.deepEqual(option?.amount, { kind: "exact", cents: 118000 });
  assert.equal(option?.sourceType, "live");
  assert.equal(option?.provider, "variflight");
  assert.equal(option?.seatName, "经济舱");
});

test("没有机场的城市不参与航班比较", () => {
  assert.equal(hasAirport("苏州"), false, "苏州没有民航机场");
  assert.equal(cityIataCode("苏州"), null);
  assert.equal(cityIataCode("北京市"), "BJS");
  assert.equal(cityIataCode("上海"), "SHA");
});

// ── 门到门比较 ──────────────────────────────────────────────────────────

function train(durationMinutes: number, priceCents: number): DirectTrain {
  return {
    trainNumber: "G12", fromStation: "上海虹桥", toStation: "北京南",
    departTime: "10:00", arriveTime: "14:24", durationMinutes,
    fares: [{ seatName: "二等座", priceCents, availability: "有", bookable: true }],
    fetchedAt: FETCHED,
  };
}

function flight(durationMinutes: number, priceCents: number): DirectFlight {
  const [f] = parseFlights([rawFlight({
    flightarrtimeplandate: 1786764000 + durationMinutes * 60,
    cabins: [{ cabinclass: "Y", classname: "经济舱", seatnum: 9, stprice: priceCents / 100, price: priceCents / 100, discount: 0.5 }],
  })], FETCHED);
  return f;
}

test("★ 必须按门到门比，不能比纯乘坐时长", () => {
  // 上海→北京实测：高铁 264 分钟、航班 125 分钟。
  // 只比乘坐时长会得出「飞机快一倍」的错误结论；
  // 加上两端耗时后 304 vs 305，几乎持平，应当选高铁。
  const t = train(264, 66100);
  const f = flight(125, 59000);

  assert.ok(f.durationMinutes < t.durationMinutes, "前提：纯乘坐时长飞机更短");
  assert.equal(railDoorToDoor(t), 264 + RAIL_ACCESS_MINUTES);
  assert.equal(flightDoorToDoor(f), 125 + FLIGHT_ACCESS_MINUTES);

  const choice = chooseIntercity(t, f, 2, "balanced");
  assert.equal(choice?.kind, "rail", "门到门持平时应选高铁");
});

test("长距离飞机确实更快时选飞机", () => {
  // 北京→广州：高铁约 480 分钟，航班约 200 分钟
  const choice = chooseIntercity(train(480, 86200), flight(200, 98000), 2, "balanced");
  assert.equal(choice?.kind, "flight");
  assert.equal(choice?.mode, "flight");
  assert.equal(choice?.doorToDoorMinutes, 200 + FLIGHT_ACCESS_MINUTES);
});

test("飞机贵得多却只快一点时选火车", () => {
  // 门到门快 75 分钟，但贵 3 倍多 —— 不值
  const choice = chooseIntercity(train(400, 50000), flight(185, 200000), 2, "balanced");
  assert.equal(choice?.kind, "rail");
  assert.match(choice!.reason, /贵/);
});

test("只有一种可用时直接选它", () => {
  assert.equal(chooseIntercity(train(300, 50000), null, 2, "balanced")?.kind, "rail");
  assert.equal(chooseIntercity(null, flight(150, 80000), 2, "balanced")?.kind, "flight");
  assert.equal(chooseIntercity(null, null, 2, "balanced"), null);
});

test("车次前缀决定高铁还是普速", () => {
  const g = chooseIntercity(train(300, 50000), null, 2, "balanced");
  assert.equal(g?.mode, "highspeed_rail");

  const slow = { ...train(700, 20000), trainNumber: "K1234" };
  assert.equal(chooseIntercity(slow, null, 2, "balanced")?.mode, "train");
});

// ── 班次时段筛选 ────────────────────────────────────────────────────────

const sched = (departTime: string, arriveTime: string, durationMinutes: number) =>
  ({ departTime, arriveTime, durationMinutes });

test("★ 返程不能选让当天排不下活动的早班次", () => {
  // 真实回归：曾选中 06:05 起飞的航班，减去 180 分钟机场缓冲后
  // 当天所有活动被过滤光，行程出现空白的一天。
  const options = [
    sched("06:05", "07:50", 105), // 最短，但缓冲后要求活动 03:05 前结束
    sched("17:15", "19:15", 120),
    sched("21:40", "23:35", 115),
  ];
  const [best] = scheduleByTimeOfDay(options, true, FLIGHT_ACCESS_MINUTES);
  assert.equal(best.departTime, "17:15", "应选傍晚班次而不是最短的早班机");
});

test("去程偏好中午前后到达", () => {
  const options = [
    sched("06:00", "08:00", 120),
    sched("10:00", "12:10", 130),
    sched("21:00", "23:10", 130), // 到得太晚，当天没法安排
  ];
  const [best] = scheduleByTimeOfDay(options, false, FLIGHT_ACCESS_MINUTES);
  assert.equal(best.arriveTime, "12:10");
});

test("★ 全是红眼班次时仍返回真实班次，不因筛空退化成估算", () => {
  const onlyRedEye = [sched("05:30", "07:20", 110), sched("06:05", "07:50", 105)];
  const result = scheduleByTimeOfDay(onlyRedEye, true, FLIGHT_ACCESS_MINUTES);
  assert.equal(result.length, 2, "没有理想班次时也必须给出真实选项");
});

test("铁路缓冲更小，可接受更早的返程车次", () => {
  const options = [sched("08:00", "12:00", 240), sched("17:00", "21:00", 240)];
  // 铁路缓冲 40 分钟：08:00 发车 → 07:20 前结束活动，仍不理想
  const [railBest] = scheduleByTimeOfDay(options, true, RAIL_ACCESS_MINUTES);
  assert.equal(railBest.departTime, "17:00");
});

test("最多返回 3 个候选", () => {
  const many = Array.from({ length: 10 }, (_, i) =>
    sched(`${String(10 + i).padStart(2, "0")}:00`, `${String(12 + i).padStart(2, "0")}:00`, 120));
  assert.equal(scheduleByTimeOfDay(many, false, RAIL_ACCESS_MINUTES).length, 3);
});
