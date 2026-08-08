import {
  searchDirectFlights, selectCabin, toFlightOption, type DirectFlight,
} from "@/lib/providers/flight/variflight";
import { hasAirport } from "@/lib/providers/flight/city-codes";
import { nearbyAirportCities } from "@/lib/providers/flight/airports";
import { estimateRailMinutes, haversine } from "@/lib/geo";
import { arrivalDayOffset, clockMinutes, formatClock } from "@/lib/time";
import {
  FLIGHT_ACCESS_MINUTES, FLIGHT_MIN_METERS,
  NEARBY_AIRPORT_LIMIT, NEARBY_AIRPORT_MAX_METERS,
} from "../constants";
import type { CandidateSegment, RouteCandidate, RouteStrategy, StrategyContext } from "../types";

/**
 * 航空策略：直飞 + 邻近机场进出。
 *
 * ★ 邻近机场是为了补上一个真实的盲区：苏州、九寨沟这类城市 hasAirport() 为 false，
 *   于是过去连比都不比 —— 但现实里人们就是从上海/无锡进出苏州的。
 *
 * 配额：VariFlight 每次查询算一次。邻近机场会放大调用量，因此
 *   1) 只在直飞不存在时才扩搜；
 *   2) 每端最多 NEARBY_AIRPORT_LIMIT 个替代；
 *   3) 严格遵守 ctx.flightQuotaLeft。
 */

/** 地面接驳：城际用铁路系数估算，并按人数估票价。 */
function groundSegment(
  fromName: string, toName: string, meters: number, travelers: number,
): CandidateSegment {
  const minutes = estimateRailMinutes(meters);
  // 城际接驳按 0.45 元/公里/人 粗估（与 EstimatePricingProvider 的高铁系数一致）
  const costCents = Math.round((meters / 1000) * 45 * travelers);
  return {
    kind: "ground",
    ref: null,
    fromName, toName,
    departTime: "00:00", arriveTime: "00:00", // 由组装时回填
    departDayOffset: 0, arriveDayOffset: 0,
    durationMinutes: minutes,
    costCents,
    seatName: null,
    note: `${fromName} ↔ ${toName} 地面接驳（估算）`,
  };
}

function flightSegment(flight: DirectFlight, travelers: number, budgetMode: StrategyContext["budgetMode"]): CandidateSegment | null {
  const cabin = selectCabin(flight, budgetMode);
  if (!cabin) return null;
  return {
    kind: "flight",
    ref: flight.flightNo,
    fromName: flight.fromAirportName,
    toName: flight.toAirportName,
    departTime: flight.departTime,
    arriveTime: flight.arriveTime,
    departDayOffset: 0,
    arriveDayOffset: arrivalDayOffset(flight.departTime, flight.durationMinutes),
    durationMinutes: flight.durationMinutes,
    costCents: cabin.priceCents * travelers,
    seatName: cabin.className,
    note: null,
  };
}

function directCandidate(flight: DirectFlight, ctx: StrategyContext): RouteCandidate | null {
  const seg = flightSegment(flight, ctx.travelers, ctx.budgetMode);
  const option = toFlightOption(flight, ctx.travelers, ctx.budgetMode);
  if (!seg || !option) return null;
  return {
    strategy: "direct-flight",
    kind: "flight",
    mode: "flight",
    segments: [seg],
    departTime: flight.departTime,
    arriveTime: flight.arriveTime,
    arriveDayOffset: seg.arriveDayOffset,
    vehicleMinutes: flight.durationMinutes,
    doorToDoorMinutes: flight.durationMinutes + FLIGHT_ACCESS_MINUTES,
    totalCostCents: seg.costCents,
    transferCount: 0,
    savesHotelNight: false,
    options: [option],
    provider: "variflight",
    fetchedAt: flight.fetchedAt,
    note: `${flight.flightNo} 直飞；票价与余座实时变化，出票前请再确认。已按机场两端 ${FLIGHT_ACCESS_MINUTES} 分钟预留时间。`,
  };
}

