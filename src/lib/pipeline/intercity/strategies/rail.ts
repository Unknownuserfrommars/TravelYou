import {
  searchDirectTrains,
  searchTransferTrains,
  selectFare,
  toPricedOption,
  type DirectTrain,
  type RailTransferItinerary,
} from "@/lib/providers/train/12306";
import { haversine } from "@/lib/geo";
import { arrivalDayOffset, clockMinutes } from "@/lib/time";
import {
  MAX_RAIL_CONNECTION_MINUTES,
  MIN_RAIL_CROSS_STATION_CONNECTION_MINUTES,
  MIN_RAIL_SAME_STATION_CONNECTION_MINUTES,
  RAIL_ACCESS_MINUTES,
  RAIL_TRANSFER_HUB_LIMIT,
  RAIL_TRANSFER_STATION_LIMIT,
} from "../constants";
import type { RouteCandidate, RouteStrategy, StrategyContext } from "../types";

/**
 * 铁路策略：直达车次 + 夕发朝至卧铺。
 *
 * ★ 两者共用同一次 12306 查询 —— `searchDirectTrains` 一次就返回该城市对的
 *   全部车次（含卧铺），所以卧铺技能【不消耗任何额外配额】，
 *   只是换个筛选和评分方式。原先按 durationMinutes 排序 + 取前 3，
 *   卧铺永远排在最后，等于对穷游模式不存在。
 */

/** 卧铺席别：这些才算「睡了一晚」。 */
const SLEEPER_SEATS = ["硬卧", "软卧", "高级软卧", "动卧", "一等卧", "二等卧"];

/** 夕发朝至的判定窗口。 */
const OVERNIGHT_DEPART_AFTER = 18 * 60;   // 18:00 后发车
const OVERNIGHT_ARRIVE_BEFORE = 12 * 60;  // 次日 12:00 前到达
const OVERNIGHT_MIN_MINUTES = 6 * 60;     // 至少 6 小时，太短睡不着
/** 太近的距离不值得坐夜车 */
const OVERNIGHT_MIN_METERS = 500_000;

/**
 * 用于缩小 12306 查询面的候选铁路枢纽。坐标只决定“先核验谁”，绝不证明某条
 * 中转存在；是否可用仍以两段实时 12306 结果为唯一依据。
 */
const RAIL_TRANSFER_HUBS = [
  { name: "北京", lat: 39.9042, lng: 116.4074 },
  { name: "石家庄", lat: 38.0428, lng: 114.5149 },
  { name: "太原", lat: 37.8706, lng: 112.5489 },
  { name: "济南", lat: 36.6512, lng: 117.1201 },
  { name: "郑州", lat: 34.7466, lng: 113.6254 },
  { name: "徐州", lat: 34.2044, lng: 117.2858 },
  { name: "西安", lat: 34.3416, lng: 108.9398 },
  { name: "兰州", lat: 36.0611, lng: 103.8343 },
  { name: "南京", lat: 32.0603, lng: 118.7969 },
  { name: "合肥", lat: 31.8206, lng: 117.2272 },
  { name: "上海", lat: 31.2304, lng: 121.4737 },
  { name: "杭州", lat: 30.2741, lng: 120.1551 },
  { name: "武汉", lat: 30.5928, lng: 114.3055 },
  { name: "南昌", lat: 28.6829, lng: 115.8582 },
  { name: "长沙", lat: 28.2282, lng: 112.9388 },
  { name: "福州", lat: 26.0745, lng: 119.2965 },
  { name: "厦门", lat: 24.4798, lng: 118.0894 },
  { name: "广州", lat: 23.1291, lng: 113.2644 },
  { name: "深圳", lat: 22.5431, lng: 114.0579 },
  { name: "南宁", lat: 22.8170, lng: 108.3665 },
  { name: "重庆", lat: 29.5630, lng: 106.5516 },
  { name: "成都", lat: 30.5728, lng: 104.0668 },
  { name: "贵阳", lat: 26.6470, lng: 106.6302 },
  { name: "昆明", lat: 25.0389, lng: 102.7183 },
  { name: "沈阳", lat: 41.8057, lng: 123.4315 },
  { name: "长春", lat: 43.8171, lng: 125.3235 },
] as const;

function normalizedCity(value: string): string {
  return value.trim().replace(/[市站]$/, "");
}

export function candidateRailTransferHubs(ctx: StrategyContext): string[] {
  const endpoints = new Set([normalizedCity(ctx.from.name), normalizedCity(ctx.to.name)]);
  return RAIL_TRANSFER_HUBS
    .filter((hub) => !endpoints.has(hub.name))
    .map((hub) => ({
      ...hub,
      detour: haversine(ctx.from.location, hub) + haversine(hub, ctx.to.location),
    }))
    .sort((a, b) => a.detour - b.detour)
    .slice(0, RAIL_TRANSFER_HUB_LIMIT)
    .map((hub) => hub.name);
}

