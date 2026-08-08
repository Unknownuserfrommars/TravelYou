/**
 * 跨天安全的时刻运算。
 *
 * ★ 为什么单独成文件：夕发朝至的卧铺 19:30 发车、次日 07:20 到达，
 *   `clockMinutes(arrive) < clockMinutes(depart)`。任何直接比较两个 "HH:mm"
 *   的代码在这种班次上都会算错——时长变成负数、时间窗判断整个反过来。
 *   所有涉及班次时刻的运算都必须走这里，不要再在别处写 split(":")。
 *
 * 约定：所有时刻都是 Asia/Shanghai 的墙上时间，`dayOffset` 是相对出发日的天数。
 */

export const MINUTES_PER_DAY = 24 * 60;

/** 时长分钟数 → “X小时X分钟”；不足一小时只显示分钟。 */
export function formatDuration(minutes: number): string {
  const rounded = Math.round(minutes);
  const hours = Math.floor(rounded / 60);
  const remainingMinutes = rounded % 60;
  return hours > 0
    ? `${hours}小时${remainingMinutes}分钟`
    : `${remainingMinutes}分钟`;
}

/** "HH:mm" → 当天内的分钟数（0..1439）。 */
export function clockMinutes(hhmm: string): number {
  const [hours, minutes] = hhmm.split(":").map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) {
    throw new Error(`invalid clock time: ${hhmm}`);
  }
  return hours * 60 + minutes;
}

/** 分钟数 → "HH:mm"。超过一天的部分自动取模，负数向前折回。 */
export function formatClock(minutes: number): string {
  const wrapped = ((Math.round(minutes) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return `${String(Math.floor(wrapped / 60)).padStart(2, "0")}:${String(wrapped % 60).padStart(2, "0")}`;
}

/** 相对出发日的绝对分钟数。 */
export function absoluteMinutes(hhmm: string, dayOffset = 0): number {
  return dayOffset * MINUTES_PER_DAY + clockMinutes(hhmm);
}

/**
 * 由出发时刻与真实时长推出到达是第几天。
 * 时长以供应商返回为准（12306 的 lishi / VariFlight 的时间戳差），
 * 不要用两个 "HH:mm" 相减去猜。
 */
export function arrivalDayOffset(departTime: string, durationMinutes: number): number {
  return Math.floor((clockMinutes(departTime) + durationMinutes) / MINUTES_PER_DAY);
}

/** 是否跨零点。 */
export function crossesMidnight(departTime: string, durationMinutes: number): boolean {
  return arrivalDayOffset(departTime, durationMinutes) > 0;
}

/**
 * 把时刻平移若干分钟，同时返回跨天信息。
 *
 * ★ 不要再用会夹到 23:59 的写法：返程 06:05 起飞减去 180 分钟机场缓冲，
 *   夹断后变成 00:00，会把当天所有活动都判成「晚于时间窗」而清空。
 *   这里如实返回 dayOffset = -1，由调用方决定怎么处理。
 */
export function shiftClock(
  hhmm: string,
  deltaMinutes: number,
): { time: string; dayOffset: number } {
  const total = clockMinutes(hhmm) + deltaMinutes;
  return {
    time: formatClock(total),
    dayOffset: Math.floor(total / MINUTES_PER_DAY),
  };
}

/**
 * 当天可安排活动的时间窗，已考虑跨天。
 *
 * 返回的 earliest/latest 是【当天】的分钟数：
 * - earliest < 0 表示「前一天就到了」→ 当天全天可用
 * - latest > 1440 表示「次日才出发」→ 当天全天可用
 * 调用方据此裁剪即可，不必再自己处理跨天。
 */
export function activityWindow(params: {
  arriveTime?: string;
  arriveDayOffset?: number;
  arrivalBufferMinutes?: number;
  departTime?: string;
  departDayOffset?: number;
  departureBufferMinutes?: number;
}): { earliestMinutes: number; latestMinutes: number } {
  let earliestMinutes = 0;
  let latestMinutes = MINUTES_PER_DAY;

  if (params.arriveTime) {
    earliestMinutes =
      absoluteMinutes(params.arriveTime, params.arriveDayOffset ?? 0)
      + (params.arrivalBufferMinutes ?? 0);
  }
  if (params.departTime) {
    latestMinutes =
      absoluteMinutes(params.departTime, params.departDayOffset ?? 0)
      - (params.departureBufferMinutes ?? 0);
  }
  return { earliestMinutes, latestMinutes };
}

/**
 * 一天里允许安排活动的时段，与校验规则 V-DAY-05 保持一致。
 * 不能用 00:00–24:00：返程 06:05 起飞、缓冲后窗口是 00:00–03:05，
 * 按整天算会得出「还有 185 分钟可用」，但凌晨三点没人去逛景点。
 */
export const DAY_ACTIVITY_START = 7 * 60;
export const DAY_ACTIVITY_END = 22 * 60;

/** 该时间窗还剩多少【可安排活动】的分钟（≤0 表示当天排不下）。 */
export function windowMinutes(window: { earliestMinutes: number; latestMinutes: number }): number {
  const start = Math.max(window.earliestMinutes, DAY_ACTIVITY_START);
  const end = Math.min(window.latestMinutes, DAY_ACTIVITY_END);
  return end - start;
}
