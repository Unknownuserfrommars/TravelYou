import { CITY_OPTIONS, findCity, type CityOption } from "@/lib/cities";
import { haversine } from "@/lib/geo";
import { estimateIntercityPrice } from "@/lib/providers/pricing/estimate";
import { pickRailMode } from "@/lib/geo";
import type { TravelerDNA } from "@/lib/profile/dna";
import type { GeoPoint } from "@/lib/types/trip";

/**
 * 没有目的地时，从执念反推「该去哪」。
 *
 * ★ 这是把产品主张兑现的关键一步。此前 `discoverExperiences` 必须先给
 *   `routeAnchors`，也就是**先有目的地才能发现体验** —— 那跟
 *   「路线只是把心动的体验串起来」正好讲反了。
 *
 * ★ 分工要清楚：
 *     这一层只负责**便宜地缩小范围**（候选城市），全部用离线数据，
 *     真正的答案仍由已验证的体验源产出。
 *     启发式选的是**去哪里找**，不是**推荐什么** —— 后者一步都不能含糊。
 */

/**
 * 省级行政区中心点（近似）。
 *
 * ★ 只用来粗筛省份，不参与任何对用户可见的距离计算 ——
 *   城市的真实坐标仍走高德地理编码（有缓存）。
 *   用省心而不是省界，误差最大几百公里，对「先圈出哪几个省」这件事够用了。
 */
const PROVINCE_CENTROIDS: Record<string, GeoPoint> = {
  北京市: { lng: 116.41, lat: 39.90 }, 天津市: { lng: 117.20, lat: 39.13 },
  河北省: { lng: 114.50, lat: 38.05 }, 山西省: { lng: 112.55, lat: 37.87 },
  内蒙古自治区: { lng: 111.75, lat: 40.84 }, 辽宁省: { lng: 123.43, lat: 41.80 },
  吉林省: { lng: 125.32, lat: 43.90 }, 黑龙江省: { lng: 126.64, lat: 45.76 },
  上海市: { lng: 121.47, lat: 31.23 }, 江苏省: { lng: 118.78, lat: 32.06 },
  浙江省: { lng: 120.15, lat: 30.27 }, 安徽省: { lng: 117.28, lat: 31.86 },
  福建省: { lng: 119.30, lat: 26.08 }, 江西省: { lng: 115.89, lat: 28.68 },
  山东省: { lng: 117.02, lat: 36.67 }, 河南省: { lng: 113.65, lat: 34.76 },
  湖北省: { lng: 114.30, lat: 30.59 }, 湖南省: { lng: 112.98, lat: 28.19 },
  广东省: { lng: 113.26, lat: 23.13 }, 广西壮族自治区: { lng: 108.37, lat: 22.82 },
  海南省: { lng: 110.33, lat: 20.03 }, 重庆市: { lng: 106.55, lat: 29.56 },
  四川省: { lng: 104.07, lat: 30.57 }, 贵州省: { lng: 106.71, lat: 26.60 },
  云南省: { lng: 102.83, lat: 24.88 }, 西藏自治区: { lng: 91.11, lat: 29.65 },
  陕西省: { lng: 108.94, lat: 34.34 }, 甘肃省: { lng: 103.82, lat: 36.06 },
  青海省: { lng: 101.78, lat: 36.62 }, 宁夏回族自治区: { lng: 106.28, lat: 38.47 },
  新疆维吾尔自治区: { lng: 87.62, lat: 43.79 },
  香港特别行政区: { lng: 114.17, lat: 22.32 }, 澳门特别行政区: { lng: 113.55, lat: 22.20 },
  台湾省: { lng: 121.52, lat: 25.04 },
};

/**
 * 天数 → 单程直线距离上限（米）。
 * 4 天的行程单程跑 1500 公里，一半时间耗在路上，不值当。
 */
function reachRadiusMeters(days: number): number {
  if (days <= 2) return 300_000;
  if (days <= 3) return 500_000;
  if (days <= 4) return 750_000;
  if (days <= 6) return 1_100_000;
  return 1_800_000;
}

/** 往返交通最多吃掉多少预算，超过就别推荐了。 */
const TRANSPORT_BUDGET_RATIO = 0.4;

export interface DestinationCandidate {
  city: CityOption;
  location: GeoPoint;
  distanceMeters: number;
  roundTripCents: number;
  /** 只用于排「先看哪几个」，不对用户展示 */
  shortlistScore: number;
}

/**
 * 城市层级 → 「冷门感」。
 *
 * ★ 这是**先验**不是事实：县级市通常比直辖市更有在地生活感，
 *   但这只影响「先去哪几个城市找」，不影响最终推荐什么。
 *   高德没有任何热度字段（探针实测 poiweight/importance/favorite_num 全空），
 *   所以真正的冷门度目前拿不到，这里只能用行政层级做代理，并且如实标注。
 */
const LEVEL_OBSCURITY: Record<string, number> = {
  municipality: 0.1,
  province_direct: 0.3,
  prefecture: 0.5,
  county_city: 0.9,
  special: 0.2,
};

/** 这些领域天然更适合小地方去找。 */
const SMALL_PLACE_DOMAINS = new Set(["local_life", "food", "rail"]);

/**
 * 便宜地圈出「先去哪几个城市找体验」。
 *
 * 全部离线：省心粗筛 → 行政层级打分。真实坐标与真实体验都在后面一步。
 */
