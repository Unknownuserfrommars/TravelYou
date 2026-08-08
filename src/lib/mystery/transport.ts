import { getPlaceProvider } from "@/lib/providers/place";
import { planIntercityLeg } from "@/lib/pipeline/intercity";
import { scheduleLossMinutes } from "@/lib/pipeline/intercity/cost";
import type { RouteCandidate } from "@/lib/pipeline/intercity/types";
import type {
  BudgetAmount, IntercityLeg, IntercityMode, SourceType, TripPlan, TripRequest,
} from "@/lib/types/trip";

export const MAX_TRANSPORT_REFRESHES = 3;
const MAX_CANDIDATES_PER_LEG = 12;
const MAX_FLIGHT_LOOKUPS = 4;
const CIVIL_AVIATION_DEVELOPMENT_FUND_CENTS = 5_000;
const SHORT_HAUL_FUEL_SURCHARGE_CENTS = 8_000;
const LONG_HAUL_FUEL_SURCHARGE_CENTS = 15_000;
const LONG_HAUL_THRESHOLD_METERS = 800_000;
const FLIGHT_WEIGHT_CAP = 3;
const TARGET_FLIGHT_SHARE = 0.4;

export interface FlightFareBreakdown {
  /** 航班源返回的成人票面价（所有旅客合计），不含税费。 */
  baseFareCents: number;
  civilAviationFundCents: number;
  fuelSurchargeCents: number;
  totalCents: number;
  estimated: boolean;
  policyAsOf: string;
}

export interface MysteryTicketSegment {
  kind: "rail" | "flight" | "ground";
  ref: string | null;
  fromName: string;
  toName: string;
  departTime: string;
  arriveTime: string;
  durationMinutes: number;
  seatName: string | null;
  note: string | null;
  role?: "main" | "additional";
  distanceMeters?: number;
  costCents?: number;
  sourceType?: SourceType;
  provider?: string;
  fetchedAt?: string;
  accessMode?: "walking" | "transit" | "taxi";
  costEstimated?: boolean;
}

export interface MysteryTicketOption {
  id: string;
  mode: IntercityMode;
  providerRef: string | null;
  departTime: string | null;
  arriveTime: string | null;
  durationMinutes: number;
  vehicleMinutes: number | null;
  amount: BudgetAmount;
  sourceType: SourceType;
  provider: string;
  fetchedAt: string;
  bookingUrl: string | null;
  fromStation: string | null;
  toStation: string | null;
  seatName: string | null;
  availability: string | null;
  note: string | null;
  segments: MysteryTicketSegment[];
  flightFare: FlightFareBreakdown | null;
}

export interface MysteryTransportPoolLeg {
  legIndex: number;
  fromCity: string;
  toCity: string;
  departDate: string;
  candidates: MysteryTicketOption[];
}

export interface MysteryTransportPool {
  /** false 表示旧盲盒的兼容池，刷新时应尝试补查实时候选。 */
  enriched: boolean;
  legs: MysteryTransportPoolLeg[];
}

export interface MysteryTransportDrawLeg {
  legIndex: number;
  fromCity: string;
  toCity: string;
  departDate: string;
  ticket: MysteryTicketOption;
}

export interface MysteryTransportDraw {
  legs: MysteryTransportDrawLeg[];
}

function dayOffset(departTime: string | null, arriveTime: string | null, durationMinutes: number): number {
  if (!departTime || !arriveTime) return durationMinutes >= 24 * 60 ? 1 : 0;
  const [dh, dm] = departTime.split(":").map(Number);
  const [ah, am] = arriveTime.split(":").map(Number);
  if (![dh, dm, ah, am].every(Number.isFinite)) return 0;
  return ah * 60 + am <= dh * 60 + dm ? 1 : 0;
}

