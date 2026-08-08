import {
  haversine, estimateRailMinutes, estimateTransitCostCents, pickCityMode, pickRailMode,
} from "@/lib/geo";
import { estimateIntercityPrice } from "@/lib/providers/pricing/estimate";
import { hasExperienced, type TravelerDNA } from "@/lib/profile/dna";
import { DOMAIN_LABEL, type Experience, type ExperienceDomain } from "./types";
import type { RouteDeviation } from "./route-deviation";

/**
 * ② Personal Fit —— 这个体验对**这个人**有多值得。
 *
 * ★ 与 Experience Value 分开算，是因为 Value 与用户无关（可整库缓存），
 *   Fit 每个用户一份。合在一起就没法缓存了。
 *
 * ★ **最终排序必须是 Value × Fit，绝不能只按其中一个排。**
 *   只按 Value 排 → 推出一堆「没人去是因为不值得去」的东西；
 *   只按 Fit 排 → 推出一堆他早就知道的热门货，那就退回成普通推荐系统了。
 *
 * ★ 每一个分项都必须能指回 **DNA 里一条有出处的偏好** 或 **一条可核验的事实**。
 *   指不到出处的理由不允许出现——理由是算出来的，不是模型写的文案。
 */

export type FitGrounding =
  | { kind: "dna"; field: string; quote: string }
  | { kind: "fact"; key: string; value: string | number };

export interface FitReason {
  dimension: string;
  text: string;
  grounding: FitGrounding;
}

export interface FitBreakdown {
  /** 0–1：这个领域对他有多对味 */
  interestMatch: number;
  /** 0–1：他没体验过的程度（1 = 全新） */
  novelty: number;
  /** 0–1：稀缺度 × 他对稀缺的偏好 */
  rarityAffinity: number;
  /** 0–1：能顺带解锁多少邻近体验 */
  comboValue: number;
  /** 为它要偏离路线多远（米） */
  detourMeters: number;
  /** 为它要多花多少时间（分钟，往返接驳 + 体验本身） */
  extraMinutes: number;
  /** 为它要多花多少钱（分） */
  extraCents: number;
}

export interface PersonalFit {
  /** 0–100 */
  score: number;
  breakdown: FitBreakdown;
  reasons: FitReason[];
}

export interface RankedExperience {
  experience: Experience;
  fit: PersonalFit;
  /** ★ Value × Fit。展示与排序都用它 */
  finalScore: number;
}

export interface FitContext {
  routeAnchors: { name: string; location: { lng: number; lat: number } }[];
  /** Live route distance/time keyed by experience id. */
  routeDeviations?: ReadonlyMap<string, RouteDeviation>;
  /** 其余候选，用来算组合价值 */
  pool?: Experience[];
}

const WEIGHTS = {
  interestMatch: 0.4,
  novelty: 0.2,
  rarityAffinity: 0.25,
  comboValue: 0.15,
  detourPenalty: 0.35,
  costPenalty: 0.15,
} as const;

/** 没说愿意绕多远时的默认值。 */
const DEFAULT_MAX_DETOUR_METERS = 150_000;
/** 组合价值：多近算「顺带能解锁」。 */
const COMBO_RADIUS_METERS = 60_000;
/** 超过这个距离就不该按市内交通计价了。 */
const INTERCITY_SCALE_METERS = 80_000;
/** 时间惩罚的参照：超过这个时长就算「很占时间」。 */
const TIME_PENALTY_REFERENCE_MINUTES = 12 * 60;
/** 金钱惩罚的参照。 */
const COST_PENALTY_REFERENCE_CENTS = 100_000;

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

/** 在 DNA 出处里找某个字段的原话，用于把理由锚回用户自己说过的话。 */
function quoteFor(dna: TravelerDNA, field: string): string | null {
  return dna.evidence.find((e) => e.field === field)?.quote ?? null;
}

/**
 * 领域兴趣。
 *
 * ★ 冷启动要区分「他说了不喜欢」和「他还没说过」：
 *   画像全空的新用户如果所有领域都判 0，那什么都推不出来。
 *   所以——完全没表达过任何领域偏好 → 一律中性 0.5；
 *   表达过一些但没提到这个 → 弱负信号 0.25，而不是 0。
 */
