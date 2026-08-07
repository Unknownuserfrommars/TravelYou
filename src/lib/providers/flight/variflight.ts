import { get, nowIso, run } from "@/lib/db";
import type { BudgetModeT, PricedOption } from "@/lib/types/trip";
import { cityIataCode } from "./city-codes";

/**
 * VariFlight（飞常准）航班查询。
 *
 * 契约取自官方 MCP 服务端 @variflight-ai/variflight-mcp：
 *   POST https://mcp.variflight.com/api/v1/mcp/data
 *   header  X-VARIFLIGHT-KEY: <key>
 *   body    { endpoint, params }
 * 与 12306 适配器同理，直接在进程内走 HTTP，不为一次请求拉起 MCP 子进程。
 *
 * ★ 配额：每个 Key 只有 100 次免费调用。因此
 *   1) 结果进 route_cache 缓存一天（票价按天变）；
 *   2) 只在铁路明显吃亏的长距离段才查（见 run.ts 的 FLIGHT_MIN_METERS）；
 *   3) 每次生成设调用上限。
 *   千万不要在循环里无节制地调。
 */

const API_URL = "https://mcp.variflight.com/api/v1/mcp/data";
const TIMEOUT_MS = 10_000;
const CACHE_TTL_MS = 86_400_000; // 票价按天变，缓存一天

export interface FlightCabin {
  cabinClass: string;   // C=公务舱, Y=经济舱
  className: string;
  priceCents: number;   // 实际售价
  fullPriceCents: number;
  discount: number;
  seats: number;
}

export interface DirectFlight {
  flightNo: string;
  airline: string;
  fromAirportCode: string;
  toAirportCode: string;
  fromAirportName: string;
  toAirportName: string;
  departTime: string;   // HH:mm，Asia/Shanghai
  arriveTime: string;
  departDate: string;
  durationMinutes: number;
  distanceKm: number | null;
  cabins: FlightCabin[];
  codeshare: boolean;
  fetchedAt: string;
}

export interface FlightQuery {
  date: string;
  fromCity: string;
  toCity: string;
  limit?: number;
}

type FetchLike = typeof fetch;

interface RawCabin {
  cabinclass?: string; classname?: string; price?: number;
  stprice?: number; discount?: number; seatnum?: number;
}

interface RawFlight {
  flightno?: string; flightcompany?: string;
  flightdepcode?: string; flightarrcode?: string;
  depaptcname?: string; arraptcname?: string;
  flightdeptimeplandate?: number; flightarrtimeplandate?: number;
  depdate?: string; distance?: number;
  stopflag?: number; shareflag?: number;
  cabins?: RawCabin[];
}

/** Unix 秒 → Asia/Shanghai 的 HH:mm。接口返回的是计划时刻的时间戳。 */
function toShanghaiClock(epochSeconds: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(epochSeconds * 1000));
}

function cacheKeyFor(dep: string, arr: string, date: string): string {
  return `variflight:price:${dep}:${arr}:${date}`;
}

function readCache(key: string): { flights: DirectFlight[]; fetchedAt: string } | null {
  const row = get<{ payload: string; fetched_at: string; expires_at: string }>(
    "select payload, fetched_at, expires_at from route_cache where cache_key = ?",
    key,
  );
  if (!row || row.expires_at < nowIso()) return null;
  return { flights: JSON.parse(row.payload) as DirectFlight[], fetchedAt: row.fetched_at };
}

function writeCache(key: string, flights: DirectFlight[]): void {
  const now = nowIso();
  run(
    `insert into route_cache (cache_key, provider, mode, payload, fetched_at, expires_at)
     values (?,?,?,?,?,?)
     on conflict(cache_key) do update set payload=excluded.payload,
       fetched_at=excluded.fetched_at, expires_at=excluded.expires_at`,
    key, "variflight", "flight", JSON.stringify(flights), now,
    new Date(Date.now() + CACHE_TTL_MS).toISOString(),
  );
}

