import { getPlaceProvider } from "@/lib/providers/place";
import type { TravelerDNA } from "@/lib/profile/dna";
import { discoverExperiences } from "./sources";
import { filterByReach, proposeDestinations } from "./destinations";
import { rankForUser, type RankedExperience } from "./fit";
import type { Experience } from "./types";

/**
 * 「随便哪儿」模式：用户没有目的地时，从执念反推该去哪。
 *
 * ★ 目的地是**体验的副产品**，不是输入。这正是产品主张：
 *   「路线只是把这个人真正心动的 Experience 串起来」——
 *   既然如此，就不该要求他先说出目的地才肯开始。
 *
 * ★ 启发式只决定「去哪几个城市**找**」，真正出现在结果里的仍然全部来自
 *   已验证的体验源。缩小范围可以拍脑袋，推荐内容一步都不能。
 */

/** 地理编码几个候选城市。数量要克制 —— 每个都是一次高德调用（有缓存）。 */
const GEOCODE_LIMIT = 12;
/** 真正下钻几个城市。每个城市要跑一次体验发现。 */
const DRILL_LIMIT = 5;

export interface AnywhereResult {
  ranked: RankedExperience[];
  /** 实际下钻过的城市，便于向用户解释「我们看过哪些地方」 */
  exploredCities: string[];
  /** 被可达性或预算挡掉的候选数，用来说明为什么范围这么小 */
  rejectedByReach: number;
}

export async function discoverAnywhere(params: {
  dna: TravelerDNA;
  originCity: string;
  days: number;
  budgetCents: number;
  date: string;
  limit?: number;
}): Promise<AnywhereResult> {
  const { dna, originCity, days, budgetCents, date } = params;
  const provider = getPlaceProvider();

  const originLoc = await provider.geocodeCity(originCity);

  // ① 离线粗筛：省心 + 行政层级，零 API 调用
  const shortlist = proposeDestinations(dna, originCity, days, budgetCents, GEOCODE_LIMIT);
  if (!shortlist.length) {
    return { ranked: [], exploredCities: [], rejectedByReach: 0 };
  }

  // ② 拿真实坐标（高德有缓存）
  const located: { city: (typeof shortlist)[number]; location: { lng: number; lat: number } }[] = [];
  for (const city of shortlist) {
    try {
      const loc = await provider.geocodeCity(city.name);
      located.push({ city, location: loc.location });
    } catch {
      // 个别城市地理编码失败不该拖垮整次发现
    }
  }

  // ③ 真实距离 + 预算过滤
  const reachable = filterByReach(located, originLoc.location, days, budgetCents);
  const rejectedByReach = located.length - reachable.length;

  // ④ 只对前几个下钻 —— 每个城市一次体验发现
  const drill = reachable.slice(0, DRILL_LIMIT);
  const all: Experience[] = [];
  const exploredCities: string[] = [];

  const results = await Promise.allSettled(drill.map((d) => discoverExperiences({
    routeAnchors: [
      { name: originLoc.name, location: originLoc.location },
      { name: d.city.name, location: d.location },
    ],
    date,
    limit: 12,
  })));

  results.forEach((r, i) => {
    if (r.status !== "fulfilled") return;
    all.push(...r.value.experiences);
    exploredCities.push(drill[i].city.name);
  });

  // ⑤ 所有城市的体验放在一起排 —— 目的地由排序结果自己浮出来
  const ranked = rankForUser(all, dna, {
    routeAnchors: [{ name: originLoc.name, location: originLoc.location }],
    pool: all,
  });

  return {
    ranked: ranked.slice(0, params.limit ?? 10),
    exploredCities,
    rejectedByReach,
  };
}