function interestMatchOf(dna: TravelerDNA, domain: ExperienceDomain): number {
  const explicit = dna.domains[domain];
  if (explicit != null) return explicit;

  // ★ 兼容老的兴趣标签。访谈可能把「早上去菜市场吃东西」记成 interests.美食
  //   而不是 domains.food —— 两套字段各记各的，Fit 只看 domains，
  //   结果吃货的美食体验只拿到 9 分。这里把能安全对应的补上。
  //   只映射语义几乎重合的两个；「历史」故意不映射 ——
  //   喜欢历史不等于喜欢博物馆，硬套会重演我们自己反对的那种误判。
  const legacy = LEGACY_INTEREST_DOMAIN[domain];
  if (legacy && dna.interests[legacy] != null) return dna.interests[legacy];

  return Object.keys(dna.domains).length === 0 ? 0.5 : 0.25;
}

/** 领域 → 老兴趣标签。只放语义重合到不会出错的。 */
const LEGACY_INTEREST_DOMAIN: Partial<Record<ExperienceDomain, string>> = {
  food: "美食",
  photo: "摄影",
};

/** 到既有路线的最短距离。 */
function detourMetersOf(exp: Experience, ctx: FitContext): number {
  const routed = ctx.routeDeviations?.get(exp.id)?.distanceMeters;
  if (routed != null) return Math.max(0, Math.round(routed));
  if (!exp.anchors.length || !ctx.routeAnchors.length) return 0;
  let min = Infinity;
  for (const a of exp.anchors) {
    for (const r of ctx.routeAnchors) {
      min = Math.min(min, haversine(r.location, a));
    }
  }
  return Number.isFinite(min) ? Math.round(min) : 0;
}

/** 附近还有多少别的体验 —— 这是「图」的性质，故称 Experience Graph。 */
function comboValueOf(exp: Experience, pool: Experience[]): number {
  if (!exp.anchors.length || pool.length <= 1) return 0;
  let near = 0;
  for (const other of pool) {
    if (other.id === exp.id || !other.anchors.length) continue;
    const close = other.anchors.some((oa) => exp.anchors.some(
      (ea) => haversine(ea, oa) <= COMBO_RADIUS_METERS,
    ));
    if (close) near++;
  }
  // 3 个以上就算「一片能连起来的区域」
  return clamp01(near / 3);
}

/** 估价可能是区间，卡片上只展示一个数，取中值。 */
function midCents(amount: { kind: "exact"; cents: number } | { kind: "range"; minCents: number; maxCents: number }): number {
  return amount.kind === "exact"
    ? amount.cents
    : Math.round((amount.minCents + amount.maxCents) / 2);
}

function numericFact(exp: Experience, key: string): number | null {
  const v = exp.facts[key];
  return typeof v === "number" ? v : null;
}

