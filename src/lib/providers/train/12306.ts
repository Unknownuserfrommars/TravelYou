import type { BudgetModeT, PricedOption } from "@/lib/types/trip";
import { clockMinutes, MINUTES_PER_DAY } from "@/lib/time";

/**
 * Native adapter for the same public 12306 contracts used by Joooook/12306-mcp.
 * Keeping the adapter in-process avoids launching an MCP child process from a
 * Next.js request while preserving the upstream station and ticket semantics.
 */

const API_BASE = "https://kyfw.12306.cn";
const WEB_URL = "https://www.12306.cn/index/";
const TICKET_INIT_URL = `${API_BASE}/otn/leftTicket/init`;
const REQUEST_TIMEOUT_MS = 10_000;

export interface Station {
  name: string;
  code: string;
  city: string;
}

export interface StationDirectory {
  byCode: Map<string, Station>;
  byName: Map<string, Station>;
  byCity: Map<string, Station>;
  byCityStations: Map<string, Station[]>;
}

export interface TrainFare {
  seatName: string;
  priceCents: number;
  availability: string;
  bookable: boolean;
}

export interface DirectTrain {
  trainNumber: string;
  fromStation: string;
  toStation: string;
  departTime: string;
  arriveTime: string;
  durationMinutes: number;
  fares: TrainFare[];
  fetchedAt: string;
}

export interface DirectTrainQuery {
  date: string;
  fromCity: string;
  toCity: string;
  limit?: number;
}

export interface RailTransferItinerary {
  hubCity: string;
  first: DirectTrain;
  second: DirectTrain;
  connectionMinutes: number;
  transferType: "same-station" | "cross-station";
  totalMinutes: number;
  fetchedAt: string;
}

export interface RailTransferQuery extends DirectTrainQuery {
  /**
   * 这些城市只是待核验的候选枢纽；只有两段都被 12306 返回且有可售席位，
   * 才会出现在结果中。
   */
  hubs: string[];
  perLegLimit?: number;
  hubStationLimit?: number;
  minSameStationConnectionMinutes?: number;
  minCrossStationConnectionMinutes?: number;
  maxConnectionMinutes?: number;
}

type FetchLike = typeof fetch;

const SEAT_TYPES: Record<string, { name: string; availabilityIndex: number }> = {
  "9": { name: "商务座", availabilityIndex: 32 },
  P: { name: "特等座", availabilityIndex: 25 },
  M: { name: "一等座", availabilityIndex: 31 },
  D: { name: "优选一等座", availabilityIndex: 31 },
  O: { name: "二等座", availabilityIndex: 30 },
  S: { name: "二等包座", availabilityIndex: 30 },
  "6": { name: "高级软卧", availabilityIndex: 21 },
  A: { name: "高级动卧", availabilityIndex: 21 },
  "4": { name: "软卧", availabilityIndex: 23 },
  I: { name: "一等卧", availabilityIndex: 23 },
  F: { name: "动卧", availabilityIndex: 33 },
  "3": { name: "硬卧", availabilityIndex: 28 },
  J: { name: "二等卧", availabilityIndex: 28 },
  "2": { name: "软座", availabilityIndex: 24 },
  "1": { name: "硬座", availabilityIndex: 29 },
  W: { name: "无座", availabilityIndex: 26 },
};

let stationDirectoryPromise: Promise<StationDirectory> | null = null;
let queryContextPromise: Promise<{ path: string; cookie: string }> | null = null;
let queryContextExpiresAt = 0;

function normalizePlace(value: string): string {
  return value.trim().replace(/\s+/g, "").replace(/[市站]$/, "");
}