function hasSleeper(train: DirectTrain): boolean {
  return train.fares.some((f) => f.bookable && SLEEPER_SEATS.includes(f.seatName));
}

export function isOvernightSleeper(train: DirectTrain): boolean {
  if (train.durationMinutes < OVERNIGHT_MIN_MINUTES) return false;
  if (!hasSleeper(train)) return false;
  const dayOffset = arrivalDayOffset(train.departTime, train.durationMinutes);
  if (dayOffset !== 1) return false; // 恰好跨一晚；跨两天的太熬人
  return clockMinutes(train.departTime) >= OVERNIGHT_DEPART_AFTER
    && clockMinutes(train.arriveTime) <= OVERNIGHT_ARRIVE_BEFORE;
}

/** 卧铺候选优先选卧铺席别，其余按预算档常规选座。 */
function fareForOvernight(train: DirectTrain, ctx: StrategyContext) {
  const sleepers = train.fares
    .filter((f) => f.bookable && SLEEPER_SEATS.includes(f.seatName))
    .sort((a, b) => (ctx.budgetMode === "comfortable"
      ? b.priceCents - a.priceCents   // 舒适档优先软卧
      : a.priceCents - b.priceCents));
  return sleepers[0] ?? selectFare(train, ctx.budgetMode);
}

function railMode(train: DirectTrain) {
  return /^[GCD]/.test(train.trainNumber) ? "highspeed_rail" as const : "train" as const;
}

function toCandidate(
  train: DirectTrain,
  ctx: StrategyContext,
  overnight: boolean,
): RouteCandidate | null {
  const fare = overnight ? fareForOvernight(train, ctx) : selectFare(train, ctx.budgetMode);
  if (!fare) return null;

  const option = toPricedOption(train, ctx.travelers, ctx.budgetMode);
  if (!option) return null;
  // 卧铺候选要用卧铺票价，而不是常规选座的价格
  const totalCostCents = fare.priceCents * ctx.travelers;
  const arriveDayOffset = arrivalDayOffset(train.departTime, train.durationMinutes);

  return {
    strategy: overnight ? "overnight-rail" : "direct-rail",
    kind: "rail",
    mode: railMode(train),
    segments: [{
      kind: "rail",
      ref: train.trainNumber,
      fromName: train.fromStation,
      toName: train.toStation,
      departTime: train.departTime,
      arriveTime: train.arriveTime,
      departDayOffset: 0,
      arriveDayOffset,
      durationMinutes: train.durationMinutes,
      costCents: totalCostCents,
      seatName: fare.seatName,
      note: null,
    }],
    departTime: train.departTime,
    arriveTime: train.arriveTime,
    arriveDayOffset,
    vehicleMinutes: train.durationMinutes,
    doorToDoorMinutes: train.durationMinutes + RAIL_ACCESS_MINUTES,
    totalCostCents,
    transferCount: 0,
    savesHotelNight: overnight,
    options: [{ ...option, amount: { kind: "exact", cents: totalCostCents }, seatName: fare.seatName }],
    provider: "12306-mcp",
    fetchedAt: train.fetchedAt,
    note: overnight
      ? `${train.trainNumber} 夕发朝至（${fare.seatName}），省一晚住宿；12306 余票实时变化，购票前请再确认。`
      : `${train.trainNumber} 直达；12306 余票实时变化，购票前请再确认。`,
  };
}

