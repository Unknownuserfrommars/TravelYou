import { z } from "zod";
import { zBudgetMode, zGroupType, zIntercityMode, zPace } from "@/lib/types/trip";
import { zExperienceDomain } from "@/lib/experience/types";

/**
 * Traveler DNA —— 用户的旅行基因。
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

/** 从对话提取的本次行程草稿；所有字段都只是可修改的表单预填值。 */
export const zTripDraft = z.object({
  originCity: z.string().max(30).optional(),
  returnCity: z.string().max(30).optional(),
  destinations: z.array(z.string().max(30)).min(1).max(10).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).optional(),
  budgetYuan: z.number().int().positive().optional(),
  travelers: z.object({
    count: z.number().int().min(1).max(20).optional(),
    adults: z.number().int().min(0).max(20).optional(),
    children: z.number().int().min(0).max(20).optional(),
    elderly: z.number().int().min(0).max(20).optional(),
  }).optional(),
  specialRequirements: z.string().max(200).optional(),
});

/**
 * 执念 —— 比「兴趣」更强的东西。
 *
 * ★ 兴趣决定「愿不愿意顺路看看」，执念决定「愿不愿意为它专门改路线」。
 *   这是「发现你自己都不知道会喜欢的东西」能不能成立的关键：
 *   一个铁道迷会为一趟绿皮车绕道 300 公里，普通游客不会。
 */
export const zObsession = z.object({
  /** 对「稀有 / 别人不去」的偏好。高 = 越冷门越来劲 */
  rarityPreference: zWeight.optional(),
  /** 执念强度：0.3 有点喜欢，0.9 非这个不可 */
  intensity: zWeight.optional(),
  /** 愿意为一个体验绕多远（米）。没说就用人群默认值 */
  maxDetourMeters: z.number().int().min(0).max(2_000_000).optional(),
});

/**
 * 已体验清单 —— **负面清单**。
 *
 * ★ 「你从未体验过」是一条推荐理由，没有这份清单就给不出来。
 *   两个来源：访谈里说过的（要有出处），以及在卡片上点「已经去过」的（用户直接行为，
 *   不经模型抽取，因此不需要出处校验，见 store.ts 的 markExperienced）。
 */
export const zExperiencedItem = z.object({
  /** 体验 id，或用户自己的描述（如「青藏铁路」） */
  ref: z.string().max(80),
  at: z.string(),
});

/** 每条画像内容的出处：用户的原话。 */
export const zEvidence = z.object({
  field: z.string(),
  quote: z.string().max(200),
  at: z.string(),
});

/**
 * ★ 新增字段全部带 `.default()`，所以 version 保持 1 —— 库里已有的画像仍能解析，
 *   不会因为加字段把用户攒的画像整份丢掉（loadDNA 解析失败会退回空画像）。
 */
export const zTravelerDNA = z.object({
  version: z.literal(DNA_VERSION),
  /** 兴趣权重 0–1，键取自 INTEREST_KEYS */
  interests: z.record(z.string(), zWeight).default({}),
  /** 体验领域权重 0–1，键取自 ExperienceDomain。驱动 Personal Fit 的兴趣匹配项 */
  domains: z.partialRecord(zExperienceDomain, zWeight).default({}),
  behavior: zBehavior.default({}),
  obsession: zObsession.default({}),
  /** 已经体验过的东西 —— 新鲜度打分要用 */
  experienced: z.array(zExperiencedItem).default([]),
  constraints: zHardConstraints.default({ avoidModes: [], mustVisit: [], avoidCities: [] }),
  defaults: zFormDefaults.default({}),
  tripDraft: zTripDraft.default({}),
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
    domains: {},
    behavior: {},
    obsession: {},
    experienced: [],
    constraints: { avoidModes: [], mustVisit: [], avoidCities: [] },
    defaults: {},
    tripDraft: {},
    summary: "",
    evidence: [],
    updatedAt: now,
  };
}

/** 模型每轮返回的增量。字段全部可选——没聊到的就不该动。 */
export const zDNAPatch = z.object({
  interests: z.record(z.string(), zWeight).optional(),
  domains: z.partialRecord(zExperienceDomain, zWeight).optional(),
  behavior: zBehavior.optional(),
  obsession: zObsession.optional(),
  /** 访谈里说「我坐过青藏铁路」；同样要有出处 */
  experienced: z.array(z.string().max(80)).optional(),
  constraints: zHardConstraints.partial().optional(),
  defaults: zFormDefaults.optional(),
  tripDraft: zTripDraft.partial().optional(),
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
    && Object.keys(dna.domains).length === 0
    && Object.keys(dna.behavior).length === 0
    && Object.keys(dna.obsession).length === 0
    && dna.experienced.length === 0
    && !dna.constraints.avoidModes.length
    && !dna.constraints.mustVisit.length
    && !dna.defaults.pace && !dna.defaults.budgetMode && !dna.defaults.groupType
    && Object.keys(dna.tripDraft).length === 0;
}

/** 这个体验是否已经体验过（新鲜度打分用）。 */
export function hasExperienced(dna: TravelerDNA, experienceId: string, title: string): boolean {
  return dna.experienced.some((e) => {
    if (e.ref === experienceId) return true;
    // 访谈里是自由文本（「青藏铁路」），跟标题做双向包含匹配
    const ref = e.ref.trim();
    return ref.length >= 2 && (title.includes(ref) || ref.includes(title));
  });
}
