import type { BudgetModeT } from "@/lib/types/trip";
import {
  DAY_ACTIVITY_END, DAY_ACTIVITY_START, activityWindow, clockMinutes, windowMinutes,
} from "@/lib/time";
import { ARRIVAL_BUFFER_MINUTES, DEPARTURE_BUFFER_MINUTES } from "./constants";
import type { RouteCandidate } from "./types";

/**
 * 广义成本：把时间、换乘、时段、省下的住宿全部折成「分」，用一个数比较。
 *
 * ★ 这是整个技能层的核心。有了它，穷游/舒适只是**一组权重**，
 *   而不是各写一套 if-else —— 加新技能也不用碰比较逻辑。
 *
 * 时间价值取自运输经济学的常规做法（value of time）：
 * 钱和时间之间的兑换率随出行者而变，穷游的人愿意用时间换钱，反之亦然。
 */

export interface ModeWeights {
  /** 每分钟折算多少分钱 */
  timeValueCentsPerMinute: number;
  /** 每次换乘的额外惩罚（误点风险、拖行李、心理负担） */
  transferPenaltyCents: number;
  /** 当天时间窗被压缩得越狠，惩罚越大（每损失一分钟游玩时间） */
  scheduleFitCentsPerMinute: number;
  /**
   * 夕发朝至能顶掉多少比例的住宿费。
   * ★ 不是所有人都认这笔账：穷游的人乐意睡卧铺省一晚，
   *   讲舒适的人第二天还是要一间像样的房间，硬卧顶不了酒店。
   */
  overnightSavingRatio: number;
  /** 过夜赶路本身的不适感（与省钱无关） */
  overnightDiscomfortCents: number;
}

/**
 * 时间价值必须与各档位其他消费自洽。
 *
 * ★ 标定依据：舒适档住 ¥780/晚（STAY_RATE.t1.comfortable）、坐公务舱的人，
 *   时间价值不可能只有 ¥36/小时——那会推出「为省 ¥500 多坐 8 小时火车」
 *   这种明显不符合该人群行为的结论。按住宿档次反推，¥120/小时才自洽。
 *   穷游档同理：住 ¥180/晚的人确实愿意用时间换钱。
 */
export const MODE_WEIGHTS: Record<BudgetModeT, ModeWeights> = {
  // ≈¥6/小时
  budget: {
    timeValueCentsPerMinute: 10, transferPenaltyCents: 3000, scheduleFitCentsPerMinute: 10,
    overnightSavingRatio: 1, overnightDiscomfortCents: 0,
  },
  // ≈¥24/小时
  balanced: {
    timeValueCentsPerMinute: 40, transferPenaltyCents: 8000, scheduleFitCentsPerMinute: 40,
    overnightSavingRatio: 0.7, overnightDiscomfortCents: 8000,
  },
  // ≈¥120/小时：时间很贵，直达优先，换乘重罚，不接受过夜赶路
  comfortable: {
    timeValueCentsPerMinute: 200, transferPenaltyCents: 60000, scheduleFitCentsPerMinute: 200,
    overnightSavingRatio: 0, overnightDiscomfortCents: 30000,
  },
};

/**
 * 航班的误点余量（分钟）。
 *
 * ★ 只比时刻表会高估飞机。国内航班准点率约八成，把期望延误计入门到门，
 *   才是和「高铁基本准点」可比的量。这不是给铁路开后门，
 *   而是把风险明确折算成时间。
 */
export const FLIGHT_DELAY_ALLOWANCE_MINUTES = 45;

/**
 * scheduleFit 与 timeValue 取同一数量级是有意的：
 * 被班次吃掉的一小时游玩时间，价值不低于路上省下的一小时——
 * 玩才是这趟行程的目的。取值偏小会让「17:30 起飞、19:30 落地」
 * 这种废掉一整天的航班只被罚几十块，从而被票价差轻易盖过。
 */

/** 理想到达/出发时刻：去程中午到（下午还能玩），返程傍晚走（白天还能玩）。 */
const IDEAL_ARRIVE_MINUTES = 12 * 60;
const IDEAL_DEPART_MINUTES = 17 * 60;

/**
 * 当天因这趟班次损失了多少可游玩分钟。
 * 用「与理想时刻的偏离」而不是硬性过滤，这样它能和票价一起被权衡，
 * 而不是把只有红眼航班的航线整个筛空。
 */
/** 一天里可安排活动的总分钟数（07:00–22:00）。 */
const FULL_DAY_ACTIVITY_MINUTES = DAY_ACTIVITY_END - DAY_ACTIVITY_START;

/**
 * 这趟班次让当天损失了多少【可游玩分钟】。
 *
 * ★ 用「实际还剩多少可用时间」，不是「比理想时刻晚了多久」。
 *   20:15 落地 + 120 分钟机场缓冲 = 22:15，当天一分钟都用不了；
 *   按「比中午晚 8 小时」只罚 495 分钟，会低估近一半。
 *   复用 time.ts 的 activityWindow/windowMinutes，与校验层同一套口径。
 */
