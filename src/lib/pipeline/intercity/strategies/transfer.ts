import {
  searchTransferFlights, transferClockTimes, type TransferItinerary,
} from "@/lib/providers/flight/variflight";
import { hasAirport } from "@/lib/providers/flight/city-codes";
import { estimateIntercityPrice } from "@/lib/providers/pricing/estimate";
import {
  FLIGHT_ACCESS_MINUTES, FLIGHT_MIN_METERS, MIN_FLIGHT_CONNECTION_MINUTES,
} from "../constants";
import type { CandidateSegment, RouteCandidate, RouteStrategy, StrategyContext } from "../types";
import { midpoint } from "@/lib/pipeline/rebudget";

/**
 * 中转航班策略。
 *
 * ★ 该端点【不返回票价】，只有时刻。所以这里的价格是按距离估算的，
 *   sourceType 必须标 estimate —— 不能拿直飞票价冒充中转票价
 *   （规格书 §17 决策 14：不伪造实时数据）。
 *   代价是它在广义成本里天然吃亏一点，这是诚实的取舍：
 *   我们确实不知道这条中转要多少钱。
 */

function dayOffset(baseDate: string, timestamp: string): number {
  const base = Date.parse(`${baseDate}T00:00:00Z`);
  const date = timestamp.slice(0, 10);
  const current = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(base) && Number.isFinite(current)
    ? Math.round((current - base) / 86_400_000)
    : 0;
}

function toCandidate(itin: TransferItinerary, ctx: StrategyContext): RouteCandidate | null {
  // 衔接时间不够就是赶不上，直接丢
  if (itin.connectionMinutes.some((m) => m < MIN_FLIGHT_CONNECTION_MINUTES)) return null;

  const { departTime, arriveTime } = transferClockTimes(itin);
  const amount = estimateIntercityPrice("flight", ctx.distanceMeters, ctx.travelers);
  const estimatedCents = midpoint(amount);

  const segments: CandidateSegment[] = itin.legs.map((leg, i) => ({
    kind: "flight" as const,
    ref: leg.flightNo,
    fromName: leg.fromAirport || leg.fromCity,
    toName: leg.toAirport || leg.toCity,
    departTime: leg.departAt.slice(11, 16),
    arriveTime: leg.arriveAt.slice(11, 16),
    departDayOffset: dayOffset(ctx.date, leg.departAt),
    arriveDayOffset: dayOffset(ctx.date, leg.arriveAt),
    durationMinutes: leg.durationMinutes,
    costCents: Math.round(estimatedCents / itin.legs.length),
    seatName: "经济舱",
    note: i < itin.connectionMinutes.length
      ? `在 ${leg.toCity} 中转，衔接 ${itin.connectionMinutes[i]} 分钟`
      : null,
  }));

  const via = itin.legs.slice(0, -1).map((l) => l.toCity).join(" / ");

  return {
    strategy: "transfer-flight",
    kind: "flight",
    mode: "flight",
    segments,
    departTime,
    arriveTime,
    arriveDayOffset: dayOffset(ctx.date, itin.legs[itin.legs.length - 1].arriveAt),
    vehicleMinutes: itin.legs.reduce((s, l) => s + l.durationMinutes, 0),
    doorToDoorMinutes: itin.totalMinutes + FLIGHT_ACCESS_MINUTES,
    totalCostCents: estimatedCents,
    transferCount: itin.legs.length - 1,
    savesHotelNight: false,
    options: [{
      providerRef: itin.legs.map((l) => l.flightNo).join(" + "),
      departTime,
      arriveTime,
      amount,                    // 区间，明确表示这是估算
      sourceType: "estimate",    // ★ 中转端点没有票价，不能标 live
      provider: "variflight",
      fetchedAt: itin.fetchedAt,
      bookingUrl: "https://www.variflight.com/",
      fromStation: itin.legs[0].fromAirport,
      toStation: itin.legs[itin.legs.length - 1].toAirport,
      seatName: "经济舱",
      availability: "需在购票平台确认",
    }],
    provider: "variflight",
    fetchedAt: itin.fetchedAt,
    note: `经 ${via} 中转（${itin.legs.map((l) => l.flightNo).join(" + ")}）。`
      + `班次为实时数据，**票价为按距离估算**，请在购票平台核实。`,
  };
}

export const transferFlightStrategy: RouteStrategy = {
  name: "transfer-flight",
  description: "无直飞时用 VariFlight 中转航班；票价按距离估算并明确标注",
  produces: ["flight"],
  applies: (ctx) =>
    ctx.distanceMeters >= FLIGHT_MIN_METERS
    && ctx.flightQuotaLeft > 0
    && hasAirport(ctx.from.name) && hasAirport(ctx.to.name),

  async run(ctx) {
    const itineraries = await searchTransferFlights({
      date: ctx.date, fromCity: ctx.from.name, toCity: ctx.to.name, limit: 20,
    });
    const candidates: RouteCandidate[] = [];
    for (const itin of itineraries.slice(0, 8)) {
      const c = toCandidate(itin, ctx);
      if (c) candidates.push(c);
      if (candidates.length >= 3) break;
    }
    return { candidates, flightLookupsUsed: 1 };
  },
};
