import type { DayPlan, Pace, TripPlan } from "@/lib/types/trip";
import { zTripPlan } from "@/lib/types/trip";

/**
 * 规格书 §10 校验规则表。
 *
 * action 语义：
 *   auto_fix     服务端确定性修复，不调模型（在本函数内直接完成）
 *   model_repair 需要调模型修复，消耗修复配额
 *   fail         任务失败，自动退款
 */

export type ViolationAction = "auto_fix" | "model_repair" | "fail";

export interface Violation {
  rule: string;
  action: ViolationAction;
  message: string;
  dayIndex?: number;
}

export interface ValidateContext {
  candidateIds: Set<string>;
  pace: Pace;
  totalDays: number;
  startDate: string;
  cityNames: string[];
  /** 含城际交通的日期：活动数量下限放宽，不按节奏判定 */
  travelDayIndexes: Set<number>;
  /**
   * 每天的硬性时间窗（车次/航班决定）。
   * V-DAY-05 平移活动时不得越过它——人还没到就安排不了行程。
   */
  dayWindows?: Map<number, { earliestMinutes: number; latestMinutes: number }>;
}

const PACE_RANGE: Record<Pace, [number, number]> = {
  relaxed: [2, 3],
  balanced: [3, 4],
  intensive: [4, 5],
};