/** Parse the station_name.*.js format documented by the upstream MCP server. */
export function parseStationDirectory(script: string): StationDirectory {
  const raw = script.match(/var\s+station_names\s*=\s*'([^']*)'/)?.[1] ?? script;
  const stations: Station[] = [];
  for (const chunk of raw.split("@").slice(1)) {
    const fields = chunk.split("|");
    const name = fields[1]?.trim();
    const code = fields[2]?.trim();
    const city = fields[7]?.trim();
    if (name && code) stations.push({ name, code, city: city || name });
  }

  const byCode = new Map<string, Station>();
  const byName = new Map<string, Station>();
  const byCity = new Map<string, Station>();
  const byCityStations = new Map<string, Station[]>();
  for (const station of stations) {
    byCode.set(station.code, station);
    byName.set(normalizePlace(station.name), station);
    const cityKey = normalizePlace(station.city);
    const cityStations = byCityStations.get(cityKey) ?? [];
    cityStations.push(station);
    byCityStations.set(cityKey, cityStations);
    const current = byCity.get(cityKey);
    if (!current || normalizePlace(station.name) === cityKey) byCity.set(cityKey, station);
  }
  return { byCode, byName, byCity, byCityStations };
}

export function resolveStationCode(directory: StationDirectory, place: string): string | null {
  const raw = place.trim();
  if (/^[A-Z]{3}$/.test(raw) && directory.byCode.has(raw)) return raw;
  const key = normalizePlace(raw);
  return directory.byName.get(key)?.code ?? directory.byCity.get(key)?.code ?? null;
}

function isBookable(availability: string): boolean {
  if (/^\d+$/.test(availability)) return Number(availability) > 0;
  return availability === "有" || availability === "充足";
}

function durationToMinutes(value: string): number {
  const [hours, minutes] = value.split(":").map(Number);
  return Number.isFinite(hours) && Number.isFinite(minutes) ? hours * 60 + minutes : 0;
}

function parseFares(values: string[]): TrainFare[] {
  const encoded = values[39] ?? "";
  const bySeat = new Map<string, TrainFare>();
  for (let offset = 0; offset + 10 <= encoded.length; offset += 10) {
    const token = encoded.slice(offset, offset + 10);
    const seat = SEAT_TYPES[token[0]];
    const yuan = Number.parseInt(token.slice(1, 6), 10) / 10;
    if (!seat || !Number.isFinite(yuan) || yuan <= 0) continue;
    const availability = values[seat.availabilityIndex] || "未知";
    const fare: TrainFare = {
      seatName: seat.name,
      priceCents: Math.round(yuan * 100),
      availability,
      bookable: isBookable(availability),
    };
    const existing = bySeat.get(seat.name);
    if (!existing || fare.priceCents < existing.priceCents) bySeat.set(seat.name, fare);
  }
  return [...bySeat.values()].sort((a, b) => a.priceCents - b.priceCents);
}

/** Normalize the pipe-delimited rows returned by leftTicket/query*. */
export function parse12306TicketRows(
  rows: string[],
  stationMap: Record<string, string>,
  fetchedAt = new Date().toISOString(),
): DirectTrain[] {
  const result: DirectTrain[] = [];
  for (const row of rows) {
    const values = row.split("|");
    const trainNumber = values[3];
    const departTime = values[8];
    const arriveTime = values[9];
    const durationMinutes = durationToMinutes(values[10] ?? "");
    if (!trainNumber || !/^\d{2}:\d{2}$/.test(departTime) || !/^\d{2}:\d{2}$/.test(arriveTime)) continue;
    const fares = parseFares(values);
    result.push({
      trainNumber,
      fromStation: stationMap[values[6]] ?? values[6] ?? "",
      toStation: stationMap[values[7]] ?? values[7] ?? "",
      departTime,
      arriveTime,
      durationMinutes,
      fares,
      fetchedAt,
    });
  }
  return result;
}

