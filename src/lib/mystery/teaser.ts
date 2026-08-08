import type { DayPlan } from "@/lib/types/trip";

/**
 * 开盒前唯一可见的东西。
 *
 * ★★ 遵循 **Minimum Necessary Reveal**：
 *   **不告诉你是什么，但提前告诉你所有行动所必需的信息。**
 *
 *   可以透露：几点出门、持续多久、步行强度、室内还是室外、
 *             大概花多少钱、要不要空腹、是否受天气影响、强度高不高。
 *   绝不透露：POI 名称、活动名称、可反查的专名、非必要的精确目的地。
 *
 *   只说「有个安排」是坑用户（他没法准备）；说出地名是剧透。
 *   这两者之间那条线，就是这个文件的全部工作。
 *
 * ★ 必须由可核验字段**模板化**生成，模型只允许润色。
 *   让模型自由写，它会顺手把地名写进去（泄底），或者编一个开放时间（撒谎）。
 *
 * ★ 泄漏检查在最后跑，**每一级兜底文案也要过检查** —— 见 safeTeaser。
 */

export interface TeaserFacts {
  /** 几点出门（已含赶路提前量） */
  leaveBy: string;
  durationMinutes: number;
  /** 步行距离；拿不到就是 null，不猜 */
  walkingMeters: number | null;
  /** 室外 true / 室内 false / 判断不了 null */
  outdoor: boolean | null;
  costCents: number;
  emptyStomach: boolean;
  transitInvolved: boolean;
  intensity: "low" | "medium" | "high";
  revealsDayBefore: boolean;
  /**
   * 当天回程的末班车时刻。
   * ★ 这条属于 Minimum Necessary Reveal 里最该说的一类：
   *   它不透露去哪，却直接决定人会不会被扔在路上。
   *   拿不到就是 null —— 「不知道」不能说成「没问题」。
   */
  lastBusAt?: string | null;
}

export interface Secrets {
  name: string;
  address?: string | null;
}

const EARLY_HOUR = 9;

/** 高德类目串 → 室内还是室外。判断不了就返回 null，不硬猜。 */
function inferOutdoor(category: string): boolean | null {
  if (/风景名胜|公园|广场|湖泊|山|海滨|古迹|世界遗产|街区|绿地/.test(category)) return true;
  if (/博物馆|展览|美术馆|图书馆|购物中心|商场|室内|水族馆|影院/.test(category)) return false;
  return null;
}

function inferIntensity(walkingMeters: number | null): TeaserFacts["intensity"] {
  if (walkingMeters == null) return "low";
  if (walkingMeters >= 3000) return "high";
  if (walkingMeters >= 1500) return "medium";
  return "low";
}

/**
 * 从行程里抽出这一项的必要信息。
 * 步行距离取「进入这个活动的那一段接驳」——它才是用户真正要走的路。
 */
export function extractFacts(
  day: DayPlan,
  activity: DayPlan["activities"][number],
  leaveBy: string,
  revealsDayBefore: boolean,
): TeaserFacts {
  const incoming = day.transits.filter((t) => t.toOrder === activity.order);
  const walking = incoming.filter((t) => t.mode === "walking")
    .reduce((sum, t) => sum + t.distanceMeters, 0);
  const transitInvolved = incoming.some((t) => t.mode !== "walking");
  const walkingMeters = incoming.length ? walking : null;

  const outdoor = inferOutdoor(activity.category ?? "");
  const startHour = Number(activity.startTime.split(":")[0]);

  return {
    leaveBy,
    durationMinutes: activity.durationMinutes,
    walkingMeters,
    outdoor,
    costCents: activity.ticketCents,
    // 一大早出门 + 吃的相关 = 空着肚子去
    emptyStomach: startHour < EARLY_HOUR && /餐饮|美食|小吃|市场|早市/.test(activity.category ?? ""),
    transitInvolved,
    intensity: inferIntensity(walkingMeters),
    revealsDayBefore,
  };
}

function durationText(minutes: number): string {
  if (minutes >= 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  }
  return `${minutes} 分钟`;
}

/**
 * 渲染成逐行的行动清单。
 * ★ 全部来自可核验字段，一个地点标识都不含。
 */
export function renderTeaser(f: TeaserFacts): string {
  const lines: string[] = [];
  // ★ 只有「前一晚就揭晓」时才说「明天」。
  //   不能无条件写「今天」—— 用户在列表里会提前几天看到这些 teaser，
  //   对一个两周后的盒子说「今天」是错的。日期由界面上的解锁时间承担。
  if (f.revealsDayBefore) lines.push("明天的盒子：");
  lines.push(`${f.leaveBy} 出门`);

  const place = f.outdoor === true ? "室外" : f.outdoor === false ? "室内" : "";
  lines.push(`${place}约 ${durationText(f.durationMinutes)}`);

  if (f.walkingMeters != null && f.walkingMeters > 0) {
    lines.push(`步行约 ${(f.walkingMeters / 1000).toFixed(1)} km`);
  }
  if (f.transitInvolved) lines.push("会坐一段公共交通");
  if (f.emptyStomach) lines.push("建议空腹");
  lines.push(f.costCents > 0 ? `大约 ¥${Math.round(f.costCents / 100)}` : "不需要门票");

  if (f.intensity === "high") lines.push("有一定体力要求，穿运动鞋");
  else if (f.intensity === "medium") lines.push("穿好走的鞋比较舒服");
  else lines.push("无高强度活动");

  if (f.outdoor === true) lines.push("受天气影响，出发前看一眼预报");
  // ★ 不透露去哪，但决定人会不会被扔在路上
  if (f.lastBusAt) lines.push(`末班车 ${f.lastBusAt}`);

  return lines.join("\n");
}

function secretFragments(secrets: Secrets): string[] {
  const out = new Set<string>();
  const push = (s: string | null | undefined) => {
    const v = (s ?? "").trim();
    if (v.length >= 2) out.add(v);
  };
  push(secrets.name);
  push(secrets.address);
  for (const part of (secrets.name ?? "").split(/[()（）·・\s\-—:：]/)) push(part);
  const name = (secrets.name ?? "").trim();
  for (const len of [4, 3, 2]) if (name.length >= len) push(name.slice(0, len));
  return [...out];
}

/**
 * ★ 泄漏检查：teaser 里出现任何标识串就算泄底。
 *   这是可自动化的硬性不变式 —— 盲盒的全部价值都压在它上面。
 */
export function findLeak(teaser: string, secrets: Secrets): string | null {
  for (const fragment of secretFragments(secrets)) {
    if (teaser.includes(fragment)) return fragment;
  }
  return null;
}

/**
 * 生成并自检，**保证**返回值不含任何标识串。
 *
 * ★ 逐级降解，每一级都要过泄漏检查 —— 包括兜底文案本身。
 *   这一点是被测试逼出来的：原来的兜底写着「留出 X 分钟」，
 *   遇到名字里带「留出」的地点，兜底自己也泄底了。
 *   一个「绝对不泄漏」的承诺，如果最后一级没检查，就是假承诺。
 */
export function safeTeaser(facts: TeaserFacts, secrets: Secrets): string {
  const ladder = [
    renderTeaser(facts),
    // 一级降解：只留出门时间与时长
    `${facts.leaveBy} 出门\n约 ${durationText(facts.durationMinutes)}`,
    // 二级降解：只剩出门时间
    facts.leaveBy,
  ];

  for (const candidate of ladder) {
    if (!findLeak(candidate, secrets)) return candidate;
  }

  console.warn("[m48] teaser 各级文案均命中标识串，退回符号形式");
  return "🎁";
}
