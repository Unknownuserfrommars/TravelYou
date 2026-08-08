import type { Experience, ExperienceValue, ExperienceWindow } from "./types";

/**
 * ① Experience Value —— 这个体验本身有多值得，**与用户无关**。
 *
 * ★ 与用户无关 = 可整库预计算并缓存。这是将来扩到多领域的前提，
 *   也是为什么它必须和 Personal Fit 分开算。
 *
 * ★ **Value 必须集中计算，不能各源自己打分。**
 *   否则「铁路的 rarity=0.9」和「美食的 rarity=0.9」不可比，跨领域排序就没有意义了。
 *   所以各源只提供**证据**（valueSignals），归一化在这里统一做。
 *
 * ★ **Value 绝不可单独用来排序。** 一味推稀缺会推出「没人去是因为不值得去」。
 *   最终排序必须是 Value × Personal Fit（见 fit.ts）。
 */

/** 各源产出的中间形态：除 value 之外都填好，另附打分用的证据。 */
export interface ExperienceDraft extends Omit<Experience, "value"> {
  valueSignals: {
    /**
     * 频次稀缺：在同一情境下，这类东西出现了 seen 次 / 总共 total 次。
     * ★ 实测北京→上海 54 趟车里只有 1 趟绿皮普快（1461，18.8 小时），
     *   而 G 车有 47 趟。频次是**从数据算出来的、自校准的、买不通的**，
     *   比维护一张「车型稀缺度」硬编码表可靠得多。
     */
    frequency?: { seen: number; total: number };
    /** 独特性：换个地方能不能有同样的体验。难以通用计算，由源判断 */
    uniqueness?: number;
    /** 距离终止日还有多少天（即将停运/闭展）。没有终止日就不填 */
    daysUntilEnd?: number;
  };
}

/** 综合分权重。稀缺与时间稀缺占大头 —— 那才是别处拿不到的东西。 */
const VALUE_WEIGHTS = {
  rarity: 0.35,
  uniqueness: 0.2,
  seasonality: 0.15,
  timeScarcity: 0.3,
} as const;

/** 一年内到期的才算「时间稀缺」，越近越高。 */
const TIME_SCARCITY_HORIZON_DAYS = 365;

function rarityFrom(freq?: { seen: number; total: number }): number {
  if (!freq || freq.total <= 0) return 0;
  // 54 趟里只有 1 趟 → 1 - 1/54 ≈ 0.98；47/54 → 0.13
  return clamp01(1 - freq.seen / freq.total);
}

function timeScarcityFrom(daysUntilEnd?: number): number {
  if (daysUntilEnd == null) return 0;
  if (daysUntilEnd <= 0) return 1;
  return clamp01(1 - daysUntilEnd / TIME_SCARCITY_HORIZON_DAYS);
}

/**
 * 季节性从 window 推导，而不是让源自己填 ——
 * 窗口越窄，越是「错过就没了」。
 */
function seasonalityFrom(window: ExperienceWindow): number {
  switch (window.kind) {
    case "always":
      return 0;
    case "daily": {
      // 一天里开放几个小时；早市 06:00–10:00 = 4 小时 → 比全天开放稀缺得多
      const hours = dailyHours(window.from, window.to);
      return clamp01(1 - hours / 24);
    }
    case "seasonal":
      return clamp01(1 - window.months.length / 12);
    case "dated":
      // 一年就那么几天
      return clamp01(1 - window.dates.length / 365);
    case "ending":
      // 终止日单独进 timeScarcity，这里不重复计
      return 0;
  }
}

function dailyHours(from: string, to: string): number {
  const [fh, fm] = from.split(":").map(Number);
  const [th, tm] = to.split(":").map(Number);
  if ([fh, fm, th, tm].some((n) => !Number.isFinite(n))) return 24;
  let minutes = (th * 60 + tm) - (fh * 60 + fm);
  if (minutes <= 0) minutes += 24 * 60; // 跨零点营业
  return minutes / 60;
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

export function computeValue(draft: ExperienceDraft): ExperienceValue {
  const { frequency, uniqueness: rawUniqueness, daysUntilEnd } = draft.valueSignals;

  const rarity = rarityFrom(frequency);
  const uniqueness = clamp01(rawUniqueness ?? 0);
  const seasonality = seasonalityFrom(draft.window);
  const timeScarcity = timeScarcityFrom(daysUntilEnd);

  /**
   * ★ **信号缺失要重新归一化，不能当成 0 分。**
   *
   * 频次稀缺度是铁路特有的奢侈品（12306 给全量车次），
   * 手工录入的节庆没有这种数据。若把「没数据」当成「稀缺度为 0」，
   * 一年只有三天的泼水节会被一趟 K 车压过去 ——
   * 那是**测量假象**，不是真实的价值差异，会让跨领域排序永远偏向铁路。
   *
   * 所以只在**拿得到的信号**上做加权平均。
   */
  const present: [number, number][] = [
    ...(frequency ? [[rarity, VALUE_WEIGHTS.rarity] as [number, number]] : []),
    ...(rawUniqueness != null ? [[uniqueness, VALUE_WEIGHTS.uniqueness] as [number, number]] : []),
    // 季节性总是算得出来（从 window 推导），所以永远在场
    [seasonality, VALUE_WEIGHTS.seasonality],
    ...(daysUntilEnd != null ? [[timeScarcity, VALUE_WEIGHTS.timeScarcity] as [number, number]] : []),
  ];

  const totalWeight = present.reduce((sum, [, w]) => sum + w, 0);
  const weighted = present.reduce((sum, [v, w]) => sum + v * w, 0);
  const score = totalWeight > 0 ? Math.round(100 * (weighted / totalWeight)) : 0;

  return { rarity, uniqueness, seasonality, timeScarcity, score };
}

/** 把源产出的 draft 定稿成 Experience。 */
export function finalize(draft: ExperienceDraft): Experience {
  const { valueSignals: _signals, ...rest } = draft;
  return { ...rest, value: computeValue(draft) };
}
