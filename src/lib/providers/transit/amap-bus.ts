import { get, nowIso, run } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { withSlot } from "@/lib/providers/place/amap";
import type { GeoPoint } from "@/lib/types/trip";

/**
 * 公交数据（高德 Web 服务）。
 *
 * ★ 为什么走高德而不是逆向车来了的小程序接口：
 *   `chelaile-mcp` 拿到的实时车辆位置与拥挤度确实是高德给不了的，
 *   但它的做法是提取签名盐与 AES 密钥、伪造 cryptoSign、冒充小程序 UA
 *   去调未公开接口。那和我们现有三个源的性质完全不同 ——
 *   高德/飞常准是持证的官方 API，12306 是它自己发给浏览器的公开端点。
 *
 *   三条现实理由：① 盐与密钥随时可轮换，用户在旅途中会静默失效；
 *   ② 这类接口逆向在国内踩的是反不正当竞争法的老案由；
 *   ③ 它和我们「每条数据都标来源与可信度」的主张自相矛盾 ——
 *      卡片上没法诚实写出这条数据是怎么来的。
 *
 *   所以这里只用高德合法拿得到的部分。**末班车**是其中对行程最要命的一条，
 *   而它恰好拿得到；实时到站与拥挤度暂缺，如实标注，不糊弄。
 */

const BASE = "https://restapi.amap.com";
const TIMEOUT_MS = 5000;
/** 公交线路的首末班车几乎不变，缓存久一点。 */
const TTL_MS = 7 * 86_400_000;

export interface BusLine {
  name: string;
  /** "0500" → 05:00。拿不到就是 null，不猜 */
  firstTime: string | null;
  lastTime: string | null;
  /** 发车间隔（分钟）。只有 timedesc 里给了才有 */
  headwayMinutes: number | null;
  /** 全程票价（元）；分段计价时为空 */
  totalPriceYuan: number | null;
  stopCount: number;
}

/** 周六周日算周末，其余算工作日。法定调休不在高德数据里，无法区分。 */
function dayTypeOf(date: string): "weekday" | "weekend" {
  const d = new Date(`${date}T12:00:00+08:00`).getDay();
  return d === 0 || d === 6 ? "weekend" : "weekday";
}

interface TimeGroup { start_time?: string; end_time?: string; interval_time?: string }
interface RuleGroup {
  date?: { day_type?: string[] };
  time_group?: TimeGroup[];
}

