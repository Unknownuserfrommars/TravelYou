import { haversine } from "@/lib/geo";
import { planIntercityLeg } from "@/lib/pipeline/intercity";
import type { CityLocation } from "@/lib/providers/place";
import { getPlaceProvider } from "@/lib/providers/place";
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

export interface MysteryTrialRoute {
  destinationCity: string;
  outbound: MysteryTicketOption[];
  inbound: MysteryTicketOption[];
}

export interface MysteryTrialPool {
  originCity: string;
  returnCity: string;
  departDate: string;
  returnDate: string;
  budgetCents: number;
  routes: MysteryTrialRoute[];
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

async function queryLeg(
  legIndex: number,
  from: CityLocation,
  to: CityLocation,
  date: string,
  budgetCents: number,
  flightQuotaLeft: number,
  isReturnLeg: boolean,
): Promise<{ candidates: MysteryTicketOption[]; flightLookupsUsed: number }> {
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
  });
  const candidates = (decision?.ranked ?? []).slice(0, MAX_OPTIONS_PER_LEG).map(({ candidate }) => {
    const primary = candidate.options[0];
    const leg: IntercityLeg = {
      legIndex,
      fromCity: from.name,
      toCity: to.name,
      departDate: date,
      mode: candidate.mode,
      durationMinutes: candidate.doorToDoorMinutes,
      vehicleMinutes: candidate.vehicleMinutes,
      distanceMeters,
      occupiesDayIndex: null,
      options: candidate.options,
      price: {
        label: `${from.name} → ${to.name}`,
        amount: primary?.amount ?? { kind: "exact", cents: candidate.totalCostCents },
        sourceType: primary?.sourceType ?? "estimate",
        provider: candidate.provider,
        fetchedAt: candidate.fetchedAt,
        refType: "leg",
        refId: primary?.providerRef ?? `${from.name}-${to.name}-${date}`,
      },
      note: candidate.note,
    };
    const ticket = routeCandidateTicket(leg, candidate, distanceMeters, 1);
    return { ...ticket, id: `${from.name}-${to.name}-${ticket.id}` };
  });
  return { candidates, flightLookupsUsed: decision?.flightLookupsUsed ?? 0 };
}

/** 查询少量候选目的地的真实可售车次/航班，组成交通盲盒测试池。 */
export async function buildMysteryTrialPool(input: {
  originCity: string;
  returnCity: string;
  departDate: string;
  returnDate: string;
  budgetCents: number;
}): Promise<MysteryTrialPool> {
  const provider = getPlaceProvider();
  const [origin, returnPlace] = await Promise.all([
    provider.geocodeCity(input.originCity),
    provider.geocodeCity(input.returnCity),
  ]);
  const names = sampledDestinations(
    origin.name,
    returnPlace.name,
    `${input.originCity}:${input.returnCity}:${input.departDate}:${input.returnDate}`,
  );
  const destinations = await Promise.all(names.map((name) => provider.geocodeCity(name)));

  let flightQuotaLeft = MAX_FLIGHT_LOOKUPS;
  const routes: MysteryTrialRoute[] = [];
  for (const destination of destinations) {
    try {
      const outbound = await queryLeg(
        0, origin, destination, input.departDate, input.budgetCents, flightQuotaLeft, false,
      );
      flightQuotaLeft = Math.max(0, flightQuotaLeft - outbound.flightLookupsUsed);
      if (!outbound.candidates.length) continue;

      const inbound = destination.name === returnPlace.name
        ? { candidates: [] as MysteryTicketOption[], flightLookupsUsed: 0 }
        : await queryLeg(
          1, destination, returnPlace, input.returnDate, input.budgetCents, flightQuotaLeft, true,
        );
      flightQuotaLeft = Math.max(0, flightQuotaLeft - inbound.flightLookupsUsed);
      if (destination.name !== returnPlace.name && !inbound.candidates.length) continue;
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

  return { ...input, routes };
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
