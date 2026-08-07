import assert from "node:assert/strict";
import { test } from "node:test";
import { computeBudget, rebudget, roomsFor } from "@/lib/pipeline/rebudget";
import type { TripPlan } from "@/lib/types/trip";

/** 规格书 §8.3 手算用例的 fixture：2 人情侣，北京 2 晚 + 天津 1 晚，共 3 天，均衡档。 */
function fixture(): TripPlan {
  const now = "2026-08-08T00:00:00.000Z";
  const day = (i: number, city: string, ticketCents: number) => ({
    dayIndex: i,
    date: `2026-10-0${i}`,
    cityName: city,
    theme: null,
    activities: [
      {
        order: 1, poiId: `P${i}`, name: `景点${i}`, category: "风景名胜",
        location: { lng: 116.4, lat: 39.9 }, address: "地址", amapUri: "https://example.invalid",
        startTime: "09:00", durationMinutes: 120, ticketCents,
        suitableFor: [], reason: "",
      },
    ],
    transits: [],
    dailyTotalMinutes: 120,
    dailyCostCents: 0,
    notes: [],
  });

  return {
    schemaVersion: "2.0",
    summary: {
      title: "测试行程", originCity: "上海", returnCity: "上海",
      startDate: "2026-10-01", endDate: "2026-10-03", totalDays: 3,
      travelers: { count: 2, groupType: "couple" },
      pace: "balanced", budgetMode: "balanced",
      totalBudgetCents: 600000, estimatedTotalCents: 0,
      modelPlanId: "quick", generatedAt: now,
    },
    citySegments: [
      {
        index: 0, cityName: "北京", adcode: "110000",
        location: { lng: 116.4, lat: 39.9 }, cityTier: "t1",
        arriveDate: "2026-10-01", departDate: "2026-10-02", nights: 2, dayIndexes: [1, 2],
      },
      {
        index: 1, cityName: "天津", adcode: "120000",
        location: { lng: 117.2, lat: 39.1 }, cityTier: "t1_5",
        arriveDate: "2026-10-03", departDate: "2026-10-03", nights: 1, dayIndexes: [3],
      },
    ],
    intercityLegs: [
      {
        legIndex: 0, fromCity: "上海", toCity: "北京", departDate: "2026-10-01",
        mode: "highspeed_rail", durationMinutes: 270, distanceMeters: 1060000,
        occupiesDayIndex: 1, options: [],
        price: {
          label: "上海 → 北京", amount: { kind: "exact", cents: 120000 },
          sourceType: "estimate", provider: "estimate", fetchedAt: now,
          refType: "leg", refId: "0",
        },
        note: null,
      },
    ],
    days: [day(1, "北京", 12000), day(2, "北京", 0), day(3, "天津", 0)],
    stays: [
      {
        cityName: "北京", areaName: "王府井", areaReason: "交通便利",
        checkInDate: "2026-10-01", checkOutDate: "2026-10-03", nights: 2, rooms: 1,
        nightlyAmount: { kind: "exact", cents: 0 }, candidates: [],
        filters: { starRange: null, keywords: [] },
      },
      {
        cityName: "天津", areaName: "和平区", areaReason: "紧邻海河",
        checkInDate: "2026-10-03", checkOutDate: "2026-10-04", nights: 1, rooms: 1,
        nightlyAmount: { kind: "exact", cents: 0 }, candidates: [],
        filters: { starRange: null, keywords: [] },
      },
    ],
    budget: {
      currency: "CNY", totalBudgetCents: 600000,
      categories: {
        intercity: { items: [], subtotalCents: 0, subtotalMinCents: 0, subtotalMaxCents: 0 },
        accommodation: { items: [], subtotalCents: 0, subtotalMinCents: 0, subtotalMaxCents: 0 },
        localTransit: { items: [], subtotalCents: 0, subtotalMinCents: 0, subtotalMaxCents: 0 },
        dining: { items: [], subtotalCents: 0, subtotalMinCents: 0, subtotalMaxCents: 0 },
        tickets: { items: [], subtotalCents: 0, subtotalMinCents: 0, subtotalMaxCents: 0 },
        contingency: { items: [], subtotalCents: 0, subtotalMinCents: 0, subtotalMaxCents: 0 },
      },
      estimatedTotalCents: 0, estimatedMinCents: 0, estimatedMaxCents: 0,
      gapCents: 0, cuttableSuggestions: [],
    },
    warnings: [],
    provenance: [],
  };
}