export function proposeDestinations(
  dna: TravelerDNA,
  originName: string,
  days: number,
  budgetCents: number,
  limit = 12,
): CityOption[] {
  const origin = findCity(originName);
  const originProvince = origin?.provinceName;
  const originPoint = originProvince ? PROVINCE_CENTROIDS[originProvince] : undefined;
  if (!originPoint) return [];

  const radius = reachRadiusMeters(days);

  // 先筛省：省心离原点太远的整省跳过
  const nearProvinces = new Set(
    Object.entries(PROVINCE_CENTROIDS)
      .filter(([, p]) => haversine(originPoint, p) <= radius)
      .map(([name]) => name),
  );

  const rarityPref = dna.obsession.rarityPreference ?? 0.5;
  const wantsSmall = Object.entries(dna.domains)
    .some(([d, w]) => SMALL_PLACE_DOMAINS.has(d) && w >= 0.5);

  const scored = CITY_OPTIONS
    .filter((c) => nearProvinces.has(c.provinceName))
    // 出发地本身不算目的地
    .filter((c) => c.name !== originName && c.code !== origin?.code)
    .map((c) => {
      const obscurity = LEVEL_OBSCURITY[c.level] ?? 0.5;
      // 越偏爱冷门，行政层级越低越加分；反之偏好大城市
      const levelScore = rarityPref * obscurity + (1 - rarityPref) * (1 - obscurity);
      const sameProvince = c.provinceName === originProvince ? 0.15 : 0;
      const smallBonus = wantsSmall && obscurity >= 0.8 ? 0.2 : 0;
      return { city: c, shortlistScore: levelScore + sameProvince + smallBonus };
    })
    .sort((a, b) => b.shortlistScore - a.shortlistScore);

  // 同省最多留几个，避免整份名单都是一个省的县
  const perProvince = new Map<string, number>();
  const picked: CityOption[] = [];
  for (const { city } of scored) {
    const n = perProvince.get(city.provinceName) ?? 0;
    if (n >= 4) continue;
    perProvince.set(city.provinceName, n + 1);
    picked.push(city);
    if (picked.length >= limit) break;
  }

  void budgetCents; // 预算在拿到真实坐标之后才判定，见 filterByReach
  return picked;
}

/**
 * 拿到真实坐标之后再按可达性与预算过滤。
 * ★ 到这一步用的是高德真实坐标，不再是省心。
 */
export function filterByReach(
  candidates: { city: CityOption; location: GeoPoint }[],
  originPoint: GeoPoint,
  days: number,
  budgetCents: number,
): DestinationCandidate[] {
  const radius = reachRadiusMeters(days);
  const transportCap = budgetCents > 0 ? budgetCents * TRANSPORT_BUDGET_RATIO : Infinity;

  return candidates
    .map(({ city, location }) => {
      const distanceMeters = haversine(originPoint, location);
      const price = estimateIntercityPrice(pickRailMode(distanceMeters), distanceMeters, 1);
      const oneWay = price.kind === "exact"
        ? price.cents
        : Math.round((price.minCents + price.maxCents) / 2);
      return {
        city, location, distanceMeters,
        roundTripCents: oneWay * 2,
        shortlistScore: 0,
      };
    })
    .filter((c) => c.distanceMeters <= radius && c.roundTripCents <= transportCap)
    .sort((a, b) => a.distanceMeters - b.distanceMeters);
}

/**
 * 某座城市周边还有哪些城市。
 *
 * ★ 用来解决测试题 1 暴露的问题：铁路源只挖用户干线上的车次，
 *   于是给铁道迷的全是「怎么从西安到杭州」，而他要的是
 *   「到了杭州附近有什么铁道可玩」——支线、老站、市郊线都在周边城市之间。
 *
 * 先按省粗筛（离线），再对少量候选做地理编码（有缓存）取真实距离。
 */
export async function nearbyCitiesOf(
  cityName: string,
  opts: { radiusMeters: number; limit: number },
): Promise<{ name: string; location: GeoPoint }[]> {
  const { getPlaceProvider } = await import("@/lib/providers/place");
  const provider = getPlaceProvider();

  const self = findCity(cityName);
  if (!self) return [];

  let selfLoc: GeoPoint;
  try {
    selfLoc = (await provider.geocodeCity(self.name)).location;
  } catch {
    return [];
  }

  // 同省 + 省心在半径内的邻省
  const provinces = new Set(
    Object.entries(PROVINCE_CENTROIDS)
      .filter(([, p]) => haversine(selfLoc, p) <= opts.radiusMeters + 300_000)
      .map(([name]) => name),
  );
  provinces.add(self.provinceName);

  // 地级市优先：县级市太多，且很多没有客运站
  const candidates = CITY_OPTIONS
    .filter((c) => provinces.has(c.provinceName) && c.code !== self.code)
    .filter((c) => c.level === "prefecture" || c.level === "county_city")
    .slice(0, 60);

  const located: { name: string; location: GeoPoint; distance: number }[] = [];
  for (const c of candidates) {
    if (located.length >= opts.limit * 4) break;
    try {
      const loc = await provider.geocodeCity(c.name);
      const distance = haversine(selfLoc, loc.location);
      if (distance <= opts.radiusMeters && distance > 20_000) {
        located.push({ name: c.name, location: loc.location, distance });
      }
    } catch {
      // 个别地名解析不了就跳过
    }
  }

  return located
    .sort((a, b) => a.distance - b.distance)
    .slice(0, opts.limit)
    .map(({ name, location }) => ({ name, location }));
}
