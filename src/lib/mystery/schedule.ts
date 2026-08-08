import { scoreFit } from "@/lib/experience/fit";
import type { Experience, ExperienceDomain } from "@/lib/experience/types";
import type { TravelerDNA } from "@/lib/profile/dna";
import type { DayPlan, TripPlan } from "@/lib/types/trip";
import { encodeRef, type BoxRef } from "./types";

/**
 * 从一份已验证的 TripPlan 生成开盒时刻表。
 *
 * ★ Personal Fit 决定「先开哪个」—— 但有一条物理约束压在它上面：
 *   **盒子必须按时间线开**，因为你没法在第一天开第三天的盒（人还没到）。
 *
 *   所以 Fit 实际控制的是：
 *     ① 每天哪一项是「主盒」（当天 Fit 最高，拿最好的 teaser 和 B 方案）
 *     ② 整趟的「首盒是不是最强」—— 这一条我们**测量并报告**，不假装能保证，
 *        因为活动落在哪一天是生成管线排的，而本轮不改管线（见 §一）。
 *        真要保证，得在生成时就把最高 Fit 的体验要求排到第一天。
 */

/** 开盒提前量：正好在开始时刻揭晓，人根本赶不到。 */
const LEAD_MINUTES = { normal: 60, early: 90 } as const;
/** 早于这个点开始的活动算「得早起」，提前量更长。 */
const EARLY_START_HOUR = 9;

/** 高德类目串 → 体验领域。只影响开盒排序，不影响行程正确性。 */
function inferDomain(category: string): ExperienceDomain {
  const c = category ?? "";
  if (/餐饮|美食|小吃|market|市场|农贸/.test(c)) return "food";
  if (/风景名胜|自然|公园|山|湖|户外/.test(c)) return "outdoor";
  if (/交通设施|车站|机场|港口/.test(c)) return "rail";
  if (/科教文化|博物馆|纪念馆|展览/.test(c)) return "local_life";
  if (/购物/.test(c)) return "food";
  return "local_life";
}

/**
 * 把 TripPlan 里的活动适配成 Experience，以便复用 `scoreFit`。
 *
 * ★ 诚实说明：POI 派生的活动**没有稀缺度数据** —— 12306 能算车型频次，
 *   高德的景点算不出。所以 `value` 全部为 0，`rarityAffinity` 这一项对它们恒为 0。
 *   这不是 bug，是我们确实不知道；宁可这一维不参与，也不编一个稀缺度出来。
 *   排序因此主要由兴趣匹配、新鲜度、偏移与代价决定 —— 对开盒排序足够。
 */
function activityToExperience(day: DayPlan, activity: DayPlan["activities"][number]): Experience {
  return {
    id: `activity:${day.dayIndex}:${activity.order}`,
    domain: inferDomain(activity.category),
    title: activity.name,
    modality: activity.category || "",
    window: { kind: "always" },
    facts: {
      建议时长小时: Number((activity.durationMinutes / 60).toFixed(1)),
      ...(activity.ticketCents ? { 门票元: Math.round(activity.ticketCents / 100) } : {}),
    },
    anchors: [activity.location],
    value: { rarity: 0, uniqueness: 0, seasonality: 0, timeScarcity: 0, score: 0 },
    trust: {
      source: "amap",
      confidence: 0.85,
      fetchedAt: new Date().toISOString(),
      sponsored: false,
    },
  };
}

function clockToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

/** `unlockAt` = 活动开始 − 提前量，落在活动当天。 */
function unlockAtFor(date: string, startTime: string): string {
  const startMin = clockToMinutes(startTime);
  const lead = startMin < EARLY_START_HOUR * 60 ? LEAD_MINUTES.early : LEAD_MINUTES.normal;
  const unlockMin = startMin - lead;
  // 提前量跨到前一天就钉在前一晚 21:00 —— 让他有时间准备（早起、带东西）
  if (unlockMin < 0) {
    const prev = new Date(`${date}T00:00:00+08:00`);
    prev.setDate(prev.getDate() - 1);
    return `${prev.toISOString().slice(0, 10)}T21:00:00+08:00`;
  }
  const hh = String(Math.floor(unlockMin / 60)).padStart(2, "0");
  const mm = String(unlockMin % 60).padStart(2, "0");
  return `${date}T${hh}:${mm}:00+08:00`;
}

