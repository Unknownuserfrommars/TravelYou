import assert from "node:assert/strict";
import { test } from "node:test";
import { UNKNOWN_BUDGET_CENTS, isBudgetUnknown, zTripRequest } from "@/lib/types/trip";
import { searchCities } from "@/lib/cities";

function req(over: Record<string, unknown> = {}) {
  return {
    originCity: "上海", returnCity: "上海",
    startDate: "2026-10-01", endDate: "2026-10-04",
    cities: [{ name: "北京", order: 0 }],
    travelers: { count: 1, adults: 1, children: 0, elderly: 0, groupType: "solo" },
    totalBudget: { amountCents: 600000, currency: "CNY" },
    interests: ["历史"], pace: "balanced", budgetMode: "balanced",
    ...over,
  };
}

// ── 同行人构成 ──────────────────────────────────────────────────────────

test("独自出行必须是 1 人", () => {
  assert.ok(zTripRequest.safeParse(req()).success);
  const bad = zTripRequest.safeParse(req({
    travelers: { count: 2, adults: 2, children: 0, elderly: 0, groupType: "solo" },
  }));
  assert.equal(bad.success, false);
});

test("情侣必须是 2 人", () => {
  assert.ok(zTripRequest.safeParse(req({
    travelers: { count: 2, adults: 2, children: 0, elderly: 0, groupType: "couple" },
  })).success);
  assert.equal(zTripRequest.safeParse(req({
    travelers: { count: 3, adults: 3, children: 0, elderly: 0, groupType: "couple" },
  })).success, false, "3 人不能是情侣");
  assert.equal(zTripRequest.safeParse(req({
    travelers: { count: 1, adults: 1, children: 0, elderly: 0, groupType: "couple" },
  })).success, false, "1 人不能是情侣");
});

test("★ 细分人数之和必须等于总人数", () => {
  // 否则预算与排程会按错误的人数计算
  const bad = zTripRequest.safeParse(req({
    travelers: { count: 4, adults: 2, children: 1, elderly: 0, groupType: "family" },
  }));
  assert.equal(bad.success, false, "2+1 ≠ 4 应被拒绝");

  const good = zTripRequest.safeParse(req({
    travelers: { count: 3, adults: 2, children: 1, elderly: 0, groupType: "family" },
  }));
  assert.ok(good.success);
});

test("亲子必须有儿童，带老人必须有老人", () => {
  assert.equal(zTripRequest.safeParse(req({
    travelers: { count: 2, adults: 2, children: 0, elderly: 0, groupType: "family" },
  })).success, false, "亲子却没有儿童");

  assert.equal(zTripRequest.safeParse(req({
    travelers: { count: 2, adults: 2, children: 0, elderly: 0, groupType: "with_elderly" },
  })).success, false, "带老人却没有老人");

  assert.ok(zTripRequest.safeParse(req({
    travelers: { count: 3, adults: 2, children: 0, elderly: 1, groupType: "with_elderly" },
  })).success);
});

test("老数据没有细分字段时仍然可用", () => {
  const legacy = zTripRequest.safeParse(req({
    travelers: { count: 4, groupType: "friends" },
  }));
  assert.ok(legacy.success, "只有 count + groupType 的旧请求必须继续通过");
});

// ── 预算 ────────────────────────────────────────────────────────────────

test("预算可以是 -1（未设定）", () => {
  const parsed = zTripRequest.safeParse(req({
    totalBudget: { amountCents: UNKNOWN_BUDGET_CENTS, currency: "CNY" },
  }));
  assert.ok(parsed.success);
  assert.ok(isBudgetUnknown(parsed.data!.totalBudget.amountCents));
});

test("预算不能是 0 或其他负数", () => {
  assert.equal(zTripRequest.safeParse(req({
    totalBudget: { amountCents: 0, currency: "CNY" },
  })).success, false);
  assert.equal(zTripRequest.safeParse(req({
    totalBudget: { amountCents: -5, currency: "CNY" },
  })).success, false);
});

test("isBudgetUnknown 只对非正数为真", () => {
  assert.equal(isBudgetUnknown(-1), true);
  assert.equal(isBudgetUnknown(0), true);
  assert.equal(isBudgetUnknown(1), false);
  assert.equal(isBudgetUnknown(600000), false);
});

// ── 城市搜索 ────────────────────────────────────────────────────────────

test("城市可以用中文、拼音、缩写搜到", () => {
  assert.equal(searchCities("北京")[0].name, "北京");
  assert.equal(searchCities("beijing")[0].name, "北京");
  assert.equal(searchCities("bj")[0].name, "北京");
  assert.equal(searchCities("hangzhou")[0].name, "杭州");
});

test("空查询返回默认候选，不返回空列表", () => {
  assert.ok(searchCities("").length > 0);
});

test("查不到时返回空数组，由选择框拒绝未知自由文本", () => {
  assert.equal(searchCities("zzzzzz").length, 0);
});

test("目的地可携带官方城市与区县代码", () => {
  const parsed = zTripRequest.safeParse(req({
    cities: [{
      name: "北京", order: 0, cityCode: "110000",
      areaName: "东城区", areaCode: "110101",
    }],
  }));
  assert.ok(parsed.success);
  assert.equal(parsed.data?.cities[0].areaName, "东城区");
});

test("区县名称与代码不能只给一个", () => {
  assert.equal(zTripRequest.safeParse(req({
    cities: [{ name: "北京", order: 0, areaName: "东城区" }],
  })).success, false);
  assert.equal(zTripRequest.safeParse(req({
    cities: [{ name: "北京", order: 0, areaCode: "110101" }],
  })).success, false);
});

test("周边城市扩展开关对旧请求默认关闭，也可显式开启", () => {
  const legacy = zTripRequest.parse(req());
  assert.equal(legacy.allowNearbyCityExpansion, false);

  const enabled = zTripRequest.parse(req({ allowNearbyCityExpansion: true }));
  assert.equal(enabled.allowNearbyCityExpansion, true);
});
