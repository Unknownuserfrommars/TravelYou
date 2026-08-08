import { searchDirectTrains, selectFare, toPricedOption, type DirectTrain } from "@/lib/providers/train/12306";
import { arrivalDayOffset, clockMinutes } from "@/lib/time";
import { RAIL_ACCESS_MINUTES } from "../constants";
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

export const railStrategy: RouteStrategy = {
  name: "rail",
  description: "12306 直达车次；长距离过夜时额外产出夕发朝至卧铺候选",
  produces: ["train", "highspeed_rail"],
  applies: () => true, // 铁路永远值得一试
  async run(ctx) {
    const trains = await searchDirectTrains({
      date: ctx.date, fromCity: ctx.from.name, toCity: ctx.to.name, limit: 60,
    });
    if (!trains.length) return { candidates: [], flightLookupsUsed: 0 };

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
