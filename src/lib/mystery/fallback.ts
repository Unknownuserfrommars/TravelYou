import { scoreFit } from "@/lib/experience/fit";
import type { Experience } from "@/lib/experience/types";
import { hasExperienced, type TravelerDNA } from "@/lib/profile/dna";
import { getPlaceProvider } from "@/lib/providers/place";
import type { CitySegment, TripPlan } from "@/lib/types/trip";

/**
 * 每盒预置 B 方案。
 *
 * ★ 为什么这是硬性要求，而不是加分项：
 *   普通行程给错了，用户改一下就行；**盲盒给错了，人已经在那儿了**。
 *   B 方案同时兜住三件事：他不喜欢、天气不合适、闭馆或售罄。
 *
 * ★ B 方案从**同城未被行程采用的 POI**里挑。
 *   它们和主选来自同一次已验证的检索，因此同样真实、同样通过硬约束 ——
 *   不会为了凑一个备选而临时编一个地方出来。
 */

/** 备选与主选的时长差超过这个比例就不算「可互换」。 */
const DURATION_TOLERANCE = 0.6;
/** 每个城市取多少候选来挑备选。 */
const POOL_LIMIT = 12;

export interface FallbackCandidate {
  poiId: string;
  name: string;
  category: string;
  address: string;
  location: { lng: number; lat: number };
  suggestedMinutes: number;
  ticketCents: number;
  fitScore: number;
}

function poiToExperience(p: {
  poiId: string; name: string; category: string;
  location: { lng: number; lat: number }; ticketCents: number; suggestedMinutes: number;
}): Experience {
  return {
    id: `fallback:${p.poiId}`,
    domain: "local_life",
    title: p.name,
    modality: p.category || "",
    window: { kind: "always" },
    facts: { 建议时长小时: Number((p.suggestedMinutes / 60).toFixed(1)) },
    anchors: [p.location],
    // POI 派生的候选没有稀缺度数据，同 schedule.ts 的说明：宁可不参与，不编造
    value: { rarity: 0, uniqueness: 0, seasonality: 0, timeScarcity: 0, score: 0 },
    trust: { source: "amap", confidence: 0.85, fetchedAt: new Date().toISOString(), sponsored: false },
  };
}

/**
 * 为一份行程里的每个城市，准备一批可用作 B 方案的候选。
 *
 * 返回 `cityName → 候选（按 Fit 降序）`。调用方再按时长匹配挑具体某一个。
 */
export async function buildFallbackPool(
  plan: TripPlan,
  dna: TravelerDNA,
  interests: string[],
): Promise<Map<string, FallbackCandidate[]>> {
  const provider = getPlaceProvider();
  const used = new Set(plan.days.flatMap((d) => d.activities.map((a) => a.poiId)));
  const pool = new Map<string, FallbackCandidate[]>();

  for (const segment of plan.citySegments) {
    let places;
    try {
      places = await provider.searchPois(toCityLocation(segment), interests, POOL_LIMIT);
    } catch {
      continue; // 单个城市取不到候选不该让整趟盲盒失败
    }

    const routeAnchors = [{ name: segment.cityName, location: segment.location }];
    const candidates = places
      // 已经排进行程的不能当自己的备选
      .filter((p) => !used.has(p.poiId))
      // 他去过的更不行 —— 盲盒开出一个「我早去过」是最差的结果
      .filter((p) => !hasExperienced(dna, `fallback:${p.poiId}`, p.name))
      .map((p) => {
        const exp = poiToExperience(p);
        return {
          poiId: p.poiId,
          name: p.name,
          category: p.category,
          address: p.address,
          location: p.location,
          suggestedMinutes: p.suggestedMinutes,
          ticketCents: p.ticketCents,
          fitScore: scoreFit(exp, dna, { routeAnchors }).score,
        };
      })
      .sort((a, b) => b.fitScore - a.fitScore);

    pool.set(segment.cityName, candidates);
  }

  return pool;
}

/**
 * 从候选池里挑一个能顶替主选的。
 * 时长差太大就不算可互换 —— 换上去会把当天后面的安排全撞乱。
 */
export function pickFallback(
  candidates: FallbackCandidate[] | undefined,
  primaryMinutes: number,
  taken: Set<string>,
): FallbackCandidate | null {
  if (!candidates?.length) return null;
  for (const c of candidates) {
    if (taken.has(c.poiId)) continue;
    const ratio = Math.abs(c.suggestedMinutes - primaryMinutes) / Math.max(1, primaryMinutes);
    if (ratio > DURATION_TOLERANCE) continue;
    return c;
  }
  return null;
}

function toCityLocation(segment: CitySegment) {
  return {
    name: segment.cityName,
    adcode: segment.adcode,
    tier: segment.cityTier,
    location: segment.location,
  };
}
