import type { BudgetModeT, IntercityMode } from "@/lib/types/trip";
import type { DirectTrain } from "@/lib/providers/train/12306";
import { selectFare } from "@/lib/providers/train/12306";
import type { DirectFlight } from "@/lib/providers/flight/variflight";
import { selectCabin } from "@/lib/providers/flight/variflight";

/**
 * 火车 vs 飞机的选择。
 *
 * ★ 必须按【门到门】时间比，不能比纯乘坐时长。飞机 2 小时不代表 2 小时到，
 *   市区→机场、值机安检、落地取行李→市区加起来通常 3 小时；高铁站多在市中心，
 *   进出站 40 分钟够了。只比乘坐时长会让 800–1200km 的区间错误地选飞机。
 */

/** 铁路进出站总耗时（分钟，两端合计）。 */
export const RAIL_ACCESS_MINUTES = 40;
/** 航空两端总耗时：到机场 + 值机安检 + 落地取行李到市区。 */
export const FLIGHT_ACCESS_MINUTES = 180;

/** 到站后多久才能开始安排活动。 */
export const ARRIVAL_BUFFER_MINUTES: Record<"rail" | "flight", number> = {
  rail: 60,
  flight: 120,
};
/** 返程当天，活动必须在发车/起飞前多久结束。 */
export const DEPARTURE_BUFFER_MINUTES: Record<"rail" | "flight", number> = {
  rail: 90,
  flight: 180,
};

/** 时间差小于此值时偏向铁路：市中心出发、更少不确定性、通常更便宜。 */
const RAIL_PREFERENCE_MARGIN = 45;
/** 飞机贵这么多倍时，必须至少快这么多分钟才值得。 */
const EXPENSIVE_FLIGHT_RATIO = 2;
const EXPENSIVE_FLIGHT_MIN_SAVING = 120;

export type IntercityKind = "rail" | "flight";

function clockMinutes(value: string): number {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

/**
 * 按「适合当天行程的时刻」给车次/航班排序，不是单纯挑最快的。
 *
 * ★ 火车和飞机都必须走这里。曾经只对车次做时段排序、航班直接取最短，
 *   结果返程选中 06:05 起飞的航班——减去 180 分钟机场缓冲后
 *   当天所有活动都被过滤光，行程里出现空白的一天。
 *
 * 去程看到达时刻（接近中午最好，下午还能安排活动）；
 * 返程看出发时刻（接近傍晚最好，白天还能玩）。时长只作小权重的次要因素。
 */
export interface Scheduled {
  departTime: string;
  arriveTime: string;
  durationMinutes: number;
}

export function scheduleByTimeOfDay<T extends Scheduled>(
  items: T[],
  returnLeg: boolean,
  accessBufferMinutes: number,
  limit = 3,
): T[] {
  const target = returnLeg ? 17 * 60 : 12 * 60;

  // 会让当天完全排不下活动的班次：返程发车太早、或去程到达太晚
  const leavesRoomForActivities = (item: T) =>
    returnLeg
      ? clockMinutes(item.departTime) - accessBufferMinutes >= 9 * 60
      : clockMinutes(item.arriveTime) + accessBufferMinutes <= 20 * 60;

  const byTimeOfDay = (a: T, b: T) => {
    const aTime = clockMinutes(returnLeg ? a.departTime : a.arriveTime);
    const bTime = clockMinutes(returnLeg ? b.departTime : b.arriveTime);
    return (Math.abs(aTime - target) + a.durationMinutes * 0.2)
      - (Math.abs(bTime - target) + b.durationMinutes * 0.2);
  };

  // 只是偏好而非硬过滤：若全部班次都不理想（如该航线只有红眼航班），
  // 仍要返回真实班次，不能因为筛空而退化成估算。
  const preferred = items.filter(leavesRoomForActivities);
  return (preferred.length ? preferred : [...items]).sort(byTimeOfDay).slice(0, limit);
}

export interface IntercityChoice {
  kind: IntercityKind;
  mode: IntercityMode;
  /** 门到门总时长，用于当天时间预算 */
  doorToDoorMinutes: number;
  reason: string;
}

export function railDoorToDoor(train: DirectTrain): number {
  return train.durationMinutes + RAIL_ACCESS_MINUTES;
}

export function flightDoorToDoor(flight: DirectFlight): number {
  return flight.durationMinutes + FLIGHT_ACCESS_MINUTES;
}

function railMode(train: DirectTrain): IntercityMode {
  return /^[GCD]/.test(train.trainNumber) ? "highspeed_rail" : "train";
}

/**
 * 给定同一航段的最优车次与最优航班，决定用哪个。
 * 任一为空时直接选另一个；都为空时返回 null，由调用方降级为估算。
 */
export function chooseIntercity(
  train: DirectTrain | null,
  flight: DirectFlight | null,
  travelers: number,
  budgetMode: BudgetModeT,
): IntercityChoice | null {
  if (train && !flight) {
    return {
      kind: "rail", mode: railMode(train),
      doorToDoorMinutes: railDoorToDoor(train),
      reason: "无可用直飞航班",
    };
  }
  if (flight && !train) {
    return {
      kind: "flight", mode: "flight",
      doorToDoorMinutes: flightDoorToDoor(flight),
      reason: "无可售直达车次",
    };
  }
  if (!train || !flight) return null;

  const railMinutes = railDoorToDoor(train);
  const flightMinutes = flightDoorToDoor(flight);

  const fare = selectFare(train, budgetMode);
  const cabin = selectCabin(flight, budgetMode);
  const railCents = (fare?.priceCents ?? 0) * travelers;
  const flightCents = (cabin?.priceCents ?? 0) * travelers;

  const saving = railMinutes - flightMinutes; // 飞机比火车省下的门到门分钟数
  const hours = (m: number) => (m / 60).toFixed(1);

  if (saving <= RAIL_PREFERENCE_MARGIN) {
    return {
      kind: "rail", mode: railMode(train), doorToDoorMinutes: railMinutes,
      reason: `门到门 ${hours(railMinutes)}h，不慢于飞机的 ${hours(flightMinutes)}h`,
    };
  }

  // 飞机确实更快，但贵太多时要求它快得足够明显
  if (
    railCents > 0 && flightCents > railCents * EXPENSIVE_FLIGHT_RATIO
    && saving < EXPENSIVE_FLIGHT_MIN_SAVING
  ) {
    return {
      kind: "rail", mode: railMode(train), doorToDoorMinutes: railMinutes,
      reason: `飞机贵 ${Math.round(flightCents / Math.max(railCents, 1))} 倍却只快 ${Math.round(saving)} 分钟`,
    };
  }

  return {
    kind: "flight", mode: "flight", doorToDoorMinutes: flightMinutes,
    reason: `门到门比高铁快 ${hours(saving)}h`,
  };
}
