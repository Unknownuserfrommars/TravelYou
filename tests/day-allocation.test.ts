import assert from "node:assert/strict";
import { test } from "node:test";
import { allocateDays, legTransitDays } from "@/lib/pipeline/day-allocation";
import type { AllocationCity } from "@/lib/pipeline/day-allocation";

const cities: AllocationCity[] = [
  { cityName: "北京", tier: "t1", poiCount: 12, interestMatchRatio: 0.75 },
  { cityName: "天津", tier: "t1_5", poiCount: 9, interestMatchRatio: 0.44 },
  { cityName: "济南", tier: "t2", poiCount: 8, interestMatchRatio: 0.62 },
];

test("legTransitDays 按规格书 §8.2 的三档折算", () => {
  assert.equal(legTransitDays(270), 1.0);
  assert.equal(legTransitDays(240), 1.0);
  assert.equal(legTransitDays(239), 0.5);
  assert.equal(legTransitDays(120), 0.5);
  assert.equal(legTransitDays(119), 0);
});

test("★ 日期必须被完整覆盖：分配天数之和恒等于总天数", () => {
  // 这条是 V-COVER-01 的前提。交通日不从日期池中扣除，
  // 否则会出现"第 N 天缺失"导致任务失败。
  for (const totalDays of [3, 4, 7, 10, 21, 30]) {
    const result = allocateDays(cities, totalDays, [270, 35, 95, 210]);
    assert.equal(
      result.dayCounts.reduce((a, b) => a + b, 0),
      totalDays,
      `${totalDays} 天时分配之和不等于总天数`,
    );
    for (const d of result.dayCounts) assert.ok(d >= 1, "每城至少一天");
  }
});

test("规格书 §8.2 手算用例：7 天 3 城，含出发段与返程段", () => {
  // 上海→北京 270min、北京→天津 35min、天津→济南 95min、济南→上海 210min
  const legs = [270, 35, 95, 210];
  const result = allocateDays(cities, 7, legs);

  // f = 1.0 + 0 + 0 + 0.5 = 1.5 → ceil = 2（仅用于降低当天活动容量）
  assert.equal(result.transitDays, 2);
  assert.equal(result.remaining, 7 - 3);
  assert.equal(result.dayCounts.reduce((a, b) => a + b, 0), 7);
  // 权重最高的北京应拿到额外天数
  assert.ok(result.dayCounts[0] >= result.dayCounts[1]);
});

test("transitDays 计入首尾段——漏算会低估交通负担", () => {
  const withEnds = allocateDays(cities, 7, [270, 35, 95, 210]);
  const withoutEnds = allocateDays(cities, 7, [35, 95]);
  assert.equal(withEnds.transitDays, 2);
  assert.equal(withoutEnds.transitDays, 0);
  // 日期覆盖不受影响，但交通负担的判断差了 2 天
  assert.equal(withEnds.dayCounts.reduce((a, b) => a + b, 0), 7);
  assert.equal(withoutEnds.dayCounts.reduce((a, b) => a + b, 0), 7);
});

test("城市数超过总天数时抛 E-INPUT-003", () => {
  assert.throws(
    () => allocateDays(cities, 2, [270, 35, 95, 210]),
    (err: Error) => err.message.includes("E-INPUT-003"),
  );
});

test("★ 单城行程必须拿到全部天数", () => {
  // 回归：上限写死 ceil(totalDays×0.6) 时，单城 3 天只分到 2 天
  // ——多出来的一天无处可分被吞掉，随后 V-COVER-01 判「第 3 天缺失」整次生成失败。
  const single = [cities[0]];
  for (const totalDays of [1, 2, 3, 4, 5, 7, 14, 30]) {
    const result = allocateDays(single, totalDays, [440, 440]);
    assert.equal(
      result.dayCounts[0], totalDays,
      `${totalDays} 天单城行程只分到 ${result.dayCounts[0]} 天`,
    );
  }
});

test("★ 任意城市数下，分配总和恒等于总天数", () => {
  for (let n = 1; n <= 5; n++) {
    const subset = Array.from({ length: n }, (_, i) => cities[i % cities.length]);
    for (const totalDays of [n, n + 1, n + 3, 10, 21, 30]) {
      if (totalDays < n) continue;
      const legs = Array.from({ length: n + 1 }, () => 440);
      const result = allocateDays(subset, totalDays, legs);
      assert.equal(
        result.dayCounts.reduce((a, b) => a + b, 0), totalDays,
        `${n} 城 / ${totalDays} 天：总和不等于总天数`,
      );
    }
  }
});

test("多城时单城不超过总天数的 60%", () => {
  const skewed: AllocationCity[] = [
    { cityName: "北京", tier: "t1", poiCount: 12, interestMatchRatio: 1 },
    { cityName: "廊坊", tier: "t3_plus", poiCount: 1, interestMatchRatio: 0 },
  ];
  const result = allocateDays(skewed, 10, [30, 30, 30]);
  const cap = Math.ceil(10 * 0.6);
  for (const d of result.dayCounts) assert.ok(d <= cap, `${d} 超过上限 ${cap}`);
});
