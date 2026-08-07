import assert from "node:assert/strict";
import { test } from "node:test";
import {
  estimateIntercityMinutes, estimateRailMinutes, haversine, pickIntercityMode, pickRailMode,
} from "@/lib/geo";

/**
 * 12306 查不到可售车次时的兜底时长。
 * 回归目标：曾经直接沿用 estimateIntercityMinutes(pickIntercityMode(...))，
 * 导致标着「高铁」的行程拿到航班时长（>1200km 判成飞机、600km/h）。
 */

const P = {
  上海: { lng: 121.4737, lat: 31.2304 },
  北京: { lng: 116.4075, lat: 39.904 },
  广州: { lng: 113.2644, lat: 23.1291 },
  天津: { lng: 117.1902, lat: 39.1256 },
  苏州: { lng: 120.6196, lat: 31.2994 },
};

// 真实高铁历时（分钟），用于标定
const REAL: [keyof typeof P, keyof typeof P, number][] = [
  ["上海", "北京", 277],
  ["北京", "广州", 480],
  ["上海", "广州", 420],
  ["北京", "天津", 33],
  ["上海", "苏州", 25],
];

test("★ 兜底时长与真实高铁历时的偏差控制在 90 分钟内", () => {
  for (const [a, b, real] of REAL) {
    const meters = haversine(P[a], P[b]);
    const estimate = estimateRailMinutes(meters);
    const drift = Math.abs(estimate - real);
    assert.ok(drift <= 90, `${a}→${b}: 估算 ${estimate} vs 真实 ${real}，偏差 ${drift} 分钟过大`);
  }
});

test("★ 长距离不得退化成航班时长", () => {
  // 北京→广州 约 1890km，pickIntercityMode 会判成 flight
  const meters = haversine(P.北京, P.广州);
  assert.equal(pickIntercityMode(meters), "flight", "前提：该距离确实会被判成飞机");

  const flightMinutes = estimateIntercityMinutes("flight", meters);
  const railMinutes = estimateRailMinutes(meters);

  assert.ok(
    railMinutes > flightMinutes,
    `铁路时长 ${railMinutes} 必须长于航班时长 ${flightMinutes}`,
  );
  assert.ok(railMinutes >= 450, `北京→广州 高铁不应短于 450 分钟，实际 ${railMinutes}`);
});

test("★ 短途城际按高铁算，不按普速", () => {
  // 京津城际 111km / 33 分钟。阈值若设成 150km 会误判成普速，估出 89 分钟。
  const meters = haversine(P.北京, P.天津);
  assert.ok(meters < 150_000, "前提：京津直线距离小于 150km");
  assert.equal(pickRailMode(meters), "highspeed_rail");
  assert.ok(estimateRailMinutes(meters) < 70, "京津不应估成一个多小时以上");
});

test("50km 以下才当普速", () => {
  assert.equal(pickRailMode(49_000), "train");
  assert.equal(pickRailMode(50_000), "highspeed_rail");
});

test("时长随距离单调递增", () => {
  let previous = 0;
  for (const km of [60, 200, 500, 1000, 2000]) {
    const minutes = estimateRailMinutes(km * 1000);
    assert.ok(minutes > previous, `${km}km 的估算未随距离增加`);
    previous = minutes;
  }
});