/** 邻近机场候选：地面接驳 → 飞行 → 地面接驳（任一端可能为空）。 */
function nearbyCandidate(
  flight: DirectFlight,
  ctx: StrategyContext,
  originGround: { name: string; meters: number } | null,
  destGround: { name: string; meters: number } | null,
): RouteCandidate | null {
  const air = flightSegment(flight, ctx.travelers, ctx.budgetMode);
  const option = toFlightOption(flight, ctx.travelers, ctx.budgetMode);
  if (!air || !option) return null;

  const segments: CandidateSegment[] = [];
  let groundMinutes = 0;
  let groundCents = 0;

  if (originGround) {
    const g = groundSegment(ctx.from.name, originGround.name, originGround.meters, ctx.travelers);
    // 出发地接驳排在飞行前：起飞时刻倒推
    const departAbs = clockMinutes(flight.departTime) - FLIGHT_ACCESS_MINUTES / 2 - g.durationMinutes;
    g.departTime = formatClock(departAbs);
    g.arriveTime = formatClock(departAbs + g.durationMinutes);
    g.departDayOffset = departAbs < 0 ? -1 : 0;
    segments.push(g);
    groundMinutes += g.durationMinutes;
    groundCents += g.costCents;
  }

  segments.push(air);

  if (destGround) {
    const g = groundSegment(destGround.name, ctx.to.name, destGround.meters, ctx.travelers);
    const startAbs = clockMinutes(flight.arriveTime) + FLIGHT_ACCESS_MINUTES / 2;
    g.departTime = formatClock(startAbs);
    g.arriveTime = formatClock(startAbs + g.durationMinutes);
    g.departDayOffset = air.arriveDayOffset;
    g.arriveDayOffset = air.arriveDayOffset + Math.floor((startAbs + g.durationMinutes) / 1440);
    segments.push(g);
    groundMinutes += g.durationMinutes;
    groundCents += g.costCents;
  }

  const last = segments[segments.length - 1];
  const vehicleMinutes = flight.durationMinutes + groundMinutes;
  const via = [originGround?.name, destGround?.name].filter(Boolean).join(" / ");

  return {
    strategy: "nearby-airport",
    kind: "mixed",
    mode: "flight",
    segments,
    departTime: segments[0].departTime,
    arriveTime: last.arriveTime,
    arriveDayOffset: last.arriveDayOffset,
    vehicleMinutes,
    // 地面接驳已单独计时，机场两端仍要算，但不重复计接驳
    doorToDoorMinutes: vehicleMinutes + FLIGHT_ACCESS_MINUTES,
    totalCostCents: air.costCents + groundCents,
    transferCount: segments.length - 1,
    savesHotelNight: false,
    options: [option],
    provider: "variflight",
    fetchedAt: flight.fetchedAt,
    note: `经 ${via} 机场进出：${flight.flightNo} + 地面接驳（接驳为估算）。票价与余座实时变化，出票前请再确认。`,
  };
}

export const flightStrategy: RouteStrategy = {
  name: "flight",
  description: "VariFlight 直飞；无直飞或城市无机场时改用邻近机场进出",
  // 邻近机场方案含地面接驳，所以也可能产出 mixed 段里的铁路
  produces: ["flight"],
  applies: (ctx) => ctx.distanceMeters >= FLIGHT_MIN_METERS && ctx.flightQuotaLeft > 0,

  async run(ctx) {
    const candidates: RouteCandidate[] = [];
    let used = 0;
    const originHasAirport = hasAirport(ctx.from.name);
    const destinationHasAirport = hasAirport(ctx.to.name);
    let directPairQueried = false;

    // ── 直飞 ──
    if (originHasAirport && destinationHasAirport) {
      used++;
      directPairQueried = true;
      const direct = await searchDirectFlights({
        date: ctx.date, fromCity: ctx.from.name, toCity: ctx.to.name, limit: 40,
      });
      for (const f of direct.slice(0, 6)) {
        const c = directCandidate(f, ctx);
        if (c) candidates.push(c);
      }
    }

    // ── 邻近机场：只在没拿到直飞时扩搜，避免无谓消耗配额 ──
    if (candidates.length === 0 && ctx.allowNearbyAirport !== false) {
      const originAlts = [
        ...(originHasAirport ? [null] : []),
        ...nearbyAirportCities(
          ctx.from.location, NEARBY_AIRPORT_MAX_METERS, NEARBY_AIRPORT_LIMIT, ctx.from.name,
        ),
      ];
      const destAlts = [
        ...(destinationHasAirport ? [null] : []),
        ...nearbyAirportCities(
          ctx.to.location, NEARBY_AIRPORT_MAX_METERS, NEARBY_AIRPORT_LIMIT, ctx.to.name,
        ),
      ];
      // 两端本来都有机场时留一次配额给真正的中转航班策略。
      const lookupCap = originHasAirport && destinationHasAirport
        ? Math.max(used, ctx.flightQuotaLeft - 1)
        : ctx.flightQuotaLeft;

      for (const o of originAlts) {
        for (const d of destAlts) {
          if (used >= lookupCap) break;
          const fromCity = o?.name ?? ctx.from.name;
          const toCity = d?.name ?? ctx.to.name;
          if (fromCity === toCity) continue;
          if (directPairQueried && !o && !d) continue;
          used++;
          const flights = await searchDirectFlights({
            date: ctx.date, fromCity, toCity, limit: 40,
          });
          for (const f of flights.slice(0, 3)) {
            const c = nearbyCandidate(
              f, ctx,
              o ? { name: o.name, meters: o.distanceMeters } : null,
              d ? { name: d.name, meters: haversine(d.location, ctx.to.location) } : null,
            );
            if (c) candidates.push(c);
          }
        }
      }
    }

    return { candidates, flightLookupsUsed: used };
  },
};
