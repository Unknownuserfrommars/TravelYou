import { checkLastBus, planTransit, type LastBusCheck } from "@/lib/providers/transit/amap-bus";
import type { CitySegment, DayPlan, GeoPoint } from "@/lib/types/trip";

/**
 * 末班车检查 —— 「确定性负责安全」里最实在的一条。
 *
 * ★ 活动 22:40 结束、末班车 22:15 收班，这种事普通行程里用户还能自己发现；
 *   **盲盒里他根本不知道下一个盒是什么，没法自己核**。所以这条在盲盒里更要命。
 *
 * ★ 只在**收得晚的那几天**花 API 配额。白天结束的行程没有末班车风险，
 *   为它查一遍纯属浪费 —— 高德对个人开发者是有 QPS 限制的。
 */

/** 早于这个点结束就没有末班车风险，直接跳过不查。 */
const RISK_HOUR = 20;

export interface DayLastBus {
  dayIndex: number;
  /** 当天最后一项活动的结束时刻 */
  endsAt: string;
  check: LastBusCheck;
}

function clockPlus(start: string, minutes: number): string {
  const [h, m] = start.split(":").map(Number);
  const total = (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0) + minutes;
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

/** 当天最后一项活动几点结束。没有活动就返回 null。 */
export function dayEndsAt(day: DayPlan): string | null {
  const last = day.activities[day.activities.length - 1];
  if (!last) return null;
  return clockPlus(last.startTime, last.durationMinutes);
}

/** 结束得够晚，才值得花一次查询。 */
export function hasLastBusRisk(endsAt: string | null): boolean {
  if (!endsAt) return false;
  return Number(endsAt.split(":")[0]) >= RISK_HOUR;
}

/**
 * 对收得晚的日子，查一次「从最后一个活动回到当天落脚区域」的末班车。
 *
 * ★ 用当天**第一个活动**的位置作为「落脚点」的代理 ——
 *   住宿只给了区域名没有坐标，而一天通常从住处附近出发。
 *   这是近似，所以结论只用于**提醒**，不用于自动改行程。
 */
export async function checkDayLastBus(
  day: DayPlan, segment: CitySegment | undefined,
): Promise<DayLastBus | null> {
  const endsAt = dayEndsAt(day);
  if (!hasLastBusRisk(endsAt) || !endsAt) return null;

  const last = day.activities[day.activities.length - 1];
  const first = day.activities[0];
  if (!last || !first || last.order === first.order) return null;

  const home: GeoPoint = first.location;
  const plan = await planTransit(last.location, home, day.cityName || segment?.cityName || "");
  if (!plan?.lineNames.length) {
    return { dayIndex: day.dayIndex, endsAt, check: {
      earliestLastTime: null, lineName: null, missed: false, unknown: true,
    } };
  }

  const check = await checkLastBus(
    plan.lineNames, endsAt, day.cityName || segment?.cityName || "", day.date,
  );
  return { dayIndex: day.dayIndex, endsAt, check };
}

/** 给用户看的一句话。★ 「不知道」和「没问题」必须说成两件事。 */
export function lastBusMessage(result: DayLastBus): string | null {
  const { endsAt, check } = result;
  if (check.unknown) {
    return `第 ${result.dayIndex} 天安排到 ${endsAt} 结束，但没查到当地末班车时间，回程前请自行确认。`;
  }
  if (check.missed) {
    return `第 ${result.dayIndex} 天安排到 ${endsAt} 结束，而 ${check.lineName} 末班车 `
      + `${check.earliestLastTime} 就收了 —— 回程需要打车或提前离开。`;
  }
  return null; // 赶得上就不打扰用户
}
