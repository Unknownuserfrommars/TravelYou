import { haversine } from "@/lib/geo";
import { planIntercityLeg } from "@/lib/pipeline/intercity";
import type { RouteCandidate } from "@/lib/pipeline/intercity/types";
import type {
  CityLocation, PlaceProvider, RouteInfo, TransportHub,
} from "@/lib/providers/place";
import { getPlaceProvider } from "@/lib/providers/place";
import { clockMinutes, formatClock } from "@/lib/time";
import type { IntercityLeg } from "@/lib/types/trip";
import {
  mixedTransportWeights,
  routeCandidateTicket,
  type MysteryTicketOption,
  type MysteryTransportDraw,
  type MysteryTransportDrawLeg,
} from "./transport";

const DESTINATION_CANDIDATES = [
  "北京", "杭州", "成都", "南京", "广州", "西安", "厦门", "武汉",
  "青岛", "长沙", "昆明", "大连", "重庆", "桂林", "深圳", "哈尔滨",
  "贵阳", "福州", "郑州", "三亚", "济南", "南宁", "天津", "苏州",
];
const DESTINATION_SAMPLE_SIZE = 3;
const MAX_FLIGHT_LOOKUPS = 4;
const MAX_OPTIONS_PER_LEG = 6;
const RAIL_TERMINAL_BUFFER_MINUTES = 20;
const FLIGHT_TERMINAL_BUFFER_MINUTES = 90;

export interface MysteryTrialPlace {
  cityName: string;
  cityCode: string;
  areaName?: string;
  areaCode?: string;
}

interface EndpointContext {
  place: MysteryTrialPlace;
  scoped: CityLocation;
  parent: CityLocation;
}

export interface MysteryTrialRoute {
  destinationCity: string;
  outbound: MysteryTicketOption[];
  inbound: MysteryTicketOption[];
}

export interface MysteryTrialPool {
  originCity: string;
  returnCity: string;
  originPlace?: MysteryTrialPlace;
  returnPlace?: MysteryTrialPlace;
  departDate: string;
  returnDate: string;
  budgetCents: number;
  routes: MysteryTrialRoute[];
}

export interface CountyAccessChoice {
  mode: "walking" | "transit" | "taxi";
  route: RouteInfo;
}

/** 步行半小时内优先步行；否则优先不显著慢于驾车的公共交通。 */
export function chooseCountyAccessRoute(
  walking: RouteInfo | null,
  transit: RouteInfo | null,
  driving: RouteInfo | null,
): CountyAccessChoice | null {
  if (walking && walking.durationMinutes <= 30) return { mode: "walking", route: walking };
  if (transit && (!driving || transit.durationMinutes <= driving.durationMinutes + 45)) {
    return { mode: "transit", route: transit };
  }
  if (driving) return { mode: "taxi", route: driving };
  if (transit) return { mode: "transit", route: transit };
  return walking ? { mode: "walking", route: walking } : null;
}