/** "06:04:00" → "06:04"；格式不对返回 null。 */
function trimSeconds(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  const m = s.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  if (h > 29) return null; // 地铁会写 24:30 表示次日凌晨，>29 就是脏数据
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

/**
 * 地铁线路没有 `start_time` / `end_time`，运营时间藏在 URL 编码的 `timedesc` 里。
 *
 * ★ 这一段是地铁能不能被覆盖的关键 —— 我们在意的城市（杭州/上海/北京）
 *   市内交通以地铁为主，只做公交等于这个功能一半没用。
 */
export function parseTimedesc(
  raw: unknown, date: string,
): { first: string | null; last: string | null; headway: number | null } {
  const empty = { first: null, last: null, headway: null };
  const text = String(raw ?? "").trim();
  if (!text) return empty;

  let parsed: { rule_group?: RuleGroup[] };
  try {
    parsed = JSON.parse(decodeURIComponent(text)) as { rule_group?: RuleGroup[] };
  } catch {
    return empty; // 解不开就当没有，不猜
  }

  const groups = parsed.rule_group ?? [];
  if (!groups.length) return empty;

  const want = dayTypeOf(date);
  const group = groups.find((g) => g.date?.day_type?.includes(want)) ?? groups[0];
  const times = (group.time_group ?? []).filter((t) => t.start_time && t.end_time);
  if (!times.length) return empty;

  const starts = times.map((t) => trimSeconds(t.start_time)).filter((s): s is string => !!s);
  const ends = times.map((t) => trimSeconds(t.end_time)).filter((s): s is string => !!s);
  if (!starts.length || !ends.length) return empty;

  // 发车间隔取覆盖时段最长的那一档（通常是全天主力班次）
  const longest = times.reduce((best, t) => {
    const span = (trimSeconds(t.end_time) ?? "") > (trimSeconds(best.end_time) ?? "") ? t : best;
    return span;
  }, times[0]);
  const iv = String(longest.interval_time ?? "").match(/^(\d{1,2}):(\d{2})/);
  const headway = iv ? Number(iv[1]) * 60 + Number(iv[2]) : null;

  return {
    first: starts.sort()[0],
    last: ends.sort()[ends.length - 1],
    headway: headway && headway > 0 ? headway : null,
  };
}

export interface TransitPlan {
  durationMinutes: number;
  walkingMeters: number;
  costYuan: number | null;
  /** 用到的公交/地铁线路名 */
  lineNames: string[];
  transferCount: number;
  fetchedAt: string;
}

function cacheKey(kind: string, ...parts: string[]): string {
  return `amap-bus:${kind}:${parts.join(":")}`;
}

function readCache<T>(key: string): T | null {
  const row = get<{ payload: string; expires_at: string }>(
    "select payload, expires_at from place_cache where cache_key = ?", key,
  );
  if (!row || row.expires_at < nowIso()) return null;
  return JSON.parse(row.payload) as T;
}

function writeCache(key: string, payload: unknown): void {
  run(
    `insert into place_cache (cache_key, provider, kind, payload, fetched_at, expires_at)
     values (?,?,?,?,?,?)
     on conflict(cache_key) do update set payload=excluded.payload,
       fetched_at=excluded.fetched_at, expires_at=excluded.expires_at`,
    key, "amap", "bus", JSON.stringify(payload), nowIso(),
    new Date(Date.now() + TTL_MS).toISOString(),
  );
}

/**
 * ★ 必须走 `withSlot` —— 那是全局唯一的高德并发闸门。
 *   我最初在这里自己写了一个裸 fetch，实测立刻触发
 *   `CUQPS_HAS_EXCEEDED_THE_LIMIT`：两个模块各自限流是没用的，加起来照样超。
 */
async function amapGet(path: string, params: Record<string, string>) {
  const key = process.env.AMAP_WEB_SERVICE_KEY;
  if (!key) throw new AppError("E-PROVIDER-002", "AMAP_WEB_SERVICE_KEY missing");

  const url = new URL(`${BASE}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set("key", key);

  return withSlot(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new AppError("E-PROVIDER-001", `amap http ${res.status}`);
      const json = (await res.json()) as { status: string; info?: string } & Record<string, unknown>;
      if (json.status !== "1") {
        throw new AppError("E-PROVIDER-001", `amap: ${json.info ?? "unknown"}`);
      }
      return json;
    } finally {
      clearTimeout(timer);
    }
  });
}

/** "2150" → "21:50"；拿不到或格式不对就返回 null，不编。 */
export function parseBusClock(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  if (!/^\d{4}$/.test(s)) return null;
  const h = Number(s.slice(0, 2));
  const m = Number(s.slice(2));
  if (h > 23 || m > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** 查某座城市里名字匹配的公交线路（含首末班车）。 */
export async function searchBusLines(
  city: string, keyword: string, date = nowIso().slice(0, 10),
): Promise<BusLine[]> {
  const key = cacheKey("line", city, keyword, dayTypeOf(date));
  const cached = readCache<BusLine[]>(key);
  if (cached) return cached;

  let json;
  try {
    json = await amapGet("/v3/bus/linename", {
      keywords: keyword, city, extensions: "all", output: "json",
    });
  } catch {
    return []; // 查不到公交不该让整条链路失败
  }

  const lines = ((json.buslines ?? []) as Record<string, unknown>[]).map((l) => {
    // 公交给 start_time/end_time；地铁只给 timedesc，两条路都要走
    const schedule = parseTimedesc(l.timedesc, date);
    return {
      name: String(l.name ?? ""),
      firstTime: parseBusClock(l.start_time) ?? schedule.first,
      lastTime: parseBusClock(l.end_time) ?? schedule.last,
      headwayMinutes: schedule.headway,
      totalPriceYuan: Number(l.total_price) > 0 ? Number(l.total_price) : null,
      stopCount: Array.isArray(l.busstops) ? l.busstops.length : 0,
    };
  }).filter((l) => l.name);

  writeCache(key, lines);
  return lines;
}

/**
 * 两点之间的公交换乘方案（取最优的一条）。
 * ★ 与 `getCityRoute` 的区别：这里能拿到**具体线路名**，
 *   有了线路名才能反查末班车。
 */
export async function planTransit(
  from: GeoPoint, to: GeoPoint, city: string,
): Promise<TransitPlan | null> {
  const key = cacheKey("transit", city,
    `${from.lng.toFixed(4)},${from.lat.toFixed(4)}`,
    `${to.lng.toFixed(4)},${to.lat.toFixed(4)}`);
  const cached = readCache<TransitPlan>(key);
  if (cached) return cached;

  let json;
  try {
    json = await amapGet("/v3/direction/transit/integrated", {
      origin: `${from.lng},${from.lat}`,
      destination: `${to.lng},${to.lat}`,
      city, output: "json",
    });
  } catch {
    return null;
  }

  const route = json.route as { transits?: Record<string, unknown>[] } | undefined;
  const best = route?.transits?.[0];
  if (!best) return null;

  const segments = (best.segments ?? []) as Record<string, unknown>[];
  const lineNames: string[] = [];
  for (const seg of segments) {
    const bus = seg.bus as { buslines?: Record<string, unknown>[] } | undefined;
    const name = bus?.buslines?.[0]?.name;
    if (typeof name === "string" && name) lineNames.push(name);
  }

  const plan: TransitPlan = {
    durationMinutes: Math.round(Number(best.duration ?? 0) / 60),
    walkingMeters: Math.round(Number(best.walking_distance ?? 0)),
    costYuan: Number(best.cost) > 0 ? Number(best.cost) : null,
    lineNames,
    transferCount: Math.max(0, lineNames.length - 1),
    fetchedAt: nowIso(),
  };

  writeCache(key, plan);
  return plan;
}

export interface LastBusCheck {
  /** 这条路线上最早收班的那班车 */
  earliestLastTime: string | null;
  lineName: string | null;
  /** 按计划到达车站的时刻是否已经晚于末班车 */
  missed: boolean;
  /** 拿不到任何末班车数据 —— 明确区分「没问题」和「不知道」 */
  unknown: boolean;
}

/**
 * ★ 末班车检查 —— 「确定性负责安全」里最实在的一条。
 *
 *   活动 21:30 结束、末班车 21:50 收班，这种事普通行程里用户还能自己发现；
 *   **盲盒里他根本不知道下一个盒是什么，没法自己核**。所以这条在盲盒里更要命。
 *
 * ★ 拿不到数据时返回 `unknown: true`，绝不当成「没问题」。
 *   把「不知道」说成「安全」，正是这个功能最不能犯的错。
 */
export async function checkLastBus(
  lineNames: string[], arriveClock: string, city: string,
  date = nowIso().slice(0, 10),
): Promise<LastBusCheck> {
  if (!lineNames.length) {
    return { earliestLastTime: null, lineName: null, missed: false, unknown: true };
  }

  let earliest: { time: string; name: string } | null = null;
  for (const raw of lineNames) {
    // "1路(A总站--B站)" → "1路"
    const keyword = raw.split("(")[0].trim();
    const lines = await searchBusLines(city, keyword, date);
    const match = lines.find((l) => l.name.startsWith(keyword)) ?? lines[0];
    if (!match?.lastTime) continue;
    if (!earliest || match.lastTime < earliest.time) {
      earliest = { time: match.lastTime, name: match.name };
    }
  }

  if (!earliest) {
    return { earliestLastTime: null, lineName: null, missed: false, unknown: true };
  }

  return {
    earliestLastTime: earliest.time,
    lineName: earliest.name,
    missed: arriveClock > earliest.time,
    unknown: false,
  };
}
