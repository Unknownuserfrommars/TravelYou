import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseFlights, parseTransferItineraries, selectCabin, toFlightOption, transferClockTimes,
} from "@/lib/providers/flight/variflight";
import { cityIataCode, hasAirport } from "@/lib/providers/flight/city-codes";
import { nearbyAirportCities } from "@/lib/providers/flight/airports";

const FETCHED = "2026-08-08T00:00:00.000Z";

/** 取自 VariFlight 真实响应（上海虹桥 → 北京大兴 MU6874）。 */
function rawFlight(over: Record<string, unknown> = {}) {
  return {
    flightcompany: "MU", flightno: "MU6874",
    flightdepcode: "SHA", flightarrcode: "PKX",
    depaptcname: "上海虹桥", arraptcname: "北京大兴",
    flightdeptimeplandate: 1786764000,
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
  assert.equal(flight.durationMinutes, 125);
  assert.equal(flight.distanceKm, 1178);
});

test("舱位按价格升序，价格转成分", () => {
  const [flight] = parseFlights([rawFlight()], FETCHED);
  assert.deepEqual(flight.cabins.map((c) => c.className), ["经济舱", "公务舱"]);
  assert.equal(flight.cabins[0].priceCents, 59000);
});

test("经停航班被剔除 —— 会让「到站即可活动」的时间窗失真", () => {
  assert.equal(parseFlights([rawFlight({ stopflag: 1 })], FETCHED).length, 0);
  assert.equal(parseFlights([rawFlight({ stopflag: 0 })], FETCHED).length, 1);
});

test("无有效票价的航班被剔除", () => {
  assert.equal(parseFlights([rawFlight({ cabins: [] })], FETCHED).length, 0);
});

test("选舱：穷游/均衡取最便宜，舒适优先公务舱", () => {
  const [flight] = parseFlights([rawFlight()], FETCHED);
  assert.equal(selectCabin(flight, "budget")?.className, "经济舱");
  assert.equal(selectCabin(flight, "comfortable")?.className, "公务舱");
});

test("PricedOption 按人数计总价，来源标 live", () => {
  const [flight] = parseFlights([rawFlight()], FETCHED);
  const option = toFlightOption(flight, 2, "balanced");
  assert.deepEqual(option?.amount, { kind: "exact", cents: 118000 });
  assert.equal(option?.sourceType, "live");
});

// ── 邻近机场 ────────────────────────────────────────────────────────────

test("★ 没有机场的城市能找到邻近机场city", () => {
  assert.equal(hasAirport("苏州"), false, "苏州没有民航机场");
  // 苏州坐标
  const nearby = nearbyAirportCities({ lng: 120.6196, lat: 31.2994 }, 200_000, 2);
  const names = nearby.map((c) => c.name);
  assert.ok(names.length > 0, "苏州附近应能找到机场城市");
  assert.ok(
    names.includes("上海") || names.includes("无锡"),
    `苏州附近应有上海或无锡，实际 ${names.join("/")}`,
  );
});

test("邻近机场按距离升序并排除自身", () => {
  const nearby = nearbyAirportCities({ lng: 121.4737, lat: 31.2304 }, 300_000, 5, "上海");
  assert.ok(!nearby.some((c) => c.name === "上海"), "应排除自身");
  for (let i = 1; i < nearby.length; i++) {
    assert.ok(nearby[i].distanceMeters >= nearby[i - 1].distanceMeters, "应按距离升序");
  }
});

test("超出半径的机场城市不返回", () => {
  // 拉萨方圆 200km 内没有别的机场城市
  assert.equal(nearbyAirportCities({ lng: 91.1409, lat: 29.6456 }, 200_000, 3, "拉萨").length, 0);
});

test("城市 IATA 码解析", () => {
  assert.equal(cityIataCode("北京市"), "BJS");
  assert.equal(cityIataCode("漠河市"), "OHE");
  assert.equal(cityIataCode("苏州"), null);
});

// ── 中转航班 ────────────────────────────────────────────────────────────

/** 取自 transfer 端点的真实响应形态。 */
const transferLeg = (over: Record<string, unknown> = {}) => ({
  FlightNo: "MU6563",
  DepTime: "2026-08-15 06:20:00", ArrTime: "2026-08-15 10:50:00",
  DepCityZh: "上海", ArrCityZh: "成都",
  DepAirportZh: "上海浦东", ArrAirportZh: "成都天府",
  ...over,
});

test("★ 单段（直飞）条目被剔除 —— 直飞由带票价的端点覆盖", () => {
  const out = parseTransferItineraries([[transferLeg()]], FETCHED);
  assert.equal(out.length, 0, "只有一段的不是中转");
});

test("两段中转被解析，衔接时间与总时长正确", () => {
  const raw = [[
    transferLeg(),
    transferLeg({
      FlightNo: "TV9882",
      DepTime: "2026-08-15 12:20:00", ArrTime: "2026-08-15 15:00:00",
      DepCityZh: "成都", ArrCityZh: "拉萨",
      DepAirportZh: "成都天府", ArrAirportZh: "拉萨贡嘎",
    }),
  ]];
  const [itin] = parseTransferItineraries(raw, FETCHED);
  assert.equal(itin.legs.length, 2);
  assert.deepEqual(itin.connectionMinutes, [90], "10:50 到、12:20 走 = 90 分钟");
  assert.equal(itin.totalMinutes, 8 * 60 + 40, "06:20 → 15:00");

  const clocks = transferClockTimes(itin);
  assert.equal(clocks.departTime, "06:20");
  assert.equal(clocks.arriveTime, "15:00");
});

test("跨天中转按完整日期计算，不会算出负时长", () => {
  const raw = [[
    transferLeg({ DepTime: "2026-08-15 21:00:00", ArrTime: "2026-08-15 23:40:00" }),
    transferLeg({
      FlightNo: "CA111",
      DepTime: "2026-08-16 07:30:00", ArrTime: "2026-08-16 10:10:00",
    }),
  ]];
  const [itin] = parseTransferItineraries(raw, FETCHED);
  assert.equal(itin.connectionMinutes[0], 470, "隔夜衔接 7 小时 50 分");
  assert.ok(itin.totalMinutes > 0);
});

test("时间倒挂的脏数据被丢弃", () => {
  const raw = [[
    transferLeg({ DepTime: "2026-08-15 10:00:00", ArrTime: "2026-08-15 09:00:00" }),
    transferLeg({ FlightNo: "X1" }),
  ]];
  assert.equal(parseTransferItineraries(raw, FETCHED).length, 0);
});
