import { get, nowIso, run } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { estimateIntercityMinutes, haversine, pickIntercityMode } from "@/lib/geo";
import type { CityTier, GeoPoint } from "@/lib/types/trip";
import { findSeedCity } from "./seed-data";
import type {
  CityLocation, CityRouteContext, CityRouteMode, PlaceProvider, RouteInfo, StayArea,
  TransportHub, VerifiedPlace,
} from "./types";

/**
 * 高德 Web Service Provider（规格书 §11）。配置 AMAP_WEB_SERVICE_KEY 后启用。
 * 含缓存（§11.2）、并发限制与超时（§11.3）。
 */

const BASE = "https://restapi.amap.com/v3";
const TIMEOUT_MS = { geocode: 3000, poi: 5000, route: 5000 };
const TTL_MS = { geocode: 30 * 86_400_000, poi: 7 * 86_400_000, route: 86_400_000 };
const MAX_CONCURRENCY = 1; // 县域接驳会连续查 POI 与路线；串行最稳妥地遵守个人 Key QPS

let active = 0;
const queue: (() => void)[] = [];

/**
 * ★ 全局唯一的高德并发闸门。
 *   必须导出共用 —— 两个模块各自限流是没用的，加起来照样超 QPS。
 *   实测绕过它直接触发 CUQPS_HAS_EXCEEDED_THE_LIMIT。
 */
export async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENCY) {
    await new Promise<void>((resolve) => queue.push(resolve));
  }
  active++;
  try {
    return await fn();
  } finally {
    active--;
    queue.shift()?.();
  }
}

