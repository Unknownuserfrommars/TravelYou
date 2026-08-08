import { z } from "zod";

/**
 * 开盲盒式旅行。
 *
 * 架构一句话：
 *   Traveler DNA 决定盒子里装什么；Experience Engine 负责找惊喜；
 *   Personal Fit 决定先开哪个；Discovery Hit 在开盒瞬间被真实测量；
 *   路线规划退居幕后。
 *
 * ★ 盲盒不是新的规划器，是**状态层**。
 *   先用现有管线生成一份完整且已验证的 TripPlan，再包一层揭晓状态。
 *   不做惰性生成 —— 那会破坏日期覆盖、预算求和、交通衔接这些已有校验。
 *
 * ★ 只盲「落地后」。跨城交通可见（用户要自己订票），城市内的一切全盲。
 *   实名制下用户购票必然看到目的地，硬闯这一层要旅行社/客票代理资质 + 处理身份证，
 *   那是另一件事（见计划文档）。
 */

/** 指向 TripPlan 内某一项的引用。★ 只存指针，不复制内容，避免与行程漂移。 */
export const zBoxRef = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("activity"), dayIndex: z.number().int(), order: z.number().int() }),
  z.object({ kind: z.literal("stay"), cityName: z.string() }),
]);
export type BoxRef = z.infer<typeof zBoxRef>;

export function encodeRef(ref: BoxRef): string {
  return ref.kind === "activity"
    ? `activity:${ref.dayIndex}:${ref.order}`
    : `stay:${ref.cityName}`;
}

export function decodeRef(raw: string): BoxRef | null {
  const [kind, a, b] = raw.split(":");
  if (kind === "activity") {
    const dayIndex = Number(a); const order = Number(b);
    if (!Number.isFinite(dayIndex) || !Number.isFinite(order)) return null;
    return { kind: "activity", dayIndex, order };
  }
  if (kind === "stay" && a) return { kind: "stay", cityName: raw.slice("stay:".length) };
  return null;
}

/**
 * 「换一个」时问的那一句：**哪一点没打动你？**
 *
 * ★ 这是整个设计里最漂亮的一处：兜底同时变成 Traveler DNA 的学习机会。
 *   不问原因就换，我们只知道「他不喜欢」；问了，我们知道**为什么**。
 */
export const zRejectReason = z.enum([
  "too_tiring",     // 太折腾
  "not_my_thing",   // 这个主题兴趣不大
  "want_easy",      // 今天更想轻松
  "just_curious",   // 没什么，就是想看另一个
]);
export type RejectReason = z.infer<typeof zRejectReason>;

export const REJECT_REASON_LABEL: Record<RejectReason, string> = {
  too_tiring: "太折腾",
  not_my_thing: "这个主题兴趣不大",
  want_easy: "今天更想轻松",
  just_curious: "没什么，就是想看另一个",
};

/**
 * 结构化反馈。
 *
 * ★★ 这里沉淀的是整个产品最宝贵的数据：
 *   **什么样的人，对什么样的 Experience，在付出什么代价时，会真正心动。**
 *   所以不能只存一个枚举字符串 —— 那样「他为什么不要」永远丢失。
 */
export const zBoxReaction = z.object({
  /** love=太想去了 / maybe=可以试试 / meh=一般 / reject=换一个 */
  reaction: z.enum(["love", "maybe", "meh", "reject"]),
  /** ★ Discovery Hit：原本不知道 **且** 现在真想去 */
  discoveryHit: z.boolean(),
  wasKnownBefore: z.boolean(),
  fallbackRequested: z.boolean(),
  reason: zRejectReason.nullable(),
  at: z.string(),
});
export type BoxReaction = z.infer<typeof zBoxReaction>;

export const zMysteryBox = z.object({
  id: z.string(),
  tripId: z.string(),
  seq: z.number().int(),
  dayIndex: z.number().int(),
  /** 时间门：早于此刻，服务端不返回任何内容 */
  unlockAt: z.string(),
  primaryRef: z.string(),
  /** B 方案的内联快照。候选池确实空了时才允许为 null */
  fallbackJson: z.string().nullable(),
  /** 开盒前唯一可见的东西 —— 必须不泄底 */
  teaser: z.string(),
  /** 排这个槽位时算出的 Personal Fit，用于「首盒最强」等断言 */
  fitScore: z.number().int(),
  tier: z.enum(["main", "side"]),
  openedAt: z.string().nullable(),
  chosen: z.enum(["primary", "fallback"]).nullable(),
  reaction: zBoxReaction.nullable(),
});
export type MysteryBox = z.infer<typeof zMysteryBox>;

export const zMysteryTrip = z.object({
  id: z.string(),
  userId: z.string(),
  itineraryId: z.string(),
  status: z.enum(["active", "completed", "abandoned"]),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type MysteryTrip = z.infer<typeof zMysteryTrip>;

/**
 * 对外暴露的盒子状态。
 *
 * ★ 这是服务端遮蔽的核心：未到点的盒子**只有** teaser，
 *   `content` 字段整个不存在 —— 不是存在但为空，是根本没有这个键。
 *   前端隐藏一按 F12 就穿帮，遮蔽必须发生在这里。
 */
export interface LockedBoxView {
  id: string;
  seq: number;
  dayIndex: number;
  unlockAt: string;
  teaser: string;
  /** main 一天 1–2 个；side 折叠着问一句「附近还有个，要开吗」 */
  tier: "main" | "side";
  state: "locked";
}

export interface OpenableBoxView extends Omit<LockedBoxView, "state"> {
  state: "openable";
}

export interface OpenedBoxView extends Omit<LockedBoxView, "state"> {
  state: "opened";
  openedAt: string;
  chosen: "primary" | "fallback";
  reaction: BoxReaction | null;
  /** 只有开过的盒子才有这个键 */
  content: BoxContent;
}

export type BoxView = LockedBoxView | OpenableBoxView | OpenedBoxView;

/** 开盒后揭晓的内容：主选 + B 方案。 */
export interface BoxContent {
  primary: BoxItem;
  fallback: BoxItem | null;
}

export interface BoxItem {
  title: string;
  category: string;
  startTime: string | null;
  durationMinutes: number | null;
  ticketCents: number | null;
  address: string | null;
  /** 为什么给你这个 —— 沿用可解释输出的纪律 */
  reason: string;
}

/**
 * 出发前的约束确认。
 * ★ 不剧透，但要让用户知道我们守住了什么 —— 盲盒的信任从这里开始。
 */
export interface ConstraintAssurance {
  label: string;
  detail: string;
}