function transferCandidate(
  itinerary: RailTransferItinerary,
  ctx: StrategyContext,
): RouteCandidate | null {
  const firstFare = selectFare(itinerary.first, ctx.budgetMode);
  const secondFare = selectFare(itinerary.second, ctx.budgetMode);
  if (!firstFare || !secondFare) return null;

  const totalCostCents = (firstFare.priceCents + secondFare.priceCents) * ctx.travelers;
  const firstCost = firstFare.priceCents * ctx.travelers;
  const secondCost = secondFare.priceCents * ctx.travelers;
  const highspeed = [itinerary.first, itinerary.second]
    .every((train) => /^[GCD]/.test(train.trainNumber));
  const transferNote = itinerary.transferType === "same-station"
    ? `在 ${itinerary.hubCity} 站内换乘，预留 ${itinerary.connectionMinutes} 分钟`
    : `在 ${itinerary.hubCity} 同城跨站：${itinerary.first.toStation} → ${itinerary.second.fromStation}，`
      + `预留 ${itinerary.connectionMinutes} 分钟（含自行换站）`;

  return {
    strategy: "transfer-rail",
    kind: "rail",
    mode: highspeed ? "highspeed_rail" : "train",
    segments: [
      {
        kind: "rail",
        ref: itinerary.first.trainNumber,
        fromName: itinerary.first.fromStation,
        toName: itinerary.first.toStation,
        departTime: itinerary.first.departTime,
        arriveTime: itinerary.first.arriveTime,
        departDayOffset: 0,
        arriveDayOffset: 0,
        durationMinutes: itinerary.first.durationMinutes,
        costCents: firstCost,
        seatName: firstFare.seatName,
        note: transferNote,
      },
      {
        kind: "rail",
        ref: itinerary.second.trainNumber,
        fromName: itinerary.second.fromStation,
        toName: itinerary.second.toStation,
        departTime: itinerary.second.departTime,
        arriveTime: itinerary.second.arriveTime,
        departDayOffset: 0,
        arriveDayOffset: 0,
        durationMinutes: itinerary.second.durationMinutes,
        costCents: secondCost,
        seatName: secondFare.seatName,
        note: null,
      },
    ],
    departTime: itinerary.first.departTime,
    arriveTime: itinerary.second.arriveTime,
    arriveDayOffset: 0,
    vehicleMinutes: itinerary.first.durationMinutes + itinerary.second.durationMinutes,
    doorToDoorMinutes: itinerary.totalMinutes + RAIL_ACCESS_MINUTES,
    totalCostCents,
    transferCount: 1,
    savesHotelNight: false,
    options: [{
      providerRef: `${itinerary.first.trainNumber} + ${itinerary.second.trainNumber}`,
      departTime: itinerary.first.departTime,
      arriveTime: itinerary.second.arriveTime,
      amount: { kind: "exact", cents: totalCostCents },
      sourceType: "live",
      provider: "12306-mcp",
      fetchedAt: itinerary.fetchedAt,
      bookingUrl: "https://www.12306.cn/index/",
      fromStation: itinerary.first.fromStation,
      toStation: itinerary.second.toStation,
      seatName: `${firstFare.seatName} + ${secondFare.seatName}`,
      availability: "两段均由 12306 返回可售余票",
    }],
    provider: "12306-mcp",
    fetchedAt: itinerary.fetchedAt,
    note: `经 ${itinerary.hubCity}${itinerary.transferType === "same-station" ? "站内" : "同城跨站"}`
      + `中转（${itinerary.first.trainNumber} + ${itinerary.second.trainNumber}），`
      + `两段车次、时刻、票价及余票均已由 12306 核验；余票实时变化，购票前请再次确认。`,
  };
}

export const railStrategy: RouteStrategy = {
  name: "rail",
  description: "12306 直达车次、夕发朝至卧铺；无可售直达时核验有限枢纽的站内或同城跨站中转",
  produces: ["train", "highspeed_rail"],
  applies: () => true, // 铁路永远值得一试
  async run(ctx) {
    const trains = await searchDirectTrains({
      date: ctx.date, fromCity: ctx.from.name, toCity: ctx.to.name, limit: 60,
    });
    if (!trains.length) {
      if (ctx.allowRailTransfers === false) {
        return { candidates: [], flightLookupsUsed: 0 };
      }
      const transfers = await searchTransferTrains({
        date: ctx.date,
        fromCity: ctx.from.name,
        toCity: ctx.to.name,
        hubs: candidateRailTransferHubs(ctx),
        limit: 3,
        hubStationLimit: RAIL_TRANSFER_STATION_LIMIT,
        minSameStationConnectionMinutes: MIN_RAIL_SAME_STATION_CONNECTION_MINUTES,
        minCrossStationConnectionMinutes: MIN_RAIL_CROSS_STATION_CONNECTION_MINUTES,
        maxConnectionMinutes: MAX_RAIL_CONNECTION_MINUTES,
      });
      return {
        candidates: transfers
          .map((itinerary) => transferCandidate(itinerary, ctx))
          .filter((candidate): candidate is RouteCandidate => candidate !== null),
        flightLookupsUsed: 0,
      };
    }

    const candidates: RouteCandidate[] = [];

    // 常规直达：取时长最短的几班
    for (const train of [...trains].sort((a, b) => a.durationMinutes - b.durationMinutes).slice(0, 6)) {
      const c = toCandidate(train, ctx, false);
      if (c) candidates.push(c);
    }

    // 夕发朝至：只在够远时才有意义
    if (ctx.distanceMeters >= OVERNIGHT_MIN_METERS) {
      const overnight = trains.filter(isOvernightSleeper)
        .sort((a, b) => clockMinutes(b.departTime) - clockMinutes(a.departTime)) // 越晚发车越好睡
        .slice(0, 3);
      for (const train of overnight) {
        const c = toCandidate(train, ctx, true);
        if (c) candidates.push(c);
      }
    }

    return { candidates, flightLookupsUsed: 0 };
  },
};