async function hashKey(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function readCache(table: "place_cache" | "route_cache", key: string) {
  const row = get<{ payload: string; fetched_at: string; expires_at: string }>(
    `select payload, fetched_at, expires_at from ${table} where cache_key = ?`,
    key,
  );
  if (!row || row.expires_at < nowIso()) return null;
  // fetchedAt 用缓存写入时间而非当前时间——展示给用户的"更新时间"必须真实（§11.2）
  return { payload: JSON.parse(row.payload), fetchedAt: row.fetched_at };
}

function writeCache(
  table: "place_cache" | "route_cache",
  key: string, provider: string, kindOrMode: string, payload: unknown, ttlMs: number,
) {
  const now = nowIso();
  const expires = new Date(Date.now() + ttlMs).toISOString();
  const col = table === "place_cache" ? "kind" : "mode";
  run(
    `insert into ${table} (cache_key, provider, ${col}, payload, fetched_at, expires_at)
     values (?,?,?,?,?,?)
     on conflict(cache_key) do update set payload=excluded.payload,
       fetched_at=excluded.fetched_at, expires_at=excluded.expires_at`,
    key, provider, kindOrMode, JSON.stringify(payload), now, expires,
  );
}

async function amapGet(path: string, params: Record<string, string>, timeoutMs: number) {
  const key = process.env.AMAP_WEB_SERVICE_KEY;
  if (!key) throw new AppError("E-PROVIDER-001", "AMAP_WEB_SERVICE_KEY missing");

  const url = new URL(`${BASE}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set("key", key);

  return withSlot(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const res = await fetch(url, { signal: ctrl.signal });
        if (!res.ok) throw new AppError("E-PROVIDER-001", `amap http ${res.status}`);
        const json = (await res.json()) as { status: string; info?: string } & Record<string, unknown>;
        if (json.status === "1") return json;
        if (json.info === "CUQPS_HAS_EXCEEDED_THE_LIMIT" && attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
          continue;
        }
        throw new AppError("E-PROVIDER-001", `amap: ${json.info ?? "unknown"}`);
      }
      throw new AppError("E-PROVIDER-001", "amap retry exhausted");
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError("E-PROVIDER-001", err instanceof Error ? err.name : "fetch failed");
    } finally {
      clearTimeout(timer);
    }
  });
}

function parseLocation(s: string): GeoPoint {
  const [lng, lat] = s.split(",").map(Number);
  return { lng, lat };
}

function normalizedHubName(value: string): string {
  return value.trim()
    .replace(/[（(].*?[）)]/gu, "")
    .replace(/国际/u, "")
    .replace(/火车站$/u, "站")
    .replace(/\s+/gu, "");
}

/** 城市分级：优先用离线表的已知分级，未收录的按行政级别粗判。 */
function tierOf(cityName: string, adcode: string): CityTier {
  const seed = findSeedCity(cityName);
  if (seed) return seed.city.tier;
  if (/^(110000|310000|440100|440300)$/.test(adcode)) return "t1";
  return adcode.endsWith("0000") ? "t1_5" : "t2";
}

/**
 * 兴趣 → 检索关键词 + POI 大类代码。
 *
 * 两者都要：
 *  - 只给 types 不给 keywords，高德没有相关性排序，返回的是全市范围内的任意 POI
 *    （实测出现「于家务村清真寺」「顺义某烧烤店」这类结果）。
 *  - 只给 keywords 则会混入景区内部子点，靠 isSubPoi 兜底。
 */
const INTEREST_QUERY: Record<string, { keyword: string; types: string }> = {
  历史: { keyword: "著名景点 古迹", types: "110200" },
  人文: { keyword: "博物馆", types: "140000" },
  自然: { keyword: "公园 风景区", types: "110100" },
  美食: { keyword: "特色小吃 老字号", types: "050000" },
  购物: { keyword: "商业步行街", types: "060000" },
  摄影: { keyword: "地标 观景", types: "110200" },
  亲子: { keyword: "动物园 科技馆 游乐园", types: "080000" },
  夜生活: { keyword: "夜景 酒吧街", types: "080000" },
};

/**
 * 判断是否为景区内部子点。三条独立信号，命中任一即剔除：
 *  1. parent 非空 —— 高德自己标注的父子关系，最可靠
 *  2. 名称含分隔符且前缀已被收录（颐和园-佛香阁）
 *  3. 地址里出现已收录 POI 的名字（「…颐和园内(东侧)」）
 */
function isSubPoi(
  name: string,
  address: string,
  parent: string | undefined,
  keptNames: string[],
): boolean {
  if (parent && String(parent).trim()) return true;

  const sepIndex = name.search(/[-—(（]/u);
  if (sepIndex > 0) {
    const prefix = name.slice(0, sepIndex).trim();
    if (keptNames.some((k) => k === prefix)) return true;
  }
  return keptNames.some((k) => k.length >= 2 && address.includes(k));
}

export class AmapPlaceProvider implements PlaceProvider {
  readonly id = "amap";
  readonly sourceType = "live" as const;

  async geocodeCity(name: string): Promise<CityLocation> {
    const key = await hashKey(`amap:geocode:${name.trim()}`);
    const cached = readCache("place_cache", key);
    if (cached) return cached.payload as CityLocation;

    const json = await amapGet("/geocode/geo", { address: name.trim() }, TIMEOUT_MS.geocode);
    const list = (json.geocodes ?? []) as { adcode: string; location: string; city?: string }[];
    if (!list.length) throw new AppError("E-PLACE-001", name);

    const first = list[0];
    const out: CityLocation = {
      name: name.trim(),
      adcode: first.adcode,
      tier: tierOf(name, first.adcode),
      location: parseLocation(first.location),
    };
    writeCache("place_cache", key, this.id, "geocode", out, TTL_MS.geocode);
    return out;
  }

  async searchPois(city: CityLocation, interests: string[], limit: number): Promise<VerifiedPlace[]> {
    const cats = (interests.length ? interests : ["历史", "人文", "自然", "美食"]).slice(0, 4);
    const perCategory: VerifiedPlace[][] = [];

    for (const interest of cats) {
      const query = INTEREST_QUERY[interest] ?? { keyword: interest, types: "110200" };
      const cacheKey = await hashKey(`amap:poi:v3:${city.adcode}:${query.keyword}`);
      const cached = readCache("place_cache", cacheKey);
      let places: VerifiedPlace[];

      if (cached) {
        places = (cached.payload as VerifiedPlace[]).map((p) => ({ ...p, tags: [interest] }));
      } else {
        const json = await amapGet(
          "/place/text",
          {
            keywords: query.keyword,
            types: query.types,
            city: city.adcode,
            citylimit: "true",
            offset: "25",
            page: "1",
            extensions: "all",
          },
          TIMEOUT_MS.poi,
        );
        const pois = (json.pois ?? []) as {
          id: string; name: string; type: string; location: string;
          address?: string | string[]; parent?: string | string[];
        }[];

        const keptNames: string[] = [];
        places = [];
        for (const poi of pois) {
          const address = Array.isArray(poi.address) ? poi.address.join("") : (poi.address ?? "");
          const parent = Array.isArray(poi.parent) ? poi.parent.join("") : poi.parent;
          if (isSubPoi(poi.name, address, parent, keptNames)) continue;
          keptNames.push(poi.name);
          places.push({
            poiId: poi.id,
            name: poi.name,
            category: poi.type,
            tags: [interest],
            location: parseLocation(poi.location),
            address,
            // 高德不返回票价与建议时长，交由模型按常识给出，服务端只保证 POI 真实
            ticketCents: 0,
            suggestedMinutes: 90,
          });
        }
        writeCache("place_cache", cacheKey, this.id, "poi_search", places, TTL_MS.poi);
      }
      perCategory.push(places);
    }

    // 各兴趣轮流取，避免第一个类目占满全部名额
    const out: VerifiedPlace[] = [];
    const seen = new Set<string>();
    const keptNames: string[] = [];
    for (let round = 0; out.length < limit; round++) {
      let advanced = false;
      for (const list of perCategory) {
        if (round >= list.length) continue;
        advanced = true;
        const poi = list[round];
        if (seen.has(poi.poiId)) continue;
        // 跨类目也要去子点：故宫可能同时出现在「历史」和「摄影」的结果里
        if (isSubPoi(poi.name, poi.address, undefined, keptNames)) continue;
        seen.add(poi.poiId);
        keptNames.push(poi.name);
        out.push(poi);
        if (out.length >= limit) break;
      }
      if (!advanced) break;
    }
    return out;
  }

  async findTransportHub(name: string, scope?: CityLocation): Promise<TransportHub | null> {
    const normalized = normalizedHubName(name);
    const cacheKey = await hashKey(`amap:transport-hub:v1:${scope?.adcode ?? "all"}:${normalized}`);
    const cached = readCache("place_cache", cacheKey);
    if (cached) return cached.payload as TransportHub | null;

    const json = await amapGet(
      "/place/text",
      {
        keywords: name.trim(),
        ...(scope ? { city: scope.adcode, citylimit: "true" } : {}),
        offset: "10",
        page: "1",
        extensions: "all",
      },
      TIMEOUT_MS.poi,
    );
    const pois = (json.pois ?? []) as Array<{
      id: string;
      name: string;
      type?: string;
      typecode?: string;
      location?: string;
      address?: string | string[];
      adcode?: string | string[];
    }>;
    const candidates = pois.flatMap((poi) => {
      const poiName = normalizedHubName(poi.name);
      const type = poi.type ?? "";
      const rail = /火车站|铁路车站/u.test(type) || /火车站$/u.test(poi.name);
      const airport = /机场/u.test(type) || /机场$/u.test(poi.name);
      if ((!rail && !airport) || !poi.location) return [];
      const exact = poiName === normalized;
      const contains = poiName.includes(normalized) || normalized.includes(poiName);
      if (!exact && !contains) return [];
      const rawAdcode = Array.isArray(poi.adcode) ? poi.adcode[0] : poi.adcode;
      if (!rawAdcode) return [];
      const address = Array.isArray(poi.address) ? poi.address.join("") : (poi.address ?? "");
      return [{
        hub: {
          poiId: poi.id,
          name: poi.name,
          kind: airport ? "airport" as const : "rail" as const,
          location: parseLocation(poi.location),
          address,
          adcode: rawAdcode,
          sourceType: "live" as const,
          provider: this.id,
          fetchedAt: nowIso(),
        },
        score: exact ? 2 : 1,
      }];
    }).sort((a, b) => b.score - a.score);
    const result = candidates[0]?.hub ?? null;
    writeCache("place_cache", cacheKey, this.id, "transport_hub", result, TTL_MS.poi);
    return result;
  }

  async searchTransportHubs(scope: CityLocation, limit: number): Promise<TransportHub[]> {
    const cacheKey = await hashKey(`amap:transport-hubs:v1:${scope.adcode}:${limit}`);
    const cached = readCache("place_cache", cacheKey);
    if (cached) return cached.payload as TransportHub[];

    const json = await amapGet(
      "/place/text",
      {
        keywords: "火车站|机场",
        // 高德交通设施大类中的机场相关与火车站；名称仍会在返回后再次核验。
        types: "150100|150200",
        city: scope.adcode,
        citylimit: "true",
        offset: String(Math.min(25, Math.max(1, limit))),
        page: "1",
        extensions: "all",
      },
      TIMEOUT_MS.poi,
    );
    const pois = (json.pois ?? []) as Array<{
      id: string;
      name: string;
      type?: string;
      location?: string;
      address?: string | string[];
      adcode?: string | string[];
    }>;
    const seen = new Set<string>();
    const hubs: TransportHub[] = [];
    for (const poi of pois) {
      const type = poi.type ?? "";
      const airport = /机场/u.test(type) || /机场$/u.test(poi.name);
      const rail = /火车站|铁路车站/u.test(type) || /火车站$/u.test(poi.name);
      if ((!airport && !rail) || !poi.location || seen.has(poi.name)) continue;
      const adcode = Array.isArray(poi.adcode) ? poi.adcode[0] : poi.adcode;
      if (!adcode) continue;
      const address = Array.isArray(poi.address) ? poi.address.join("") : (poi.address ?? "");
      seen.add(poi.name);
      hubs.push({
        poiId: poi.id,
        name: poi.name,
        kind: airport ? "airport" : "rail",
        location: parseLocation(poi.location),
        address,
        adcode,
        sourceType: "live",
        provider: this.id,
        fetchedAt: nowIso(),
      });
      if (hubs.length >= limit) break;
    }
    writeCache("place_cache", cacheKey, this.id, "transport_hubs", hubs, TTL_MS.poi);
    return hubs;
  }

  async getCityRoute(
    from: GeoPoint,
    to: GeoPoint,
    mode: CityRouteMode,
    context?: CityRouteContext,
  ): Promise<RouteInfo> {
    const path = mode === "walking" ? "/direction/walking"
      : mode === "transit" ? "/direction/transit/integrated"
      : "/direction/driving";
    const origin = `${from.lng.toFixed(6)},${from.lat.toFixed(6)}`;
    const dest = `${to.lng.toFixed(6)},${to.lat.toFixed(6)}`;
    const cacheKey = await hashKey(
      `amap:route:${mode}:${origin}:${dest}:${context?.originAdcode ?? ""}:${context?.destinationAdcode ?? ""}`,
    );

    const cached = readCache("route_cache", cacheKey);
    if (cached) {
      return { ...(cached.payload as Omit<RouteInfo, "fetchedAt">), fetchedAt: cached.fetchedAt };
    }

    const params: Record<string, string> = { origin, destination: dest };
    if (mode === "transit") {
      // 公交路径的 city 是必填项；县域接驳必须传真实行政区代码，不能再写死北京。
      params.city = context?.originAdcode ?? "010";
      if (context?.destinationAdcode) params.cityd = context.destinationAdcode;
    }

    const json = await amapGet(path, params, TIMEOUT_MS.route);
    const route = json.route as {
      paths?: { duration: string; distance: string }[];
      transits?: { duration: string; distance: string; cost?: string }[];
    };
    const first = route?.paths?.[0] ?? route?.transits?.[0];
    if (!first) throw new AppError("E-PLACE-003", "no route");

    const payload = {
      durationMinutes: Math.round(Number(first.duration) / 60),
      distanceMeters: Number(first.distance),
      sourceType: "live" as const,
      provider: this.id,
      ...("cost" in first && Number(first.cost) > 0
        ? { fareCents: Math.round(Number(first.cost) * 100) }
        : {}),
    };
    writeCache("route_cache", cacheKey, this.id, mode, payload, TTL_MS.route);
    return { ...payload, fetchedAt: nowIso() };
  }

  async getIntercityRoute(from: GeoPoint, to: GeoPoint): Promise<RouteInfo> {
    // 高德没有铁路/航班班次接口，城际时长按距离估算并明确标注
    const distanceMeters = haversine(from, to);
    return {
      distanceMeters,
      durationMinutes: estimateIntercityMinutes(pickIntercityMode(distanceMeters), distanceMeters),
      sourceType: "estimate",
      provider: this.id,
      fetchedAt: nowIso(),
    };
  }

  stayAreas(city: CityLocation): StayArea[] {
    return findSeedCity(city.name)?.city.stayAreas ?? [];
  }
}

/**
 * 带**可核验营业时段**的地点。
 *
 * ★ 只保留 `biz_ext.open_time` 有值的条目，这是有意的过滤：
 *   拿不到「什么时候」的东西就只是个地点，不是 Experience。
 *   探针实测覆盖率按类目差别很大（餐饮/市场≈100%，景点/博物馆≈40%），
 *   所以这个过滤会砍掉不少条目 —— 宁可少给，也不猜一个营业时间填上去。
 *
 * ⚠️ 高德的 POI **排序**可能含商业因素，所以 confidence 不给满分。
 *   我们的做法是不依赖它的排序，只取它的**可核验字段**（营业时间）
 *   再用自己的规则排 —— 广告能买排名，买不到「几点关门」。
 */
export interface TimedPlace {
  poiId: string;
  name: string;
  category: string;
  keytag: string;
  address: string;
  location: GeoPoint;
  cityName: string;
  /** 形如 "06:00-10:00"，可能含多段 */
  openTime: string;
  /** 形如 "周一至周日 06:00-10:00" */
  openTimeWeek: string | null;
  rating: number | null;
}

export async function searchTimedPlaces(
  cityName: string,
  keywords: string[],
  limitPerKeyword = 6,
): Promise<TimedPlace[]> {
  const out: TimedPlace[] = [];
  const seen = new Set<string>();

  for (const keyword of keywords) {
    const cacheKey = `amap:timed:${cityName}:${keyword}`;
    const cached = readCache("place_cache", cacheKey);
    let places: TimedPlace[];

    if (cached) {
      places = cached.payload as TimedPlace[];
    } else {
      let json: Record<string, unknown>;
      try {
        json = await amapGet("/place/text", {
          keywords: keyword, city: cityName, citylimit: "true",
          offset: String(limitPerKeyword * 3), page: "1", extensions: "all",
        }, TIMEOUT_MS.poi);
      } catch {
        continue; // 单个关键词失败不影响其他
      }

      const pois = (json.pois ?? []) as {
        id: string; name: string; type: string; keytag?: string | string[];
        location: string; address?: string | string[];
        biz_ext?: { open_time?: string | string[]; opentime2?: string | string[]; rating?: string | string[] };
      }[];

      places = [];
      for (const poi of pois) {
        const biz = poi.biz_ext ?? {};
        const openTime = flat(biz.open_time);
        // ★ 没有可核验的时段就不算体验
        if (!openTime) continue;
        const rating = Number(flat(biz.rating));
        places.push({
          poiId: poi.id,
          name: poi.name,
          category: poi.type,
          keytag: flat(poi.keytag) || keyword,
          address: flat(poi.address),
          location: parseLocation(poi.location),
          cityName,
          openTime,
          openTimeWeek: flat(biz.opentime2) || null,
          rating: Number.isFinite(rating) && rating > 0 ? rating : null,
        });
        if (places.length >= limitPerKeyword) break;
      }
      writeCache("place_cache", cacheKey, "amap", "timed_search", places, TTL_MS.poi);
    }

    for (const p of places) {
      if (seen.has(p.poiId)) continue;
      seen.add(p.poiId);
      out.push(p);
    }
  }

  return out;
}

function flat(v: string | string[] | undefined): string {
  if (Array.isArray(v)) return v.join("").trim();
  return (v ?? "").trim();
}