test("roomsFor：每 2 人 1 间", () => {
  assert.equal(roomsFor(1), 1);
  assert.equal(roomsFor(2), 1);
  assert.equal(roomsFor(3), 2);
  assert.equal(roomsFor(4), 2);
});

test("规格书 §8.3 手算用例：均衡档合计 386640 分", () => {
  const b = computeBudget(fixture(), "balanced");

  assert.equal(b.categories.intercity.subtotalCents, 120000, "跨城交通");
  assert.equal(b.categories.accommodation.subtotalCents, 106000, "住宿中位");
  assert.equal(b.categories.localTransit.subtotalCents, 27000, "当地交通");
  assert.equal(b.categories.dining.subtotalCents, 81000, "餐饮");
  assert.equal(b.categories.tickets.subtotalCents, 24000, "门票");
  assert.equal(b.categories.contingency.subtotalCents, 28640, "机动金 8%");
  assert.equal(b.estimatedTotalCents, 386640);
  assert.equal(b.gapCents, 600000 - 386640);
});

test("V-BUDGET-01：分类求和必须精确等于总额", () => {
  for (const mode of ["budget", "balanced", "comfortable"] as const) {
    const b = computeBudget(fixture(), mode);
    const sum = Object.values(b.categories).reduce((s, c) => s + c.subtotalCents, 0);
    assert.equal(sum, b.estimatedTotalCents, `${mode} 档求和不一致`);
  }
});

test("切档不改动城市、日期与活动，只改三项花费", () => {
  const before = fixture();
  const after = rebudget(before, "comfortable");

  assert.deepEqual(
    after.citySegments.map((c) => [c.cityName, c.nights]),
    before.citySegments.map((c) => [c.cityName, c.nights]),
  );
  assert.deepEqual(
    after.days.map((d) => d.activities.map((a) => a.poiId)),
    before.days.map((d) => d.activities.map((a) => a.poiId)),
  );
  // 跨城与门票不变
  assert.equal(
    after.budget.categories.intercity.subtotalCents,
    computeBudget(before, "balanced").categories.intercity.subtotalCents,
  );
  assert.equal(after.budget.categories.tickets.subtotalCents, 24000);
  // 舒适档三项应更贵
  const base = computeBudget(before, "balanced");
  assert.ok(after.budget.categories.accommodation.subtotalCents > base.categories.accommodation.subtotalCents);
  assert.ok(after.budget.categories.dining.subtotalCents > base.categories.dining.subtotalCents);
  assert.equal(after.summary.budgetMode, "comfortable");
});

test("超预算时给出可削减项且不静默超支", () => {
  const plan = fixture();
  plan.summary.totalBudgetCents = 100000; // 明显不够
  const after = rebudget(plan, "comfortable");

  assert.ok(after.budget.gapCents < 0, "应识别为超预算");
  assert.ok(after.budget.cuttableSuggestions.length > 0, "应给出可削减项");
  assert.ok(after.warnings.some((w) => w.code === "W-BUDGET-OVER"));
});

test("同行类型系数：带老人的当地交通高于情侣", () => {
  const couple = fixture();
  const elderly = fixture();
  elderly.summary.travelers.groupType = "with_elderly";

  assert.ok(
    computeBudget(elderly, "balanced").categories.localTransit.subtotalCents >
      computeBudget(couple, "balanced").categories.localTransit.subtotalCents,
  );
});
