import type { ExperienceDomain } from "@/lib/experience/types";

/**
 * 开盒前唯一可见的东西。
 *
 * 它要同时做到三件事：**诱人、不泄底、但足够让他准备**。
 *
 * ★ 必须由可核验字段**模板化**生成，模型只允许润色。
 *   让模型自由写，它会顺手把地名写进去（泄底），或者编一个开放时间（撒谎）。
 *   这和 `fit.ts` 里「理由是算出来的、不是模型写的」是同一套纪律。
 *
 * ★ 泄漏检查在**润色之后**跑。放在润色之前等于没跑 —— 模型正是可能泄底的那一步。
 */

export interface TeaserInput {
  domain: ExperienceDomain;
  startTime: string;
  durationMinutes: number;
  ticketCents: number;
  /** 当天还是隔天揭晓，影响措辞 */
  revealsDayBefore: boolean;
}

/** 生成 teaser 时必须避开的字串：地点名、地址等。 */
export interface Secrets {
  name: string;
  address?: string | null;
}

const EARLY_HOUR = 9;

function durationText(minutes: number): string {
  if (minutes >= 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  }
  return `${minutes} 分钟`;
}

/** 按领域给一句「要做什么准备」，不透露是哪儿。 */
function prepHint(domain: ExperienceDomain, startTime: string): string {
  const early = Number(startTime.split(":")[0]) < EARLY_HOUR;
  switch (domain) {
    case "food":
      return early ? "空着肚子来。" : "别提前吃太饱。";
    case "outdoor":
      return "穿好走的鞋，可能有一段路要走。";
    case "rail":
      return "会坐一段车，带点路上打发时间的东西。";
    case "photo":
      return "带上相机或者把手机充满电。";
    case "festival":
    case "show":
      return "人可能不少，做好心理准备。";
    default:
      return early ? "早点起。" : "不用特别准备什么。";
  }
}

/**
 * 模板化生成。**不含任何地点标识**，只用时间、时长、领域、票价。
 */
export function renderTeaser(input: TeaserInput): string {
  const { startTime, durationMinutes, ticketCents, domain, revealsDayBefore } = input;
  const when = revealsDayBefore ? `明天 ${startTime}` : `${startTime}`;
  const parts = [
    `${when} 前后，留出 ${durationText(durationMinutes)}。`,
    prepHint(domain, startTime),
  ];
  if (ticketCents > 0) parts.push(`大约需要 ¥${Math.round(ticketCents / 100)}。`);
  return parts.join("");
}

/**
 * 从名称里拆出需要避开的片段。
 * 「大黄庄便民早市」→ 整串 + 「大黄庄」这类专名片段都不能出现在 teaser 里。
 */
function secretFragments(secrets: Secrets): string[] {
  const out = new Set<string>();
  const push = (s: string | null | undefined) => {
    const v = (s ?? "").trim();
    if (v.length >= 2) out.add(v);
  };
  push(secrets.name);
  push(secrets.address);
  // 名称里以分隔符切出的段落也算
  for (const part of (secrets.name ?? "").split(/[()（）·・\s\-—:：]/)) push(part);
  // 专名一般在前 2–4 字
  const name = (secrets.name ?? "").trim();
  for (const len of [4, 3, 2]) {
    if (name.length >= len) push(name.slice(0, len));
  }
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
export function safeTeaser(input: TeaserInput, secrets: Secrets): string {
  const ladder = [
    renderTeaser(input),
    // 一级降解：去掉准备提示，只留时间与时长
    `${input.revealsDayBefore ? "明天" : "今天"} ${input.startTime} 前后，`
      + `${durationText(input.durationMinutes)}。`,
    // 二级降解：只剩时间
    `${input.startTime}`,
  ];

  for (const candidate of ladder) {
    if (!findLeak(candidate, secrets)) return candidate;
  }

  // 最后一级：不含任何可与地名碰撞的文字
  console.warn("[m48] teaser 各级文案均命中标识串，退回符号形式");
  return "🎁";
}
