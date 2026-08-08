import { z } from "zod";
import { zGeoPoint } from "@/lib/types/trip";

/**
 * Experience —— 系统的核心数据对象。
 *
 * ★ POI 是「有什么地方」，Experience 是「什么时候、以什么方式、为什么值得**你**去」。
 *   高德/携程/大众点评 都在描述地点；但真正让人愿意改变路线的东西经常不是地点：
 *   一趟即将停运的绿皮车、只在某季成立的线路、10 点以后就没有的早市、
 *   二次元作品里的一组取景地。这些用 POI 模型根本表达不了。
 *
 * ★ 因此 window（什么时候）与 modality（以什么方式）是一等字段，不是备注。
 *
 * ★ 路线不是核心数据。路线是若干高价值 Experience 被交通网络连接后的**结果**。
 */

export const zExperienceDomain = z.enum([
  "rail",       // 车次本身即体验
  "food",       // 早市、限时供应
  "anime",      // 圣地巡礼、取景地组合
  "photo",      // 特定季节/时刻/机位
  "festival",   // 节庆
  "show",       // 演出、比赛、展览
  "outdoor",    // 徒步、缆车、轮渡
  "local_life", // 只有当地才成立的生活方式
]);

/**
 * 什么时候 —— POI 产品完全没有这一维。
 *
 * ★ 探针实测：高德 `biz_ext.open_time` 覆盖率按类目差别很大
 *   （餐饮/市场 ≈100%，景点/博物馆 ≈40%）。
 *   所以拿不到就用 `always`，**绝不让模型猜一个时段填进来**——
 *   一旦这里出现编造值，整个「可核验」的主张就塌了。
 */
export const zExperienceWindow = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("always") }),
  z.object({
    kind: z.literal("daily"),
    from: z.string(), to: z.string(),
    note: z.string().optional(),
  }),
  z.object({
    kind: z.literal("seasonal"),
    months: z.array(z.number().int().min(1).max(12)).min(1),
    note: z.string().optional(),
  }),
  z.object({
    kind: z.literal("dated"),
    dates: z.array(z.string()).min(1),
    note: z.string().optional(),
  }),
  z.object({
    kind: z.literal("ending"),
    endsAt: z.string(),
    note: z.string().optional(),
  }),
]);

/**
 * 可信度 / 时效性 / 来源 / 商业关系。
 *
 * ★ `sponsored` 是**必填**，这是有意的：我们不宣称「我们的数据很干净」，
 *   我们强制披露。一个必须填的字段意味着赞助内容无法被静默洗白。
 *   校验层会因为它缺失而直接失败（见 tests）。
 */
export const zExperienceTrust = z.object({
  source: z.enum(["12306", "amap", "official", "ugc", "ai_inferred", "curated"]),
  /** 0–1。UGC 与 ai_inferred 应显著低于官方数据源 */
  confidence: z.number().min(0).max(1),
  fetchedAt: z.string(),
  sponsored: z.boolean(),
});

/**
 * ① Experience Value —— 这个体验**本身**有多值得，与用户无关。
 *
 * ★ 与用户无关意味着可以整库预计算并缓存，这是将来扩到多领域的前提。
 */
export const zExperienceValue = z.object({
  /** 稀缺性：同类里有多罕见 */
  rarity: z.number().min(0).max(1),
  /** 独特性：换个地方能不能有同样的体验 */
  uniqueness: z.number().min(0).max(1),
  /** 季节性：是否只在特定时间成立 */
  seasonality: z.number().min(0).max(1),
  /**
   * 时间稀缺度：**以后还能不能体验**。
   * ★ 最被低估的一条，也是任何 POI 产品都不建模的东西——
   *   高德不会告诉你「这趟车明年就停运了」。
   */
  timeScarcity: z.number().min(0).max(1),
  /** 0–100 综合分，展示用 */
  score: z.number().min(0).max(100),
});

export const zExperience = z.object({
  id: z.string(),
  domain: zExperienceDomain,
  title: z.string(),
  /** 以什么方式：座席 / 机位 / 区段 / 点法 */
  modality: z.string(),
  window: zExperienceWindow,
  /**
   * 只放**可核验的客观事实**（车次号、时长、营业时间、里程）。
   * 拿不到的字段就不要出现，不要用模型猜的值冒充事实。
   */
  facts: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
  /** 空间锚点，用于计算与既有路线的偏移 */
  anchors: z.array(zGeoPoint).default([]),
  value: zExperienceValue,
  trust: zExperienceTrust,
});

export type ExperienceDomain = z.infer<typeof zExperienceDomain>;

/** 给用户看的领域名。别把 "rail" 直接印在卡片上。 */
export const DOMAIN_LABEL: Record<ExperienceDomain, string> = {
  rail: "铁道",
  food: "吃的",
  anime: "二次元",
  photo: "摄影",
  festival: "节庆",
  show: "演出",
  outdoor: "户外",
  local_life: "在地生活",
};
export type ExperienceWindow = z.infer<typeof zExperienceWindow>;
export type ExperienceTrust = z.infer<typeof zExperienceTrust>;
export type ExperienceValue = z.infer<typeof zExperienceValue>;
export type Experience = z.infer<typeof zExperience>;

// ─────────────────────────────────────────────────────────────
// 体验源注册表
// ─────────────────────────────────────────────────────────────

/**
 * 结构照抄 `src/lib/pipeline/intercity/` 已验证的模式：
 * 各源各自产候选，最后统一打分排序；加一个新源 = 加一个文件 + 注册。
 * 不用级联——级联会停在第一个「够用」的源上而错过更好的。
 */
export interface ExperienceSourceContext {
  /** 用户已定的路线锚点，用来算「为它要偏离多少」 */
  routeAnchors: { name: string; location: { lng: number; lat: number } }[];
  /** 出行日期，影响季节性与可得性判断 */
  date: string;
  /** 只找这些领域；留空表示全部 */
  domains?: ExperienceDomain[];
  limit: number;
}

export interface ExperienceSourceResult {
  experiences: Experience[];
}

export interface ExperienceSource {
  name: string;
  description: string;
  /**
   * 这个源可能产出哪些领域。
   * ★ 照 `RouteStrategy.produces` 的做法：用来在**发请求之前**跳过用不上的源，
   *   声明式而不是在 applies 里各写一遍，加新源时不会漏。
   */
  produces: ExperienceDomain[];
  applies(ctx: ExperienceSourceContext): boolean;
  run(ctx: ExperienceSourceContext): Promise<ExperienceSourceResult>;
}