export function parseFlights(raw: RawFlight[], fetchedAt: string): DirectFlight[] {
  const out: DirectFlight[] = [];
  for (const f of raw) {
    // 只要直飞：经停会让「到站即可开始活动」的时间窗判断失真
    if (f.stopflag && f.stopflag !== 0) continue;
    const dep = f.flightdeptimeplandate;
    const arr = f.flightarrtimeplandate;
    if (!f.flightno || !dep || !arr || arr <= dep) continue;

    const cabins: FlightCabin[] = (f.cabins ?? [])
      .filter((c) => typeof c.price === "number" && c.price! > 0)
      .map((c) => ({
        cabinClass: c.cabinclass ?? "Y",
        className: c.classname ?? "经济舱",
        priceCents: Math.round(c.price! * 100),
        fullPriceCents: Math.round((c.stprice ?? c.price!) * 100),
        discount: c.discount ?? 1,
        seats: c.seatnum ?? 0,
      }))
      .sort((a, b) => a.priceCents - b.priceCents);
    if (!cabins.length) continue;

    out.push({
      flightNo: f.flightno,
      airline: f.flightcompany ?? f.flightno.slice(0, 2),
      fromAirportCode: f.flightdepcode ?? "",
      toAirportCode: f.flightarrcode ?? "",
      fromAirportName: f.depaptcname ?? "",
      toAirportName: f.arraptcname ?? "",
      departTime: toShanghaiClock(dep),
      arriveTime: toShanghaiClock(arr),
      departDate: f.depdate ?? "",
      durationMinutes: Math.round((arr - dep) / 60),
      distanceKm: typeof f.distance === "number" ? f.distance : null,
      cabins,
      codeshare: f.shareflag === 1,
      fetchedAt,
    });
  }
  return out;
}

/**
 * 查直飞航班与票价。命中缓存时不消耗配额。
 * 城市没有机场、未配置 Key、或接口失败时返回空数组 —— 由调用方降级为铁路。
 */
export async function searchDirectFlights(
  query: FlightQuery,
  fetchImpl: FetchLike = globalThis.fetch,
): Promise<DirectFlight[]> {
  const apiKey = process.env.VARIFLIGHT_API_KEY?.trim();
  if (!apiKey) return [];

  const dep = cityIataCode(query.fromCity);
  const arr = cityIataCode(query.toCity);
  if (!dep || !arr || dep === arr) return []; // 同城或无机场，不存在航段

  const key = cacheKeyFor(dep, arr, query.date);
  const cached = readCache(key);
  if (cached) {
    return cached.flights
      .map((f) => ({ ...f, fetchedAt: cached.fetchedAt }))
      .slice(0, query.limit ?? 3);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(API_URL, {
      method: "POST",
      headers: { "X-VARIFLIGHT-KEY": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: "getFlightPriceByCities",
        params: { dep_city: dep, arr_city: arr, dep_date: query.date, price_mode: "lowest" },
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`variflight HTTP ${response.status}`);

    const payload = await response.json() as { code?: number; message?: string; data?: RawFlight[] };
    if (payload.code !== 200 || !Array.isArray(payload.data)) {
      throw new Error(`variflight: ${payload.message ?? "unexpected payload"}`);
    }

    const flights = parseFlights(payload.data, nowIso())
      .sort((a, b) => a.durationMinutes - b.durationMinutes);
    writeCache(key, flights);
    return flights.slice(0, query.limit ?? 3);
  } finally {
    clearTimeout(timer);
  }
}

const COMFORT_CABIN_ORDER = ["公务舱", "头等舱", "超级经济舱", "经济舱"];

/** 按预算档选舱位：穷游/均衡取最便宜，舒适优先公务舱。 */
export function selectCabin(flight: DirectFlight, budgetMode: BudgetModeT): FlightCabin | null {
  if (!flight.cabins.length) return null;
  if (budgetMode !== "comfortable") return flight.cabins[0]; // 已按价格升序
  const ranked = [...flight.cabins].sort((a, b) => {
    const ai = COMFORT_CABIN_ORDER.indexOf(a.className);
    const bi = COMFORT_CABIN_ORDER.indexOf(b.className);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi) || a.priceCents - b.priceCents;
  });
  return ranked[0];
}

export function toFlightOption(
  flight: DirectFlight,
  travelers: number,
  budgetMode: BudgetModeT,
): PricedOption | null {
  const cabin = selectCabin(flight, budgetMode);
  if (!cabin) return null;
  return {
    providerRef: flight.flightNo,
    departTime: flight.departTime,
    arriveTime: flight.arriveTime,
    amount: { kind: "exact", cents: cabin.priceCents * travelers },
    sourceType: "live",
    provider: "variflight",
    fetchedAt: flight.fetchedAt,
    bookingUrl: "https://www.variflight.com/",
    fromStation: flight.fromAirportName,
    toStation: flight.toAirportName,
    seatName: cabin.className,
    availability: cabin.seats > 0 ? `${cabin.seats} 座` : "有",
  };
}
