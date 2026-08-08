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
  openedAt: z.string().nullable(),
  chosen: z.enum(["primary", "fallback"]).nullable(),
  reaction: z.enum(["excited", "meh", "been"]).nullable(),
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
  state: "locked";
}

export interface OpenableBoxView extends Omit<LockedBoxView, "state"> {
  state: "openable";
}

export interface OpenedBoxView extends Omit<LockedBoxView, "state"> {
  state: "opened";
  openedAt: string;
  chosen: "primary" | "fallback";
  reaction: "excited" | "meh" | "been" | null;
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