/**
 * 盒子分级。
 *
 * ★ **不是每个活动都该是盒子。**
 *   11:00 开盒、12:30 开盒、14:00 开盒、15:30 又开盒 —— 那是从惊喜变任务。
 *   理想是一天 2–4 次**有意义的** Reveal，而不是把行程里每个数据库对象都开一遍。
 *
 *   main  一天 1–2 个，真正值得制造「卧槽，原来下午去这里」的核心体验
 *   side  可选，折叠着问一句「附近还有个挺适合你的，要开吗？」
 *
 *   「应急盒」不是单独一行 —— 它就是每个盒预置的 B 方案，
 *   只在天气突变、闭馆或用户说「换一个」时才浮出来。
 */
export type BoxTier = "main" | "side";

/** 一天最多几个主盒。超过就变成小盒，否则 Reveal 会通胀成任务清单。 */
const MAX_MAIN_PER_DAY = 2;

export interface PlannedBox {
  seq: number;
  dayIndex: number;
  unlockAt: string;
  primaryRef: BoxRef;
  fitScore: number;
  tier: BoxTier;
  /** 当天 Fit 最高的那个 */
  isDayHeadline: boolean;
  /** 给 teaser 生成用，不写库 */
  experience: Experience;
  startTime: string;
}

export interface ScheduleResult {
  boxes: PlannedBox[];
  /**
   * ★ 首盒是不是全程 Fit 最高。
   *   为 false 说明这趟的最强体验被排在了后面 —— 盲盒的信任极其脆弱，
   *   首盒开出哑弹用户就会掏手机把后面全查了。调用方应据此警告或重排生成。
   */
  headlineIsFirst: boolean;
  /** 全程最高 Fit，用于「每天至少一个主盒达到主盒水平」的检查 */
  maxFit: number;
}

export function buildSchedule(plan: TripPlan, dna: TravelerDNA): ScheduleResult {
  const routeAnchors = plan.citySegments.map((s) => ({
    name: s.cityName,
    location: s.location,
  }));

  // ① 逐个活动算 Fit
  const scored: Omit<PlannedBox, "seq" | "isDayHeadline" | "tier">[] = [];
  for (const day of plan.days) {
    for (const activity of day.activities) {
      const experience = activityToExperience(day, activity);
      const fit = scoreFit(experience, dna, { routeAnchors });
      scored.push({
        dayIndex: day.dayIndex,
        unlockAt: unlockAtFor(day.date, activity.startTime),
        primaryRef: { kind: "activity", dayIndex: day.dayIndex, order: activity.order },
        fitScore: fit.score,
        experience,
        startTime: activity.startTime,
      });
    }
  }

  if (!scored.length) return { boxes: [], headlineIsFirst: true, maxFit: 0 };

  // ② 盒子按时间线排 —— 这是物理约束，Fit 不能推翻它
  scored.sort((a, b) => (a.unlockAt < b.unlockAt ? -1 : a.unlockAt > b.unlockAt ? 1 : 0));

  // ③ 分级：每天按 Fit 取前 MAX_MAIN_PER_DAY 个当主盒，其余是小盒
  //    ★ 这一步决定了一天有几次「有意义的 Reveal」，不能让它通胀
  const mainRefs = new Set<string>();
  const headlineRefs = new Set<string>();
  const byDay = new Map<number, typeof scored>();
  for (const s of scored) {
    if (!byDay.has(s.dayIndex)) byDay.set(s.dayIndex, []);
    byDay.get(s.dayIndex)!.push(s);
  }
  for (const [, items] of byDay) {
    const ranked = [...items].sort((a, b) => b.fitScore - a.fitScore);
    ranked.slice(0, MAX_MAIN_PER_DAY).forEach((s) => mainRefs.add(encodeRef(s.primaryRef)));
    if (ranked[0]) headlineRefs.add(encodeRef(ranked[0].primaryRef));
  }

  const boxes: PlannedBox[] = scored.map((s, i) => {
    const key = encodeRef(s.primaryRef);
    return {
      ...s,
      seq: i + 1,
      tier: mainRefs.has(key) ? "main" : "side",
      isDayHeadline: headlineRefs.has(key),
    };
  });

  const maxFit = Math.max(...boxes.map((b) => b.fitScore));
  return { boxes, headlineIsFirst: boxes[0].fitScore === maxFit, maxFit };
}

export { encodeRef };