export function scheduleLossMinutes(candidate: RouteCandidate, isReturnLeg: boolean): number {
  const kind = candidate.kind === "rail" ? "rail" : "flight";

  const usable = isReturnLeg
    ? windowMinutes(activityWindow({
        departTime: candidate.departTime,
        departureBufferMinutes: DEPARTURE_BUFFER_MINUTES[kind],
      }))
    : windowMinutes(activityWindow({
        arriveTime: candidate.arriveTime,
        arrivalBufferMinutes: ARRIVAL_BUFFER_MINUTES[kind],
      }));

  const sameDayLoss = FULL_DAY_ACTIVITY_MINUTES - Math.max(0, Math.min(usable, FULL_DAY_ACTIVITY_MINUTES));

  // ★ 跨天还要另算：出发日整天都不在目的城，那一天全没了。
  //   只按到达钟点算会让夕发朝至显得「零损失」，从而在短途上
  //   凭省下的住宿费击败早班高铁——实际却白白丢掉一天。
  const lostDayMinutes = candidate.arriveDayOffset * FULL_DAY_ACTIVITY_MINUTES;

  return sameDayLoss + lostDayMinutes;
}

export interface CostBreakdown {
  generalizedCents: number;
  ticketCents: number;
  timeCents: number;
  transferCents: number;
  scheduleCents: number;
  hotelSavingCents: number;
}

export function generalizedCost(
  candidate: RouteCandidate,
  budgetMode: BudgetModeT,
  isReturnLeg: boolean,
  hotelNightCents: number,
): CostBreakdown {
  const w = MODE_WEIGHTS[budgetMode];

  const ticketCents = candidate.totalCostCents;
  // 涉及飞行的候选计入期望延误，否则时刻表会让飞机显得比实际更快
  const involvesFlight = candidate.segments.some((s) => s.kind === "flight")
    || candidate.kind === "flight";
  const effectiveMinutes = candidate.doorToDoorMinutes
    + (involvesFlight ? FLIGHT_DELAY_ALLOWANCE_MINUTES : 0);

  const timeCents = Math.round(effectiveMinutes * w.timeValueCentsPerMinute);
  const transferCents = candidate.transferCount * w.transferPenaltyCents;
  const scheduleCents = Math.round(
    scheduleLossMinutes(candidate, isReturnLeg) * w.scheduleFitCentsPerMinute,
  );
  // 夕发朝至省下一晚住宿——这是卧铺真正的优势，只比票价会完全看不到。
  // 但省多少因人而异，舒适档并不认这笔账，还要额外算不适感。
  const hotelSavingCents = candidate.savesHotelNight
    ? Math.round(hotelNightCents * w.overnightSavingRatio) - w.overnightDiscomfortCents
    : 0;

  return {
    generalizedCents: ticketCents + timeCents + transferCents + scheduleCents - hotelSavingCents,
    ticketCents, timeCents, transferCents, scheduleCents, hotelSavingCents,
  };
}

/** 按广义成本升序排序，附带明细便于解释。 */
export function rankCandidates(
  candidates: RouteCandidate[],
  budgetMode: BudgetModeT,
  isReturnLeg: boolean,
  hotelNightCents: number,
): { candidate: RouteCandidate; cost: CostBreakdown }[] {
  return candidates
    .map((candidate) => ({
      candidate,
      cost: generalizedCost(candidate, budgetMode, isReturnLeg, hotelNightCents),
    }))
    .sort((a, b) => a.cost.generalizedCents - b.cost.generalizedCents);
}

const yuan = (cents: number) => `¥${Math.round(cents / 100)}`;
const hours = (minutes: number) => `${(minutes / 60).toFixed(1)}h`;

/** 一句话解释为什么选它——展示给用户，也方便排查。 */
export function explainChoice(
  winner: { candidate: RouteCandidate; cost: CostBreakdown },
  runnerUp: { candidate: RouteCandidate; cost: CostBreakdown } | undefined,
): string {
  const parts: string[] = [`门到门 ${hours(winner.candidate.doorToDoorMinutes)}`];
  if (winner.cost.hotelSavingCents > 0) {
    parts.push(`夕发朝至省一晚住宿 ${yuan(winner.cost.hotelSavingCents)}`);
  }
  if (winner.candidate.transferCount > 0) parts.push(`需换乘 ${winner.candidate.transferCount} 次`);
  if (!runnerUp) return parts.join("，");

  const gap = runnerUp.cost.generalizedCents - winner.cost.generalizedCents;
  const cheaper = winner.cost.ticketCents < runnerUp.cost.ticketCents;
  const faster = winner.candidate.doorToDoorMinutes < runnerUp.candidate.doorToDoorMinutes;
  const versus = cheaper && faster ? "又快又省"
    : cheaper ? `票价省 ${yuan(runnerUp.cost.ticketCents - winner.cost.ticketCents)}`
    : faster ? `快 ${hours(runnerUp.candidate.doorToDoorMinutes - winner.candidate.doorToDoorMinutes)}`
    : "综合更优";
  parts.push(`较次选${versus}（综合折算领先 ${yuan(gap)}）`);
  return parts.join("，");
}

export { DAY_ACTIVITY_START, DAY_ACTIVITY_END };