const MAX_DAILY_MINUTES = 600;
const MAX_LEG_MINUTES = 90;
const EARLIEST = 7 * 60;
const LATEST = 22 * 60;

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};
const toHHmm = (mins: number) => {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(mins)));
  return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(clamped % 60).padStart(2, "0")}`;
};

/**
 * 应用全部 auto_fix，返回修复后的 plan 与仍需处理的违规项。
 * plan 会被就地复制修改，不改动入参。
 */
export function validateAndFix(
  input: TripPlan,
  ctx: ValidateContext,
): { plan: TripPlan; violations: Violation[] } {
  const plan: TripPlan = structuredClone(input);
  const violations: Violation[] = [];

  // ── V-COVER-01：每天、每城均被覆盖 ──
  const dayIndexes = new Set(plan.days.map((d) => d.dayIndex));
  for (let i = 1; i <= ctx.totalDays; i++) {
    if (!dayIndexes.has(i)) {
      violations.push({ rule: "V-COVER-01", action: "fail", message: `第 ${i} 天缺失`, dayIndex: i });
    }
  }
  for (const city of ctx.cityNames) {
    if (!plan.days.some((d) => d.cityName === city)) {
      violations.push({ rule: "V-COVER-01", action: "fail", message: `城市「${city}」没有任何行程` });
    }
  }

  // ── V-TIME-01：日期连续无缺 ──
  plan.days.sort((a, b) => a.dayIndex - b.dayIndex);
  for (let i = 0; i < plan.days.length; i++) {
    const expected = new Date(Date.parse(`${ctx.startDate}T00:00:00Z`) + i * 86_400_000)
      .toISOString()
      .slice(0, 10);
    if (plan.days[i].date !== expected) {
      // auto_fix：日期由服务端权威推导，直接覆盖模型给的值
      plan.days[i].date = expected;
    }
  }

  for (const day of plan.days) {
    fixDay(day, ctx, violations);
  }

  // ── V-POI-03：全程 POI 重复率 ≤ 10% ──
  const allPoi = plan.days.flatMap((d) => d.activities.map((a) => a.poiId));
  if (allPoi.length) {
    const dupCount = allPoi.length - new Set(allPoi).size;
    if (dupCount / allPoi.length > 0.1) {
      violations.push({
        rule: "V-POI-03",
        action: "model_repair",
        message: `全程 POI 重复率 ${Math.round((dupCount / allPoi.length) * 100)}% 超过 10%`,
      });
    }
  }

  // ── V-PRICE-01 / V-BUDGET-02：价格必须有来源标记 ──
  for (const cat of Object.values(plan.budget.categories)) {
    for (const item of cat.items) {
      if (!item.provider || !item.fetchedAt) {
        item.provider ||= "estimate";
        item.fetchedAt ||= new Date().toISOString();
        item.sourceType = "estimate";
      }
    }
  }

  // ── V-PRICE-02：候选酒店缺少来源时不得标 live ──
  for (const stay of plan.stays) {
    for (const c of stay.candidates) {
      if (!c.provider || !c.fetchedAt) {
        c.provider ||= "estimate";
        c.fetchedAt ||= new Date().toISOString();
        c.sourceType = "estimate";
      }
    }
  }

  // ── V-SCHEMA-01：整体 Zod 校验 ──
  const parsed = zTripPlan.safeParse(plan);
  if (!parsed.success) {
    violations.push({
      rule: "V-SCHEMA-01",
      action: "model_repair",
      message: parsed.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; "),
    });
  }

  return { plan, violations };
}

function fixDay(day: DayPlan, ctx: ValidateContext, violations: Violation[]) {
  // ── V-POI-01：poiId 必须来自候选集 ──
  const unknown = day.activities.filter((a) => !ctx.candidateIds.has(a.poiId));
  if (unknown.length) {
    violations.push({
      rule: "V-POI-01",
      action: "model_repair",
      dayIndex: day.dayIndex,
      message: `第 ${day.dayIndex} 天出现候选集之外的 poiId：${unknown.map((a) => a.poiId).join(", ")}`,
    });
  }

  // ── V-POI-02：同日去重（auto_fix）──
  const seen = new Set<string>();
  day.activities = day.activities.filter((a) => {
    if (seen.has(a.poiId)) return false;
    seen.add(a.poiId);
    return true;
  });

  // ── V-DAY-04：按 startTime 排序并重编 order（auto_fix）──
  day.activities.sort((a, b) => toMinutes(a.startTime) - toMinutes(b.startTime));
  day.activities.forEach((a, i) => (a.order = i + 1));

  // ── V-DAY-05：整体平移到 07:00–22:00（auto_fix）──
  //
  // ★ 车次/航班的时间窗是【硬约束】，07:00–22:00 只是偏好。
  //   曾经这里为了让活动在 22:00 前结束而整体前移，把活动挪到了
  //   航班落地之前——note 写着「19:30 到站，活动从 21:30 后开始」，
  //   实际却排在 21:00。平移的下界必须取硬约束与 07:00 的较大者；
  //   压不进去就删掉尾部活动，而不是挪到人还没到的时刻。
  const hardEarliest = ctx.dayWindows?.get(day.dayIndex)?.earliestMinutes;
  const lowerBound = Math.max(EARLIEST, hardEarliest ?? EARLIEST);

  if (day.activities.length) {
    const first = toMinutes(day.activities[0].startTime);
    if (first < lowerBound) {
      const shift = lowerBound - first;
      for (const a of day.activities) a.startTime = toHHmm(toMinutes(a.startTime) + shift);
    }
    let lastAct = day.activities[day.activities.length - 1];
    let end = toMinutes(lastAct.startTime) + lastAct.durationMinutes;
    if (end > LATEST) {
      const shift = end - LATEST;
      const newFirst = toMinutes(day.activities[0].startTime) - shift;
      if (newFirst >= lowerBound) {
        for (const a of day.activities) a.startTime = toHHmm(toMinutes(a.startTime) - shift);
      } else {
        // 前移会撞上硬约束：改为从尾部删活动，直到装得下
        while (day.activities.length > 0) {
          lastAct = day.activities[day.activities.length - 1];
          end = toMinutes(lastAct.startTime) + lastAct.durationMinutes;
          if (end <= LATEST) break;
          day.activities.pop();
        }
        day.activities.forEach((a, i) => (a.order = i + 1));
        if (!day.activities.length) {
          day.notes.unshift("当天交通时间窗过窄，未安排景点。");
        }
      }
    }
  }

  // ── V-DAY-03：活动数量符合节奏（auto_fix，仅截断过多）──
  // 含城际交通的日期本就该少排，不按节奏下限判定
  const isTravelDay = ctx.travelDayIndexes.has(day.dayIndex);
  const [minCount, maxCount] = PACE_RANGE[ctx.pace];
  const dayMax = isTravelDay ? 2 : maxCount;
  if (day.activities.length > dayMax) {
    day.activities = day.activities.slice(0, dayMax);
    day.activities.forEach((a, i) => (a.order = i + 1));
  }
  // 活动数偏少但总时长已经撑满一天（例如八达岭长城这类远郊全天景点）是合理安排，
  // 不算违规——否则会把正确的行程判成缺陷。
  const plannedMinutes = day.activities.reduce((s, a) => s + a.durationMinutes, 0);
  const isFullDaySingle = plannedMinutes >= 240;
  if (
    !isTravelDay &&
    !isFullDaySingle &&
    day.activities.length < Math.max(1, minCount - 1)
  ) {
    violations.push({
      rule: "V-DAY-03",
      action: "model_repair",
      dayIndex: day.dayIndex,
      message: `第 ${day.dayIndex} 天只有 ${day.activities.length} 个活动，少于节奏要求`,
    });
  }

  // ── V-COVER-02：transits 数量必须等于 activities-1（auto_fix，由调用方补算）──
  const expectedTransits = Math.max(0, day.activities.length - 1);
  if (day.transits.length > expectedTransits) {
    day.transits = day.transits.slice(0, expectedTransits);
  }

  // ── V-DAY-02：单程通勤 ≤ 90 分钟 ──
  for (const t of day.transits) {
    if (t.durationMinutes > MAX_LEG_MINUTES) {
      violations.push({
        rule: "V-DAY-02",
        action: "model_repair",
        dayIndex: day.dayIndex,
        message: `第 ${day.dayIndex} 天有单程 ${t.durationMinutes} 分钟的通勤，超过 ${MAX_LEG_MINUTES} 分钟`,
      });
      break;
    }
  }

  // ── 重算当日汇总（服务端权威）──
  const activityMinutes = day.activities.reduce((s, a) => s + a.durationMinutes, 0);
  const transitMinutes = day.transits.reduce((s, t) => s + t.durationMinutes, 0);
  day.dailyTotalMinutes = activityMinutes + transitMinutes;

  // ── V-DAY-01：单日总时长 ≤ 600 分钟 ──
  if (day.dailyTotalMinutes > MAX_DAILY_MINUTES) {
    violations.push({
      rule: "V-DAY-01",
      action: "model_repair",
      dayIndex: day.dayIndex,
      message: `第 ${day.dayIndex} 天合计 ${day.dailyTotalMinutes} 分钟，超过 ${MAX_DAILY_MINUTES} 分钟`,
    });
  }
}

export function hasFatal(violations: Violation[]): boolean {
  return violations.some((v) => v.action === "fail");
}

export function needsRepair(violations: Violation[]): boolean {
  return violations.some((v) => v.action === "model_repair");
}
