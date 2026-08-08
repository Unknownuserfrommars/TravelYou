import { z } from "zod";
import { zBudgetMode, zGroupType, zIntercityMode, zPace } from "@/lib/types/trip";

/**
 * Traveler DNA —— 用户的旅行画像。
 *
 * 设计要点：
 * 1. **每条都要有出处。** 画像里的每个字段都必须能指回用户真的说过的一句话。
 *    没有出处的推断不写入——那会让画像悄悄漂移，用户还看不见原因。
 * 2. **只做预填，不做覆盖。** 画像填进表单后用户仍可改；表单才是最终事实。
 * 3. **偏好用 0–1 权重而不是布尔标签。** 「有点喜欢历史」和「非历史不看」
 *    对排序的影响完全不同，二值化会把这个信息丢掉。
 */

export const DNA_VERSION = 1;

/** 与表单的兴趣标签保持一致，便于双向映射。 */
export const INTEREST_KEYS = [
  "历史", "人文", "自然", "美食", "购物", "摄影", "亲子", "夜生活",
] as const;

const zWeight = z.number().min(0).max(1);

/** 行为倾向：影响排程强度与交通选择，不直接决定去哪。 */
export const zBehavior = z.object({
  /** 越高越躲人多的地方 */
  crowdAvoidance: zWeight.optional(),
  /** 越高越能接受换乘/绕路 */
  transferTolerance: zWeight.optional(),
  /** 越高越看重舒适度 */
  comfortNeed: zWeight.optional(),
  /** 越高越愿意为特别体验绕远 */
  detourTolerance: zWeight.optional(),
});

/**
 * P1 硬需求。违反它比方案不够好严重得多，
 * 所以这些不是权重，是布尔约束——宁可给不出方案，也不能悄悄违反。
 */
export const zHardConstraints = z.object({
  /** 明确不坐的交通方式，例如 ["flight"] */
  avoidModes: z.array(zIntercityMode).default([]),
  /** 必须去的地方（自由文本，交给模型在排程时保证） */
  mustVisit: z.array(z.string().max(40)).default([]),
  /** 明确不去的城市 */
  avoidCities: z.array(z.string().max(30)).default([]),
});

/** 表单预填值。只是建议，用户随时可改。 */
export const zFormDefaults = z.object({
  pace: zPace.optional(),
  budgetMode: zBudgetMode.optional(),
  groupType: zGroupType.optional(),
});

/** 每条画像内容的出处：用户的原话。 */
export const zEvidence = z.object({
  field: z.string(),
  quote: z.string().max(200),
  at: z.string(),
});

export const zTravelerDNA = z.object({
  version: z.literal(DNA_VERSION),
  /** 兴趣权重 0–1，键取自 INTEREST_KEYS */
  interests: z.record(z.string(), zWeight).default({}),
  behavior: zBehavior.default({}),
  constraints: zHardConstraints.default({ avoidModes: [], mustVisit: [], avoidCities: [] }),
  defaults: zFormDefaults.default({}),
  /** 一句话总结，展示给用户看「AI 怎么理解我」 */
  summary: z.string().max(300).default(""),
  evidence: z.array(zEvidence).default([]),
  updatedAt: z.string(),
});

export type TravelerDNA = z.infer<typeof zTravelerDNA>;
export type Behavior = z.infer<typeof zBehavior>;
export type HardConstraints = z.infer<typeof zHardConstraints>;

export function emptyDNA(now: string): TravelerDNA {
  return {
    version: DNA_VERSION,
    interests: {},
    behavior: {},
    constraints: { avoidModes: [], mustVisit: [], avoidCities: [] },
    defaults: {},
    summary: "",
    evidence: [],
    updatedAt: now,
  };
}

/** 模型每轮返回的增量。字段全部可选——没聊到的就不该动。 */
export const zDNAPatch = z.object({
  interests: z.record(z.string(), zWeight).optional(),
  behavior: zBehavior.optional(),
  constraints: zHardConstraints.partial().optional(),
  defaults: zFormDefaults.optional(),
  summary: z.string().max(300).optional(),
  /** ★ 每个改动都要给出用户原话，否则不予采纳 */
  evidence: z.array(z.object({
    field: z.string(),
    quote: z.string().max(200),
  })).default([]),
});

export type DNAPatch = z.infer<typeof zDNAPatch>;

/** 把权重高于阈值的兴趣转成表单用的标签数组，按权重降序。 */
export function interestsToTags(interests: Record<string, number>, threshold = 0.5): string[] {
  return Object.entries(interests)
    .filter(([key, w]) => w >= threshold && (INTEREST_KEYS as readonly string[]).includes(key))
    .sort((a, b) => b[1] - a[1])
    .map(([key]) => key);
}

/** 画像是否还是空的（用于判断要不要引导用户去聊一次）。 */
export function isDNAEmpty(dna: TravelerDNA): boolean {
  return Object.keys(dna.interests).length === 0
    && Object.keys(dna.behavior).length === 0
    && !dna.constraints.avoidModes.length
    && !dna.constraints.mustVisit.length
    && !dna.defaults.pace && !dna.defaults.budgetMode && !dna.defaults.groupType;
}
