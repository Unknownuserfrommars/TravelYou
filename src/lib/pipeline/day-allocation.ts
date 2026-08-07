import { AppError } from "@/lib/errors";
import type { CityTier } from "@/lib/types/trip";

/**
 * 规格书 §8.2 城市天数分配。
 *
 * ★ transitDays 必须把【出发段与返程段】一并计入。只算目的地之间的段
 *   会少算 1–2 天。
 *
 * ★ 与规格书 §8.2 的偏差（实测后修正）：交通日【不从日期池中扣除】。
 *   规格书写的是 remaining = totalDays - N - transitDays，但那样分配出的
 *   日期总数少于行程天数，而 §4.5 要求 days[] 覆盖 startDate..endDate 的
 *   每一天——校验规则 V-COVER-01 会直接判定"第 N 天缺失"并让任务失败。
 *   正确做法：所有日期都归属某座城市，transitDays 只用来降低当天的活动容量
 *   （交通日少排活动），不减少日期数量。
 */

export interface AllocationCity {
  cityName: string;
  tier: CityTier;
  poiCount: number;
  interestMatchRatio: number; // 0..1，命中用户兴趣的 POI 占比
}

export interface AllocationResult {
  dayCounts: number[]; // 与输入城市同序
  transitDays: number;
  remaining: number;
}

const TIER_SCORE: Record<CityTier, number> = {
  t1: 1.0, t1_5: 0.85, t2: 0.7, t3_plus: 0.55,
};

/** f(d)：单段城际时长折算成占用天数。 */
export function legTransitDays(durationMinutes: number): number {
  if (durationMinutes >= 240) return 1.0;
  if (durationMinutes >= 120) return 0.5;
  return 0;
}

/**
 * @param legDurations 全部城际段时长（分钟），★ 含出发段与返程段
 */
export function allocateDays(
  cities: AllocationCity[],
  totalDays: number,
  legDurations: number[],
): AllocationResult {
  const n = cities.length;
  const transitDays = Math.ceil(legDurations.reduce((sum, d) => sum + legTransitDays(d), 0));
  // 每城保底一天，其余按权重分配；日期总数必须等于 totalDays
  const remaining = totalDays - n;

  if (remaining < 0) {
    throw new AppError("E-INPUT-003", `${n} 座城市超过 ${totalDays} 天`);
  }

  const weights = cities.map(
    (c) =>
      0.45 * Math.min(c.poiCount / 12, 1) +
      0.35 * c.interestMatchRatio +
      0.2 * TIER_SCORE[c.tier],
  );
  const weightSum = weights.reduce((a, b) => a + b, 0) || 1;

  const extra = weights.map((w) => Math.floor((remaining * w) / weightSum));
  let leftover = remaining - extra.reduce((a, b) => a + b, 0);

  // 余数按权重降序逐个 +1
  const byWeight = weights.map((w, i) => ({ w, i })).sort((a, b) => b.w - a.w);
  let cursor = 0;
  while (leftover > 0) {
    extra[byWeight[cursor % n].i]++;
    leftover--;
    cursor++;
  }

  const dayCounts = extra.map((e) => e + 1);

  // 单城上限修正，最多迭代 3 轮
  const cap = Math.ceil(totalDays * 0.6);
  for (let round = 0; round < 3; round++) {
    let reclaimed = 0;
    for (let i = 0; i < n; i++) {
      if (dayCounts[i] > cap) {
        reclaimed += dayCounts[i] - cap;
        dayCounts[i] = cap;
      }
    }
    if (reclaimed === 0) break;
    for (const { i } of byWeight) {
      while (reclaimed > 0 && dayCounts[i] < cap) {
        dayCounts[i]++;
        reclaimed--;
      }
      if (reclaimed === 0) break;
    }
    if (reclaimed > 0) break; // 全部达上限，无法再分配
  }

  return { dayCounts, transitDays, remaining };
}
