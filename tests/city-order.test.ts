import assert from "node:assert/strict";
import { test } from "node:test";
import { isRouteFeasible, suggestCityOrder, type CityNode } from "@/lib/pipeline/city-order";
import { estimateIntercityMinutes, haversine, pickIntercityMode } from "@/lib/geo";
import type { PlaceProvider } from "@/lib/providers/place";
import type { GeoPoint } from "@/lib/types/trip";

/** 只实现 getIntercityRoute 的桩，其余方法不会被 suggestCityOrder 调用。 */
const stub = {
  id: "stub",
  sourceType: "estimate",
  async getIntercityRoute(from: GeoPoint, to: GeoPoint) {
    const distanceMeters = haversine(from, to);
    return {
      distanceMeters,
      durationMinutes: estimateIntercityMinutes(pickIntercityMode(distanceMeters), distanceMeters),
      sourceType: "estimate" as const,
      provider: "stub",
      fetchedAt: new Date().toISOString(),
    };
  },
} as unknown as PlaceProvider;

const CITY = {
  上海: { name: "上海", location: { lng: 121.4737, lat: 31.2304 } },
  北京: { name: "北京", location: { lng: 116.4075, lat: 39.9040 } },
  天津: { name: "天津", location: { lng: 117.1902, lat: 39.1256 } },
  济南: { name: "济南", location: { lng: 117.0009, lat: 36.6758 } },
  南京: { name: "南京", location: { lng: 118.7674, lat: 32.0415 } },
} satisfies Record<string, CityNode>;

test("★ 端点固定：出发城与返程城不会被移动", async () => {
  const result = await suggestCityOrder(
    CITY.上海,
    [CITY.北京, CITY.天津, CITY.济南],
    CITY.上海,
    stub,
  );
  // 建议顺序只包含目的地，不含端点，且是原集合的一个排列
  assert.equal(result.suggestedOrder.length, 3);
  assert.ok(!result.suggestedOrder.includes("上海"), "端点不得出现在目的地序列中");
  assert.deepEqual(
    new Set(result.suggestedOrder),
    new Set(["北京", "天津", "济南"]),
    "必须是输入目的地的一个排列",
  );
});

test("从上海出发绕京津济再回上海：建议顺序应把最远的北京放在中间", async () => {
  const result = await suggestCityOrder(
    CITY.上海,
    [CITY.北京, CITY.天津, CITY.济南], // 用户输入：先最远
    CITY.上海,
    stub,
  );
  assert.ok(result.suggestedMinutes <= result.originalMinutes, "建议顺序不应更差");
  // 由南向北再折返：济南应排在北京之前或之后的端侧，北京不应紧邻返程段
  assert.notEqual(result.suggestedOrder[2], "北京");
});

test("幂等：把建议顺序再喂回去，不应再有改进空间", async () => {
  const first = await suggestCityOrder(
    CITY.上海,
    [CITY.北京, CITY.天津, CITY.济南],
    CITY.上海,
    stub,
  );
  const byName = new Map(Object.values(CITY).map((c) => [c.name, c]));
  const second = await suggestCityOrder(
    CITY.上海,
    first.suggestedOrder.map((n) => byName.get(n)!),
    CITY.上海,
    stub,
  );

  assert.equal(second.changed, false, "已优化的顺序不应再被改动");
  assert.equal(second.originalMinutes, second.suggestedMinutes);
  assert.equal(second.suggestedMinutes, first.suggestedMinutes);
});

test("建议顺序永远不差于用户输入顺序", async () => {
  const permutations: CityNode[][] = [
    [CITY.北京, CITY.天津, CITY.济南],
    [CITY.济南, CITY.北京, CITY.天津],
    [CITY.天津, CITY.济南, CITY.北京],
  ];
  for (const perm of permutations) {
    const r = await suggestCityOrder(CITY.上海, perm, CITY.上海, stub);
    assert.ok(
      r.suggestedMinutes <= r.originalMinutes,
      `${perm.map((p) => p.name).join("→")}：建议 ${r.suggestedMinutes} > 原 ${r.originalMinutes}`,
    );
  }
});

test("单个目的地时无可优化空间", async () => {
  const result = await suggestCityOrder(CITY.上海, [CITY.南京], CITY.上海, stub);
  assert.deepEqual(result.suggestedOrder, ["南京"]);
  assert.equal(result.changed, false);
});

test("N > 6 时切换到估算矩阵", async () => {
  const many = Array.from({ length: 7 }, (_, i) => ({
    name: `C${i}`,
    location: { lng: 116 + i * 0.6, lat: 39 + i * 0.3 },
  }));
  const result = await suggestCityOrder(CITY.上海, many, CITY.上海, stub);
  assert.equal(result.estimated, true);
  assert.equal(result.suggestedOrder.length, 7);
});

test("可行性检查：城际总时长不得超过总天数 × 8 小时", () => {
  assert.equal(isRouteFeasible(7 * 8 * 60, 7), true);
  assert.equal(isRouteFeasible(7 * 8 * 60 + 1, 7), false);
});