async function request(fetchImpl: FetchLike, url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readText(fetchImpl: FetchLike, url: string, init?: RequestInit): Promise<{ response: Response; text: string }> {
  const response = await request(fetchImpl, url, init);
  if (!response.ok) throw new Error(`12306 HTTP ${response.status}`);
  return { response, text: await response.text() };
}

async function loadStationDirectory(fetchImpl: FetchLike): Promise<StationDirectory> {
  const { text: indexHtml } = await readText(fetchImpl, WEB_URL);
  const path = indexHtml.match(/(?:\.\.\/|\.\/|\/)?script\/core\/common\/station_name[^"'\s]+\.js/)?.[0];
  if (!path) throw new Error("12306 station script not found");
  const { text: script } = await readText(fetchImpl, new URL(path, WEB_URL).toString());
  const directory = parseStationDirectory(script);
  if (!directory.byCode.size) throw new Error("12306 station directory was empty");
  return directory;
}

function cookieHeader(headers: Headers): string {
  const extended = headers as Headers & { getSetCookie?: () => string[] };
  const values = extended.getSetCookie?.() ?? [headers.get("set-cookie") ?? ""];
  return values
    .flatMap((value) => value.split(/,(?=[^;,\s]+=)/))
    .map((value) => value.split(";", 1)[0].trim())
    .filter(Boolean)
    .join("; ");
}

async function loadQueryContext(fetchImpl: FetchLike): Promise<{ path: string; cookie: string }> {
  const { response, text } = await readText(fetchImpl, TICKET_INIT_URL, {
    headers: { "Accept-Language": "zh-CN,zh;q=0.9" },
  });
  const path = text.match(/CLeftTicketUrl\s*=\s*['"]([^'"]+)['"]/)?.[1];
  if (!path) throw new Error("12306 ticket query path not found");
  return { path, cookie: cookieHeader(response.headers) };
}

async function getStationDirectory(fetchImpl: FetchLike): Promise<StationDirectory> {
  if (fetchImpl !== globalThis.fetch) return loadStationDirectory(fetchImpl);
  if (!stationDirectoryPromise) {
    stationDirectoryPromise = loadStationDirectory(fetchImpl).catch((error) => {
      stationDirectoryPromise = null;
      throw error;
    });
  }
  return stationDirectoryPromise;
}

async function getQueryContext(fetchImpl: FetchLike): Promise<{ path: string; cookie: string }> {
  if (fetchImpl !== globalThis.fetch) return loadQueryContext(fetchImpl);
  if (!queryContextPromise || Date.now() >= queryContextExpiresAt) {
    queryContextExpiresAt = Date.now() + 5 * 60_000;
    queryContextPromise = loadQueryContext(fetchImpl).catch((error) => {
      queryContextPromise = null;
      queryContextExpiresAt = 0;
      throw error;
    });
  }
  return queryContextPromise;
}

function queryUrl(path: string, params: URLSearchParams): string {
  const normalized = path.replace(/^\/?otn\//, "").replace(/^\//, "");
  return `${API_BASE}/otn/${normalized}?${params.toString()}`;
}

export async function searchDirectTrains(
  query: DirectTrainQuery,
  fetchImpl: FetchLike = globalThis.fetch,
): Promise<DirectTrain[]> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(query.date)) throw new Error("Invalid train search date");
  const [directory, context] = await Promise.all([
    getStationDirectory(fetchImpl),
    getQueryContext(fetchImpl),
  ]);
  const from = resolveStationCode(directory, query.fromCity);
  const to = resolveStationCode(directory, query.toCity);
  if (!from || !to) throw new Error("12306 station not found");

  const params = new URLSearchParams({
    "leftTicketDTO.train_date": query.date,
    "leftTicketDTO.from_station": from,
    "leftTicketDTO.to_station": to,
    purpose_codes: "ADULT",
  });
  const response = await request(fetchImpl, queryUrl(context.path, params), {
    headers: {
      Accept: "application/json, text/plain, */*",
      Referer: TICKET_INIT_URL,
      ...(context.cookie ? { Cookie: context.cookie } : {}),
    },
  });
  if (!response.ok) throw new Error(`12306 HTTP ${response.status}`);

  // ★ 超出预售期（实测约 13 天）时 12306 不返回 JSON 而是一个 HTML 错误页，
  //   直接 .json() 会抛出难懂的 "Unexpected token '<'"。
  //   这不是故障：用户提前三周规划行程是常态，票根本还没放出来。
  //   当作「查不到车次」返回空数组，让上层退回铁路估算。
  const body = await response.text();
  if (!body.trimStart().startsWith("{")) {
    console.warn(
      `[m48] 12306 未返回 JSON（${query.date} 很可能超出预售期），本段改用估算`,
    );
    return [];
  }
  const payload = JSON.parse(body) as {
    status?: boolean;
    data?: { result?: string[]; map?: Record<string, string> } | string;
  };
  if (!payload.status) {
    queryContextPromise = null;
    queryContextExpiresAt = 0;
    throw new Error("12306 ticket query was rejected");
  }
  if (!payload.data || typeof payload.data === "string") return [];
  const tickets = parse12306TicketRows(payload.data.result ?? [], payload.data.map ?? {});
  return tickets
    .filter((ticket) => ticket.durationMinutes > 0 && ticket.fares.some((fare) => fare.bookable))
    .sort((a, b) => a.durationMinutes - b.durationMinutes || a.departTime.localeCompare(b.departTime))
    .slice(0, query.limit ?? 3);
}

/** 12306 站点目录中属于同一城市的客运站，主站与常见方位站优先。 */
export function resolveCityStations(
  directory: StationDirectory,
  place: string,
  limit = 4,
): Station[] {
  const key = normalizePlace(place);
  const directionOrder = ["", "南", "东", "西", "北"];
  const stations = directory.byCityStations.get(key) ?? [];
  return [...stations]
    .sort((a, b) => {
      const suffixA = normalizePlace(a.name).slice(key.length);
      const suffixB = normalizePlace(b.name).slice(key.length);
      const rankA = directionOrder.indexOf(suffixA);
      const rankB = directionOrder.indexOf(suffixB);
      return (rankA < 0 ? 99 : rankA) - (rankB < 0 ? 99 : rankB)
        || a.name.length - b.name.length
        || a.name.localeCompare(b.name, "zh-CN");
    })
    .slice(0, limit);
}

/**
 * 把两批已由 12306 核验的直达车次拼成同日站内或同城跨站中转。
 *
 * 跨站时至少预留 2 小时，并明确标为“自行换站”；这个时间阈值不是对具体市内
 * 接驳路线的实时核验，因此不会把它描述成已验证的地面交通。
 */
export function combineRailTransferTrains(
  firstLegs: DirectTrain[],
  secondLegs: DirectTrain[],
  hubCity: string,
  options: {
    limit?: number;
    minSameStationConnectionMinutes?: number;
    minCrossStationConnectionMinutes?: number;
    maxConnectionMinutes?: number;
  } = {},
): RailTransferItinerary[] {
  const limit = options.limit ?? 3;
  const minSameStation = options.minSameStationConnectionMinutes ?? 30;
  const minCrossStation = options.minCrossStationConnectionMinutes ?? 2 * 60;
  const maxConnection = options.maxConnectionMinutes ?? 6 * 60;
  const itineraries: RailTransferItinerary[] = [];

  for (const first of firstLegs) {
    const firstDepart = clockMinutes(first.departTime);
    const firstArrive = firstDepart + first.durationMinutes;
    // 本轮只组合当天换乘；跨日方案需要按第二天再次查询 12306，不能靠猜。
    if (firstArrive >= MINUTES_PER_DAY) continue;

    for (const second of secondLegs) {
      const transferType = normalizePlace(first.toStation) === normalizePlace(second.fromStation)
        ? "same-station" as const
        : "cross-station" as const;
      const secondDepart = clockMinutes(second.departTime);
      const connectionMinutes = secondDepart - firstArrive;
      const minimum = transferType === "same-station" ? minSameStation : minCrossStation;
      if (connectionMinutes < minimum || connectionMinutes > maxConnection) continue;

      const totalMinutes = secondDepart + second.durationMinutes - firstDepart;
      if (totalMinutes <= 0 || secondDepart + second.durationMinutes >= MINUTES_PER_DAY) continue;
      itineraries.push({
        hubCity,
        first,
        second,
        connectionMinutes,
        transferType,
        totalMinutes,
        fetchedAt: first.fetchedAt > second.fetchedAt ? first.fetchedAt : second.fetchedAt,
      });
    }
  }

  return itineraries
    .sort((a, b) => a.totalMinutes - b.totalMinutes
      || a.connectionMinutes - b.connectionMinutes
      || a.first.departTime.localeCompare(b.first.departTime))
    .slice(0, limit);
}

/**
 * 无直达时，逐个验证有限数量的候选枢纽。候选来自路线常识并不构成事实依据；
 * 最终结果的两个车次、时刻、车站、票价和余票全部来自本次 12306 查询。
 */
export async function searchTransferTrains(
  query: RailTransferQuery,
  fetchImpl: FetchLike = globalThis.fetch,
): Promise<RailTransferItinerary[]> {
  const perLegLimit = query.perLegLimit ?? 60;
  const results: RailTransferItinerary[] = [];
  const directory = await getStationDirectory(fetchImpl);

  for (const hubCity of [...new Set(query.hubs.map((hub) => hub.trim()).filter(Boolean))]) {
    if (normalizePlace(hubCity) === normalizePlace(query.fromCity)
      || normalizePlace(hubCity) === normalizePlace(query.toCity)) continue;
    try {
      const stations = resolveCityStations(directory, hubCity, query.hubStationLimit ?? 4);
      // 极少数目录条目缺少城市归属时，仍核验城市主站，不凭空补站名。
      const stationNames = stations.length ? stations.map((station) => station.name) : [hubCity];
      const pairs = await Promise.allSettled(stationNames.map(async (stationName) => {
        const [firstLegs, secondLegs] = await Promise.all([
          searchDirectTrains({
            date: query.date,
            fromCity: query.fromCity,
            toCity: stationName,
            limit: perLegLimit,
          }, fetchImpl),
          searchDirectTrains({
            date: query.date,
            fromCity: stationName,
            toCity: query.toCity,
            limit: perLegLimit,
          }, fetchImpl),
        ]);
        return { firstLegs, secondLegs };
      }));
      const firstLegs = pairs.flatMap((pair) => pair.status === "fulfilled" ? pair.value.firstLegs : []);
      const secondLegs = pairs.flatMap((pair) => pair.status === "fulfilled" ? pair.value.secondLegs : []);
      results.push(...combineRailTransferTrains(firstLegs, secondLegs, hubCity, {
        limit: query.limit ?? 3,
        minSameStationConnectionMinutes: query.minSameStationConnectionMinutes,
        minCrossStationConnectionMinutes: query.minCrossStationConnectionMinutes,
        maxConnectionMinutes: query.maxConnectionMinutes,
      }));
      if (results.length >= (query.limit ?? 3)) break;
    } catch (error) {
      // 单个枢纽查询失败不应吞掉其他已经核验成功的方案。
      console.warn(
        `[m48] 12306 铁路中转枢纽 ${hubCity} 核验失败:`,
        error instanceof Error ? error.message : "unknown error",
      );
    }
  }

  return results
    .sort((a, b) => a.totalMinutes - b.totalMinutes
      || a.connectionMinutes - b.connectionMinutes)
    .slice(0, query.limit ?? 3);
}

const COMFORTABLE_SEAT_ORDER = ["一等座", "商务座", "特等座", "软卧", "高级软卧", "动卧", "二等座", "硬卧", "硬座"];
const BALANCED_SEAT_ORDER = ["二等座", "硬卧", "一等座", "软卧", "硬座", "商务座", "无座"];

export function selectFare(train: DirectTrain, budgetMode: BudgetModeT): TrainFare | null {
  const bookable = train.fares.filter((fare) => fare.bookable);
  if (!bookable.length) return null;
  if (budgetMode === "budget") return [...bookable].sort((a, b) => a.priceCents - b.priceCents)[0];
  const order = budgetMode === "comfortable" ? COMFORTABLE_SEAT_ORDER : BALANCED_SEAT_ORDER;
  return [...bookable].sort((a, b) => {
    const ai = order.indexOf(a.seatName);
    const bi = order.indexOf(b.seatName);
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi) || a.priceCents - b.priceCents;
  })[0];
}

export function toPricedOption(
  train: DirectTrain,
  travelers: number,
  budgetMode: BudgetModeT,
): PricedOption | null {
  const fare = selectFare(train, budgetMode);
  if (!fare) return null;
  return {
    providerRef: train.trainNumber,
    departTime: train.departTime,
    arriveTime: train.arriveTime,
    amount: { kind: "exact", cents: fare.priceCents * travelers },
    sourceType: "live",
    provider: "12306-mcp",
    fetchedAt: train.fetchedAt,
    bookingUrl: WEB_URL,
    fromStation: train.fromStation,
    toStation: train.toStation,
    seatName: fare.seatName,
    availability: fare.availability,
  };
}