export function scoreFit(
  exp: Experience,
  dna: TravelerDNA,
  ctx: FitContext,
): PersonalFit {
  const reasons: FitReason[] = [];

  // ── 兴趣匹配 ──
  const interestMatch = interestMatchOf(dna, exp.domain);
  const domainQuote = quoteFor(dna, `domains.${exp.domain}`);
  if (interestMatch >= 0.6 && domainQuote) {
    reasons.push({
      dimension: "兴趣匹配",
      text: `你对${DOMAIN_LABEL[exp.domain]}类体验的兴趣很高`,
      grounding: { kind: "dna", field: `domains.${exp.domain}`, quote: domainQuote },
    });
  }

  // ── 新鲜度 ──
  const seen = hasExperienced(dna, exp.id, exp.title);
  const novelty = seen ? 0 : 1;
  if (!seen && dna.experienced.length > 0) {
    // ★ 只有在他确实告诉过我们「去过什么」时，「你从未体验过」才是有分量的一句话。
    //   清单为空时说这句等于什么都没说。
    reasons.push({
      dimension: "个人新鲜度",
      text: "你从未体验过",
      grounding: { kind: "fact", key: "已体验清单", value: `${dna.experienced.length} 条记录中无此项` },
    });
  }

  // ── 稀缺偏好 ──
  const rarityPref = dna.obsession.rarityPreference ?? 0.5;
  const rarityAffinity = clamp01(exp.value.rarity * rarityPref);
  const rarityQuote = quoteFor(dna, "obsession.rarityPreference");
  if (rarityAffinity >= 0.5 && rarityQuote) {
    reasons.push({
      dimension: "稀缺偏好",
      text: "你明确偏好别人不去的东西，而这个确实罕见",
      grounding: { kind: "dna", field: "obsession.rarityPreference", quote: rarityQuote },
    });
  }

  // ── 成本三项 ──
  const detourMeters = detourMetersOf(exp, ctx);
  const maxDetour = dna.obsession.maxDetourMeters ?? DEFAULT_MAX_DETOUR_METERS;
  const detourPenalty = clamp01(detourMeters / Math.max(1, maxDetour));

  // 优先用路径服务返回的接驳时间；拿不到时才用铁路系数保守估算。
  const routedMinutes = ctx.routeDeviations?.get(exp.id)?.durationMinutes;
  // A rail experience's own duration already is the branch journey. Adding a
  // driving access duration would count the same Shanghai→Kunshan leg twice.
  const accessMinutes = exp.domain === "rail" ? 0
    : routedMinutes != null ? routedMinutes
      : detourMeters > 0 ? estimateRailMinutes(detourMeters) : 0;
  const ownMinutes = numericFact(exp, "历时分钟")
    ?? (numericFact(exp, "历时小时") != null
      ? Math.round((numericFact(exp, "历时小时") as number) * 60)
      : (numericFact(exp, "建议时长小时") ?? 0) * 60);
  const extraMinutes = Math.round(accessMinutes + ownMinutes);

  // 单人成本：卡片上展示的是「为它多花多少」，人数由行程层另算。
  //
  // ★ 必须按距离切换计价方式。原先一律走市内交通计价，
  //   于是「绕 374 公里去霞浦」被按打车算成 ¥1176 —— 没人会打车去 374 公里外，
  //   那是坐火车。城际距离用铁路估价，否则远处的体验会被凭空罚死。
  const accessCents = exp.domain === "rail" || detourMeters <= 0 ? 0
    : detourMeters >= INTERCITY_SCALE_METERS
      // 城际估价返回的是区间，取中值用于展示
      ? midCents(estimateIntercityPrice(pickRailMode(detourMeters), detourMeters, 1))
      : estimateTransitCostCents(pickCityMode(detourMeters, "balanced"), detourMeters, 1);
  const ticketYuan = numericFact(exp, "最低票价元");
  const extraCents = Math.round(accessCents + (ticketYuan != null ? ticketYuan * 100 : 0));

  const timePenalty = clamp01(extraMinutes / TIME_PENALTY_REFERENCE_MINUTES);
  const moneyPenalty = clamp01(extraCents / COST_PENALTY_REFERENCE_CENTS);
  const costPenalty = (timePenalty + moneyPenalty) / 2;

  if (detourMeters <= maxDetour * 0.3) {
    reasons.push({
      dimension: "路线偏移",
      text: `与你已有路线只差 ${Math.round(detourMeters / 1000)} 公里`,
      grounding: { kind: "fact", key: "偏移公里", value: Math.round(detourMeters / 1000) },
    });
  }

  // ── 组合价值 ──
  const comboValue = comboValueOf(exp, ctx.pool ?? []);

  /**
   * ★ 怕折腾的人，同样的绕路与耗时要罚得更重。
   *
   *   这两个系数是「学习」真正生效的地方：盲盒里用户点了「太折腾」，
   *   我们把 detourTolerance 调低、comfortNeed 调高 —— 如果这里不读它们，
   *   那个学习就是空转的（写进画像但不影响任何排序）。
   *   0.5 为中性，系数落在 0.5–1.5。
   */
  const detourFactor = 1 + (0.5 - (dna.behavior.detourTolerance ?? 0.5));
  const effortFactor = 1 + ((dna.behavior.comfortNeed ?? 0.5) - 0.5);

  const gain = interestMatch * WEIGHTS.interestMatch
    + novelty * WEIGHTS.novelty
    + rarityAffinity * WEIGHTS.rarityAffinity
    + comboValue * WEIGHTS.comboValue;
  const loss = detourPenalty * detourFactor * WEIGHTS.detourPenalty
    + costPenalty * effortFactor * WEIGHTS.costPenalty;

  const score = Math.round(100 * clamp01(gain - loss));

  return {
    score,
    breakdown: {
      interestMatch, novelty, rarityAffinity, comboValue,
      detourMeters, extraMinutes, extraCents,
    },
    reasons,
  };
}

/**
 * 对一批体验按「对这个人值不值得」排序。
 *
 * ★ finalScore = Value × Fit。这个乘法是刻意的：
 *   任一项接近 0，整体就该接近 0 —— 再稀缺的东西，他不感兴趣也没用；
 *   再对味的东西，人尽皆知也算不上「发现」。
 */
export function rankForUser(
  experiences: Experience[],
  dna: TravelerDNA,
  ctx: FitContext,
): RankedExperience[] {
  const pool = ctx.pool ?? experiences;
  return experiences
    .map((experience) => {
      const fit = scoreFit(experience, dna, { ...ctx, pool });
      return {
        experience,
        fit,
        finalScore: Math.round((experience.value.score / 100) * fit.score),
      };
    })
    .sort((a, b) => b.finalScore - a.finalScore);
}