function ticketId(legIndex: number, value: unknown): string {
  const raw = JSON.stringify(value);
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${legIndex}-${(hash >>> 0).toString(36)}`;
}

export function domesticFlightFare(
  baseFareCents: number,
  distanceMeters: number | null,
  travelers: number | { count: number; children?: number } = 1,
): FlightFareBreakdown {
  const people = Math.max(1, Math.round(
    typeof travelers === "number" ? travelers : travelers.count,
  ));
  const children = typeof travelers === "number"
    ? 0
    : Math.max(0, Math.min(people, Math.round(travelers.children ?? 0)));
  const fullFareTravelers = people - children;
  // 12 周岁（含）以下儿童免民航发展基金；燃油附加按成人标准减半。
  const civilAviationFundCents = CIVIL_AVIATION_DEVELOPMENT_FUND_CENTS * fullFareTravelers;
  const fuelPerPerson = (distanceMeters ?? 0) > LONG_HAUL_THRESHOLD_METERS
    ? LONG_HAUL_FUEL_SURCHARGE_CENTS
    : SHORT_HAUL_FUEL_SURCHARGE_CENTS;
  const fuelSurchargeCents = fuelPerPerson * fullFareTravelers
    + Math.round(fuelPerPerson / 2) * children;
  return {
    baseFareCents,
    civilAviationFundCents,
    fuelSurchargeCents,
    totalCents: baseFareCents + civilAviationFundCents + fuelSurchargeCents,
    estimated: true,
    policyAsOf: "2026-06-05",
  };
}

export function routeCandidateTicket(
  leg: IntercityLeg,
  candidate: RouteCandidate,
  distanceMeters: number | null,
  travelers: number | { count: number; children?: number },
): MysteryTicketOption {
  const options = candidate.options;
  const primary = options[0];
  const refs = candidate.segments.map((segment) => segment.ref).filter((ref): ref is string => Boolean(ref));
  const seats = candidate.segments.map((segment) => segment.seatName)
    .filter((seat): seat is string => Boolean(seat));
  const availability = options.map((option) => option.availability).filter(Boolean).join("；") || null;
  const bookingUrl = options.find((option) => option.bookingUrl)?.bookingUrl ?? null;
  const transportSegments = candidate.segments.filter((segment) => segment.kind !== "ground");
  const sourceType: SourceType = options.some((option) => option.sourceType === "live")
    ? "live"
    : primary?.sourceType ?? "estimate";
  const identity = {
    mode: candidate.mode,
    refs,
    departTime: candidate.departTime,
    arriveTime: candidate.arriveTime,
    seats,
  };
  const flightBase = candidate.mode === "flight" && primary?.amount.kind === "exact"
    ? primary.amount.cents
    : null;
  const flightFare = flightBase == null
    ? null
    : domesticFlightFare(flightBase, distanceMeters, travelers);
  const taxesCents = flightFare
    ? flightFare.civilAviationFundCents + flightFare.fuelSurchargeCents
    : 0;

  return {
    id: ticketId(leg.legIndex, identity),
    mode: candidate.mode,
    providerRef: refs.join(" + ") || (primary?.providerRef ?? null),
    departTime: candidate.departTime,
    arriveTime: candidate.arriveTime,
    durationMinutes: candidate.doorToDoorMinutes,
    vehicleMinutes: candidate.vehicleMinutes,
    amount: { kind: "exact", cents: candidate.totalCostCents + taxesCents },
    sourceType,
    provider: candidate.provider,
    fetchedAt: candidate.fetchedAt,
    bookingUrl,
    fromStation: transportSegments[0]?.fromName ?? primary?.fromStation ?? null,
    toStation: transportSegments.at(-1)?.toName ?? primary?.toStation ?? null,
    seatName: [...new Set(seats)].join(" + ") || (primary?.seatName ?? null),
    availability,
    note: candidate.note,
    segments: candidate.segments.map((segment) => ({
      kind: segment.kind,
      ref: segment.ref,
      fromName: segment.fromName,
      toName: segment.toName,
      departTime: segment.departTime,
      arriveTime: segment.arriveTime,
      durationMinutes: segment.durationMinutes,
      seatName: segment.seatName,
      note: segment.note,
      role: segment.role,
      distanceMeters: segment.distanceMeters,
      costCents: segment.costCents,
      sourceType: segment.sourceType,
      provider: segment.provider,
      fetchedAt: segment.fetchedAt,
      accessMode: segment.accessMode,
      costEstimated: segment.costEstimated,
    })),
    flightFare,
  };
}

function existingLegTicket(leg: IntercityLeg): MysteryTicketOption {
  const option = leg.options[0];
  const kind = leg.mode === "flight" ? "flight" as const
    : leg.mode === "train" || leg.mode === "highspeed_rail" ? "rail" as const
      : "ground" as const;
  const segments: MysteryTicketSegment[] = leg.segments?.map((segment) => ({
    kind: segment.kind,
    ref: segment.ref,
    fromName: segment.fromName,
    toName: segment.toName,
    departTime: segment.departTime,
    arriveTime: segment.arriveTime,
    durationMinutes: segment.durationMinutes,
    seatName: segment.seatName,
    note: segment.note,
  })) ?? (option?.departTime && option.arriveTime ? [{
    kind,
    ref: option.providerRef,
    fromName: option.fromStation ?? leg.fromCity,
    toName: option.toStation ?? leg.toCity,
    departTime: option.departTime,
    arriveTime: option.arriveTime,
    durationMinutes: leg.vehicleMinutes ?? leg.durationMinutes,
    seatName: option.seatName ?? null,
    note: null,
  }] : []);
  const identity = {
    mode: leg.mode,
    ref: option?.providerRef,
    departTime: option?.departTime,
    arriveTime: option?.arriveTime,
    seatName: option?.seatName,
  };

  return {
    id: ticketId(leg.legIndex, identity),
    mode: leg.mode,
    providerRef: option?.providerRef ?? null,
    departTime: option?.departTime ?? null,
    arriveTime: option?.arriveTime ?? null,
    durationMinutes: leg.durationMinutes,
    vehicleMinutes: leg.vehicleMinutes ?? null,
    amount: option?.amount ?? leg.price?.amount ?? { kind: "exact", cents: 0 },
    sourceType: option?.sourceType ?? leg.price?.sourceType ?? "estimate",
    provider: option?.provider ?? leg.price?.provider ?? "route-plan",
    fetchedAt: option?.fetchedAt ?? leg.price?.fetchedAt ?? new Date(0).toISOString(),
    bookingUrl: option?.bookingUrl ?? null,
    fromStation: option?.fromStation ?? null,
    toStation: option?.toStation ?? null,
    seatName: option?.seatName ?? null,
    availability: option?.availability ?? null,
    note: leg.note,
    segments,
    flightFare: null,
  };
}

function baselineCandidate(leg: IntercityLeg): RouteCandidate | null {
  const option = leg.options[0];
  if (!option?.departTime || !option.arriveTime) return null;
  const ticket = existingLegTicket(leg);
  const kind = leg.mode === "flight" ? "flight" as const : "rail" as const;
  const amount = ticket.amount.kind === "exact"
    ? ticket.amount.cents
    : Math.round((ticket.amount.minCents + ticket.amount.maxCents) / 2);
  return {
    strategy: "existing-plan",
    kind,
    mode: leg.mode,
    segments: ticket.segments.map((segment) => ({
      ...segment,
      departDayOffset: 0,
      arriveDayOffset: dayOffset(segment.departTime, segment.arriveTime, segment.durationMinutes),
      costCents: 0,
    })),
    departTime: option.departTime,
    arriveTime: option.arriveTime,
    arriveDayOffset: dayOffset(option.departTime, option.arriveTime, leg.vehicleMinutes ?? leg.durationMinutes),
    vehicleMinutes: leg.vehicleMinutes ?? leg.durationMinutes,
    doorToDoorMinutes: leg.durationMinutes,
    totalCostCents: amount,
    transferCount: Math.max(0, ticket.segments.length - 1),
    savesHotelNight: false,
    options: leg.options,
    provider: option.provider,
    fetchedAt: option.fetchedAt,
    note: leg.note ?? "原行程交通方案",
  };
}

/** 旧行程或查询失败时至少保留规划器原先已经验证过的方案。 */
export function fallbackTransportPool(plan: TripPlan): MysteryTransportPool {
  return {
    enriched: false,
    legs: plan.intercityLegs.map((leg) => ({
      legIndex: leg.legIndex,
      fromCity: leg.fromCity,
      toCity: leg.toCity,
      departDate: leg.departDate,
      candidates: [existingLegTicket(leg)],
    })),
  };
}

/**
 * 重新查询铁路/航空候选，并只保留不会比原方案损失更多游玩时间的班次。
 * 随机只发生在这个安全池里，不拿日程可执行性下注。
 */
export async function buildTransportPool(
  plan: TripPlan,
  request: TripRequest,
  avoidModes: IntercityMode[],
): Promise<MysteryTransportPool> {
  const provider = getPlaceProvider();
  const locations = new Map(plan.citySegments.map((city) => [city.cityName, city]));
  const geocoded = new Map<string, Awaited<ReturnType<typeof provider.geocodeCity>>>();
  const locationOf = async (name: string) => {
    const known = locations.get(name);
    if (known) {
      return {
        name: known.cityName, adcode: known.adcode, tier: known.cityTier, location: known.location,
      };
    }
    const cached = geocoded.get(name);
    if (cached) return cached;
    const result = await provider.geocodeCity(name);
    geocoded.set(name, result);
    return result;
  };

  let flightQuotaLeft = MAX_FLIGHT_LOOKUPS;
  const legs: MysteryTransportPoolLeg[] = [];
  for (let i = 0; i < plan.intercityLegs.length; i++) {
    const leg = plan.intercityLegs[i];
    const fallback = existingLegTicket(leg);
    const candidates = new Map<string, MysteryTicketOption>([[fallback.id, fallback]]);
    try {
      const from = await locationOf(leg.fromCity);
      const to = await locationOf(leg.toCity);
      const distanceMeters = leg.distanceMeters
        ?? (await provider.getIntercityRoute(from.location, to.location)).distanceMeters;
      const decision = await planIntercityLeg({
        from,
        to,
        date: leg.departDate,
        travelers: request.travelers.count,
        budgetMode: request.budgetMode,
        distanceMeters,
        isReturnLeg: i === plan.intercityLegs.length - 1,
        hotelNightCents: 0,
        flightQuotaLeft,
        avoidModes,
      });
      flightQuotaLeft -= decision?.flightLookupsUsed ?? 0;

      const baseline = baselineCandidate(leg);
      const baselineLoss = baseline
        ? scheduleLossMinutes(baseline, i === plan.intercityLegs.length - 1)
        : null;
      for (const ranked of decision?.ranked ?? []) {
        const candidate = ranked.candidate;
        if (baselineLoss != null
          && scheduleLossMinutes(candidate, i === plan.intercityLegs.length - 1) > baselineLoss) {
          continue;
        }
        const ticket = routeCandidateTicket(
          leg,
          candidate,
          distanceMeters,
          request.travelers,
        );
        candidates.set(ticket.id, ticket);
        if (candidates.size >= MAX_CANDIDATES_PER_LEG) break;
      }
    } catch (error) {
      console.warn(
        `[m48] mystery transport pool fallback for ${leg.fromCity} → ${leg.toCity}:`,
        error instanceof Error ? error.message : "unknown error",
      );
    }

    legs.push({
      legIndex: leg.legIndex,
      fromCity: leg.fromCity,
      toCity: leg.toCity,
      departDate: leg.departDate,
      candidates: [...candidates.values()],
    });
  }

  return { enriched: true, legs };
}

/** 每段独立随机；刷新时只要有别的候选，就不会原样抽回上一张。 */
export function drawTransport(
  pool: MysteryTransportPool,
  previous: MysteryTransportDraw | null = null,
  random: () => number = Math.random,
): MysteryTransportDraw {
  const previousByLeg = new Map(previous?.legs.map((leg) => [leg.legIndex, leg.ticket.id]) ?? []);
  return {
    legs: pool.legs.map((leg) => {
      const previousId = previousByLeg.get(leg.legIndex);
      const available = leg.candidates.length > 1
        ? leg.candidates.filter((candidate) => candidate.id !== previousId)
        : leg.candidates;
      const value = Math.max(0, Math.min(0.999999999, random()));
      const weights = mixedTransportWeights(available);
      const totalWeight = weights.reduce((sum, item) => sum + item.weight, 0);
      let cursor = value * totalWeight;
      const ticket = weights.find((item) => {
        cursor -= item.weight;
        return cursor < 0;
      })?.ticket ?? available.at(-1) ?? leg.candidates[0];
      return {
        legIndex: leg.legIndex,
        fromCity: leg.fromCity,
        toCity: leg.toCity,
        departDate: leg.departDate,
        ticket,
      };
    }).filter((leg): leg is MysteryTransportDrawLeg => Boolean(leg.ticket)),
  };
}

/**
 * 火车与飞机在同一个池里抽。航班通常比车次少，因此动态增权，但上限为 3 倍，
 * 且目标份额只到 40%，不会伪装成机械的五五开。
 */
export function mixedTransportWeights(candidates: MysteryTicketOption[]): Array<{
  ticket: MysteryTicketOption;
  weight: number;
}> {
  const flightCount = candidates.filter((candidate) => candidate.mode === "flight").length;
  const railCount = candidates.filter((candidate) =>
    candidate.mode === "train" || candidate.mode === "highspeed_rail").length;
  let flightWeight = 1;
  if (flightCount > 0 && railCount > 0) {
    const targetRatio = TARGET_FLIGHT_SHARE / (1 - TARGET_FLIGHT_SHARE);
    flightWeight = Math.max(
      1,
      Math.min(FLIGHT_WEIGHT_CAP, targetRatio * railCount / flightCount),
    );
  }
  return candidates.map((ticket) => ({
    ticket,
    weight: ticket.mode === "flight" ? flightWeight : 1,
  }));
}

export function parseTransportPool(raw: string): MysteryTransportPool | null {
  try {
    const value = JSON.parse(raw) as MysteryTransportPool;
    return value && typeof value.enriched === "boolean" && Array.isArray(value.legs) ? value : null;
  } catch {
    return null;
  }
}

export function parseTransportDraw(raw: string | null): MysteryTransportDraw | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as MysteryTransportDraw;
    return value && Array.isArray(value.legs) ? value : null;
  } catch {
    return null;
  }
}