function hashText(value: string): number {
  let hash = 2166136261;
  for (const char of value) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function sampledDestinations(origin: string, returnCity: string, seed: string): string[] {
  const available = DESTINATION_CANDIDATES.filter((city) =>
    city !== origin && city !== returnCity);
  const start = hashText(seed) % available.length;
  const stride = 7;
  const out: string[] = [];
  for (let i = 0; out.length < DESTINATION_SAMPLE_SIZE && i < available.length; i++) {
    const candidate = available[(start + i * stride) % available.length];
    if (!out.includes(candidate)) out.push(candidate);
  }
  return out;
}

function accessCost(choice: CountyAccessChoice): { cents: number; estimated: boolean } {
  const km = choice.route.distanceMeters / 1000;
  if (choice.mode === "walking") return { cents: 0, estimated: false };
  if (choice.mode === "transit" && choice.route.fareCents != null) {
    return { cents: choice.route.fareCents, estimated: false };
  }
  if (choice.mode === "transit") {
    return { cents: Math.max(200, Math.ceil(km / 10) * 200), estimated: true };
  }
  return {
    // 未接入各地出租车价目表时，只把高德距离用于透明估算，不冒充实时报价。
    cents: Math.round(1_300 + Math.max(0, km - 3) * 250),
    estimated: true,
  };
}

function endpointTransportSegment(candidate: RouteCandidate, direction: "outbound" | "inbound") {
  const transport = candidate.segments.filter((segment) => segment.kind !== "ground");
  return direction === "outbound" ? transport[0] : transport.at(-1);
}

async function resolveHub(
  provider: PlaceProvider,
  name: string,
  scope: CityLocation,
  strictAdcode: string | null,
): Promise<TransportHub | null> {
  const scoped = await provider.findTransportHub(name, scope);
  const hub = scoped ?? (strictAdcode ? null : await provider.findTransportHub(name));
  if (!hub || (strictAdcode && hub.adcode !== strictAdcode)) return null;
  return hub;
}

async function attachCountyAccess(
  provider: PlaceProvider,
  candidate: RouteCandidate,
  endpoint: EndpointContext,
  direction: "outbound" | "inbound",
  requireCountyHub: boolean,
): Promise<RouteCandidate | null> {
  const transport = endpointTransportSegment(candidate, direction);
  if (!transport) return null;
  const hubName = direction === "outbound" ? transport.fromName : transport.toName;
  const lookupScope = requireCountyHub ? endpoint.scoped : endpoint.parent;
  const hub = await resolveHub(
    provider,
    hubName,
    lookupScope,
    requireCountyHub ? endpoint.place.areaCode ?? null : null,
  );
  if (!hub) return null;

  const from = direction === "outbound" ? endpoint.scoped.location : hub.location;
  const to = direction === "outbound" ? hub.location : endpoint.scoped.location;
  const routeContext = direction === "outbound"
    ? { originAdcode: endpoint.scoped.adcode, destinationAdcode: hub.adcode }
    : { originAdcode: hub.adcode, destinationAdcode: endpoint.scoped.adcode };
  const [walkingResult, transitResult, drivingResult] = await Promise.allSettled([
    provider.getCityRoute(from, to, "walking", routeContext),
    provider.getCityRoute(from, to, "transit", routeContext),
    provider.getCityRoute(from, to, "driving", routeContext),
  ]);
  const walking = walkingResult.status === "fulfilled" ? walkingResult.value : null;
  const transit = transitResult.status === "fulfilled" ? transitResult.value : null;
  const driving = drivingResult.status === "fulfilled" ? drivingResult.value : null;
  const choice = chooseCountyAccessRoute(walking, transit, driving);
  if (!choice || choice.route.durationMinutes <= 0 || choice.route.distanceMeters < 0) return null;

  const baseSegments = candidate.segments.map((segment) => ({ ...segment, role: "main" as const }));
  const removed = [] as typeof baseSegments;
  if (direction === "outbound") {
    while (baseSegments[0]?.kind === "ground") removed.push(baseSegments.shift()!);
  } else {
    while (baseSegments.at(-1)?.kind === "ground") removed.push(baseSegments.pop()!);
  }
  const edgeTransport = direction === "outbound"
    ? baseSegments.find((segment) => segment.kind !== "ground")
    : [...baseSegments].reverse().find((segment) => segment.kind !== "ground");
  if (!edgeTransport) return null;

  const terminalBuffer = edgeTransport.kind === "flight"
    ? FLIGHT_TERMINAL_BUFFER_MINUTES
    : RAIL_TERMINAL_BUFFER_MINUTES;
  const routeCost = accessCost(choice);
  const modeLabel = choice.mode === "walking" ? "步行"
    : choice.mode === "transit" ? "公共交通" : "驾车/网约车";
  const countyLabel = endpoint.place.areaName ?? endpoint.place.cityName;
  const km = (choice.route.distanceMeters / 1000).toFixed(1);
  const costLabel = routeCost.cents === 0 ? "免费"
    : `${routeCost.estimated ? "约" : ""}¥${Math.round(routeCost.cents / 100)}`;
  const note = `附加行程（不属于盲盒主要行程）：以${countyLabel}行政区中心为定位起点，`
    + `${modeLabel}前往${hub.name}，高德路线 ${km} 公里 / ${choice.route.durationMinutes} 分钟，${costLabel}`;

  let departAbs: number;
  let arriveAbs: number;
  if (direction === "outbound") {
    arriveAbs = edgeTransport.departDayOffset * 1440
      + clockMinutes(edgeTransport.departTime) - terminalBuffer;
    departAbs = arriveAbs - choice.route.durationMinutes;
  } else {
    departAbs = edgeTransport.arriveDayOffset * 1440
      + clockMinutes(edgeTransport.arriveTime) + terminalBuffer;
    arriveAbs = departAbs + choice.route.durationMinutes;
  }
  const accessSegment = {
    kind: "ground" as const,
    ref: null,
    fromName: direction === "outbound" ? countyLabel : hub.name,
    toName: direction === "outbound" ? hub.name : countyLabel,
    departTime: formatClock(departAbs),
    arriveTime: formatClock(arriveAbs),
    departDayOffset: Math.floor(departAbs / 1440),
    arriveDayOffset: Math.floor(arriveAbs / 1440),
    durationMinutes: choice.route.durationMinutes,
    costCents: routeCost.cents,
    seatName: null,
    note,
    role: "additional" as const,
    distanceMeters: choice.route.distanceMeters,
    sourceType: choice.route.sourceType,
    provider: choice.route.provider,
    fetchedAt: choice.route.fetchedAt,
    accessMode: choice.mode,
    costEstimated: routeCost.estimated,
  };
  const removedMinutes = removed.reduce((sum, segment) => sum + segment.durationMinutes, 0);
  const removedCents = removed.reduce((sum, segment) => sum + segment.costCents, 0);
  const segments = direction === "outbound"
    ? [accessSegment, ...baseSegments]
    : [...baseSegments, accessSegment];

  return {
    ...candidate,
    segments,
    departTime: segments[0].departTime,
    arriveTime: segments.at(-1)!.arriveTime,
    arriveDayOffset: segments.at(-1)!.arriveDayOffset,
    vehicleMinutes: candidate.vehicleMinutes - removedMinutes + choice.route.durationMinutes,
    doorToDoorMinutes: candidate.doorToDoorMinutes - removedMinutes + choice.route.durationMinutes,
    totalCostCents: candidate.totalCostCents - removedCents + routeCost.cents,
    note: `${candidate.note}；${note}`,
  };
}

async function queryCandidates(
  legIndex: number,
  from: CityLocation,
  to: CityLocation,
  date: string,
  budgetCents: number,
  flightQuotaLeft: number,
  isReturnLeg: boolean,
  allowNearbyAirport = true,
  allowRailTransfers = true,
): Promise<{ candidates: RouteCandidate[]; flightLookupsUsed: number; distanceMeters: number }> {
  const distanceMeters = Math.round(haversine(from.location, to.location));
  const budgetMode = budgetCents < 400_000
    ? "budget" as const
    : budgetCents >= 1_500_000 ? "comfortable" as const : "balanced" as const;
  const decision = await planIntercityLeg({
    from,
    to,
    date,
    travelers: 1,
    budgetMode,
    distanceMeters,
    isReturnLeg,
    hotelNightCents: 0,
    flightQuotaLeft,
    avoidModes: [],
    allowNearbyAirport,
    allowRailTransfers,
  });
  return {
    candidates: (decision?.ranked ?? []).map(({ candidate }) => candidate),
    flightLookupsUsed: decision?.flightLookupsUsed ?? 0,
    distanceMeters,
  };
}

function candidateTickets(
  legIndex: number,
  fromCity: string,
  toCity: string,
  date: string,
  distanceMeters: number,
  candidates: RouteCandidate[],
): MysteryTicketOption[] {
  return candidates.slice(0, MAX_OPTIONS_PER_LEG).map((candidate) => {
    const primary = candidate.options[0];
    const leg: IntercityLeg = {
      legIndex,
      fromCity,
      toCity,
      departDate: date,
      mode: candidate.mode,
      durationMinutes: candidate.doorToDoorMinutes,
      vehicleMinutes: candidate.vehicleMinutes,
      distanceMeters,
      occupiesDayIndex: null,
      options: candidate.options,
      price: {
        label: `${fromCity} → ${toCity}`,
        amount: primary?.amount ?? { kind: "exact", cents: candidate.totalCostCents },
        sourceType: primary?.sourceType ?? "estimate",
        provider: candidate.provider,
        fetchedAt: candidate.fetchedAt,
        refType: "leg",
        refId: primary?.providerRef ?? `${fromCity}-${toCity}-${date}`,
      },
      note: candidate.note,
    };
    const ticket = routeCandidateTicket(leg, candidate, distanceMeters, 1);
    return { ...ticket, id: `${fromCity}-${toCity}-${ticket.id}` };
  });
}

async function queryEndpointLeg(
  provider: PlaceProvider,
  legIndex: number,
  endpoint: EndpointContext,
  other: CityLocation,
  direction: "outbound" | "inbound",
  date: string,
  budgetCents: number,
  flightQuotaLeft: number,
): Promise<{ candidates: MysteryTicketOption[]; flightLookupsUsed: number }> {
  const from = direction === "outbound" ? endpoint.scoped : other;
  const to = direction === "outbound" ? other : endpoint.scoped;
  const displayFrom = direction === "outbound"
    ? endpoint.place.areaName ?? endpoint.place.cityName
    : other.name;
  const displayTo = direction === "outbound"
    ? other.name
    : endpoint.place.areaName ?? endpoint.place.cityName;
  const local = await queryCandidates(
    legIndex, from, to, date, budgetCents, flightQuotaLeft,
    direction === "inbound", false,
  );

  if (!endpoint.place.areaName || !endpoint.place.areaCode) {
    return {
      candidates: candidateTickets(
        legIndex, displayFrom, displayTo, date, local.distanceMeters, local.candidates,
      ),
      flightLookupsUsed: local.flightLookupsUsed,
    };
  }

  const verifiedLocal: RouteCandidate[] = [];
  for (const candidate of local.candidates) {
    const enriched = await attachCountyAccess(provider, candidate, endpoint, direction, true);
    if (enriched) verifiedLocal.push(enriched);
    if (verifiedLocal.length >= MAX_OPTIONS_PER_LEG) break;
  }
  if (verifiedLocal.length) {
    return {
      candidates: candidateTickets(
        legIndex, displayFrom, displayTo, date, local.distanceMeters, verifiedLocal,
      ),
      flightLookupsUsed: local.flightLookupsUsed,
    };
  }

  const remainingQuota = Math.max(0, flightQuotaLeft - local.flightLookupsUsed);
  const parentFrom = direction === "outbound" ? endpoint.parent : other;
  const parentTo = direction === "outbound" ? other : endpoint.parent;
  const parent = await queryCandidates(
    legIndex, parentFrom, parentTo, date, budgetCents, remainingQuota,
    direction === "inbound", true,
  );
  const withAccess: RouteCandidate[] = [];
  for (const candidate of parent.candidates) {
    const enriched = await attachCountyAccess(provider, candidate, endpoint, direction, false);
    if (enriched) withAccess.push(enriched);
    if (withAccess.length >= MAX_OPTIONS_PER_LEG) break;
  }
  let fallbackDistanceMeters = parent.distanceMeters;

  // 有些地级行政区名不是铁路站名（如“大兴安岭”）；改查高德返回的具体站点，
  // 再逐站交给 12306 验证，绝不自行拼“某某站”。
  if (!withAccess.length) {
    const hubs = await provider.searchTransportHubs(endpoint.parent, 8);
    for (const hub of hubs.filter((candidate) => candidate.kind === "rail")) {
      const hubLocation: CityLocation = {
        name: hub.name,
        adcode: hub.adcode,
        tier: endpoint.parent.tier,
        location: hub.location,
      };
      const hubFrom = direction === "outbound" ? hubLocation : other;
      const hubTo = direction === "outbound" ? other : hubLocation;
      const verified = await queryCandidates(
        legIndex, hubFrom, hubTo, date, budgetCents,
        Math.max(0, remainingQuota - parent.flightLookupsUsed),
        direction === "inbound", false, false,
      );
      fallbackDistanceMeters = verified.distanceMeters;
      for (const candidate of verified.candidates) {
        const enriched = await attachCountyAccess(provider, candidate, endpoint, direction, false);
        if (enriched) withAccess.push(enriched);
        if (withAccess.length >= MAX_OPTIONS_PER_LEG) break;
      }
      if (withAccess.length >= MAX_OPTIONS_PER_LEG) break;
    }
  }
  return {
    candidates: candidateTickets(
      legIndex, displayFrom, displayTo, date, fallbackDistanceMeters, withAccess,
    ),
    flightLookupsUsed: local.flightLookupsUsed + parent.flightLookupsUsed,
  };
}

/** 查询少量候选目的地的真实可售车次/航班，组成交通盲盒测试池。 */
export async function buildMysteryTrialPool(input: {
  originPlace: MysteryTrialPlace;
  returnPlace: MysteryTrialPlace;
  departDate: string;
  returnDate: string;
  budgetCents: number;
}): Promise<MysteryTrialPool> {
  const provider = getPlaceProvider();
  const originName = input.originPlace.areaName ?? input.originPlace.cityName;
  const returnName = input.returnPlace.areaName ?? input.returnPlace.cityName;
  // 同一县级往返会重复出现四次地名；按名称去重并顺序查询，避免一次点击击穿高德 QPS。
  const geocoded = new Map<string, CityLocation>();
  const locationOf = async (name: string) => {
    const cached = geocoded.get(name);
    if (cached) return cached;
    const location = await provider.geocodeCity(name);
    geocoded.set(name, location);
    return location;
  };
  const originScoped = await locationOf(originName);
  const originParent = await locationOf(input.originPlace.cityName);
  const returnScoped = await locationOf(returnName);
  const returnParent = await locationOf(input.returnPlace.cityName);
  const origin: EndpointContext = {
    place: input.originPlace, scoped: originScoped, parent: originParent,
  };
  const returning: EndpointContext = {
    place: input.returnPlace, scoped: returnScoped, parent: returnParent,
  };
  const names = sampledDestinations(
    originName,
    returnName,
    `${originName}:${returnName}:${input.departDate}:${input.returnDate}`,
  );
  const destinations = await Promise.all(names.map((name) => provider.geocodeCity(name)));

  let flightQuotaLeft = MAX_FLIGHT_LOOKUPS;
  const routes: MysteryTrialRoute[] = [];
  for (const destination of destinations) {
    try {
      const outbound = await queryEndpointLeg(
        provider, 0, origin, destination, "outbound",
        input.departDate, input.budgetCents, flightQuotaLeft,
      );
      flightQuotaLeft = Math.max(0, flightQuotaLeft - outbound.flightLookupsUsed);
      if (!outbound.candidates.length) continue;

      const inbound = destination.name === returnName
        ? { candidates: [] as MysteryTicketOption[], flightLookupsUsed: 0 }
        : await queryEndpointLeg(
          provider, 1, returning, destination, "inbound",
          input.returnDate, input.budgetCents, flightQuotaLeft,
        );
      flightQuotaLeft = Math.max(0, flightQuotaLeft - inbound.flightLookupsUsed);
      if (destination.name !== returnName && !inbound.candidates.length) continue;
      routes.push({
        destinationCity: destination.name,
        outbound: outbound.candidates,
        inbound: inbound.candidates,
      });
    } catch (error) {
      console.warn(
        `[m48] mystery trial skipped ${destination.name}:`,
        error instanceof Error ? error.message : "unknown error",
      );
    }
  }

  return {
    originCity: originName,
    returnCity: returnName,
    originPlace: input.originPlace,
    returnPlace: input.returnPlace,
    departDate: input.departDate,
    returnDate: input.returnDate,
    budgetCents: input.budgetCents,
    routes,
  };
}

function weightedPick(
  candidates: MysteryTicketOption[],
  random: () => number,
): MysteryTicketOption | null {
  if (!candidates.length) return null;
  const weighted = mixedTransportWeights(candidates);
  const total = weighted.reduce((sum, item) => sum + item.weight, 0);
  let cursor = Math.max(0, Math.min(0.999999999, random())) * total;
  for (const item of weighted) {
    cursor -= item.weight;
    if (cursor < 0) return item.ticket;
  }
  return weighted.at(-1)?.ticket ?? null;
}

/** 先从所有目的地的去程混合池抽票，再为同一目的地抽返程。 */
export function drawMysteryTrial(
  pool: MysteryTrialPool,
  previous: MysteryTransportDraw | null = null,
  random: () => number = Math.random,
): MysteryTransportDraw {
  const previousOutbound = previous?.legs.find((leg) => leg.legIndex === 0)?.ticket.id;
  const flattened = pool.routes.flatMap((route) => route.outbound.map((ticket) => ({ route, ticket })));
  const available = flattened.length > 1
    ? flattened.filter((entry) => entry.ticket.id !== previousOutbound)
    : flattened;
  const outbound = weightedPick(available.map((entry) => entry.ticket), random);
  const selected = available.find((entry) => entry.ticket.id === outbound?.id) ?? available[0];
  if (!selected) return { legs: [] };

  const legs: MysteryTransportDrawLeg[] = [{
    legIndex: 0,
    fromCity: pool.originCity,
    toCity: selected.route.destinationCity,
    departDate: pool.departDate,
    ticket: selected.ticket,
  }];
  const previousInbound = previous?.legs.find((leg) => leg.legIndex === 1)?.ticket.id;
  const inboundAvailable = selected.route.inbound.length > 1
    ? selected.route.inbound.filter((ticket) => ticket.id !== previousInbound)
    : selected.route.inbound;
  const inbound = weightedPick(inboundAvailable, random);
  if (inbound) {
    legs.push({
      legIndex: 1,
      fromCity: selected.route.destinationCity,
      toCity: pool.returnCity,
      departDate: pool.returnDate,
      ticket: inbound,
    });
  }
  return { legs };
}

export function parseMysteryTrialPool(raw: string): MysteryTrialPool | null {
  try {
    const value = JSON.parse(raw) as MysteryTrialPool;
    return value && Array.isArray(value.routes) ? value : null;
  } catch {
    return null;
  }
}

export function mysteryTrialHasAlternative(
  pool: MysteryTrialPool,
  draw: MysteryTransportDraw,
): boolean {
  const current = draw.legs.find((leg) => leg.legIndex === 0)?.ticket.id;
  return pool.routes.some((route) => route.outbound.some((ticket) => ticket.id !== current));
}
