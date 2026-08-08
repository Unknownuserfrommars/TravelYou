import { isBudgetUnknown } from "@/lib/types/trip";
import type {
  BudgetAmount, BudgetBreakdown, BudgetCategory, BudgetItem,
  BudgetModeT, CityTier, GroupType, Pace, TripPlan,
} from "@/lib/types/trip";

/**
 * 规格书 §8.3 确定性预算重算。
 *
 * 不变量：城市顺序、日期、每日活动清单、门票、跨城交通完全不动。
 * 只重算住宿 / 当地交通 / 餐饮三项 —— 因此切换档位【不调模型、不扣 Credits】。
 */

// 表一：住宿单价基准（每间夜，分）
/** 住宿单价基准（每间夜，分）。跨城交通的「夕发朝至省一晚」也复用这张表。 */
export const STAY_RATE: Record<CityTier, Record<BudgetModeT, number>> = {
  t1:      { budget: 18000, balanced: 38000, comfortable: 78000 },
  t1_5:    { budget: 14000, balanced: 30000, comfortable: 62000 },
  t2:      { budget: 11000, balanced: 24000, comfortable: 48000 },
  t3_plus: { budget:  8000, balanced: 18000, comfortable: 35000 },
};
const STAY_RANGE = 0.25; // ±25%

// 表二：当地交通日均基准（人均每日，分）
const TRANSIT_RATE: Record<BudgetModeT, { transitShare: number; taxiShare: number; perDay: number }> = {
  budget:      { transitShare: 0.9,  taxiShare: 0.1,  perDay: 1500 },
  balanced:    { transitShare: 0.6,  taxiShare: 0.4,  perDay: 4500 },
  comfortable: { transitShare: 0.25, taxiShare: 0.75, perDay: 9500 },
};

// 表三：餐饮日均基准（人均每日，分）
const DINING_RATE: Record<BudgetModeT, number> = {
  budget: 6300, balanced: 13500, comfortable: 27000,
};

const PACE_FACTOR: Record<Pace, number> = { relaxed: 0.95, balanced: 1.0, intensive: 1.1 };
const GROUP_FACTOR: Record<GroupType, number> = {
  solo: 1.0, couple: 1.0, friends: 1.0, family: 1.15, with_elderly: 1.25,
};

/**
 * 当地交通的同行系数：有儿童或老人时步行少、打车多、休息多。
 *
 * 有人数细分时按占比插值——2 大 1 小的家庭不该和 1 大 1 小按同一系数算。
 * 端点与上面的固定值一致（全是儿童 → 1.15，全是老人 → 1.25），
 * 没有细分的老数据仍走固定值。
 */
function groupFactorOf(travelers: TripPlan["summary"]["travelers"]): number {
  const children = travelers.children ?? 0;
  const elderly = travelers.elderly ?? 0;
  if (children === 0 && elderly === 0) return GROUP_FACTOR[travelers.groupType];
  const count = Math.max(1, travelers.count);
  return 1 + 0.15 * (children / count) + 0.25 * (elderly / count);
}

const CONTINGENCY_RATE = 0.08;

const MODE_LABEL: Record<BudgetModeT, string> = {
  budget: "穷游", balanced: "均衡", comfortable: "舒适",
};

export function midpoint(a: BudgetAmount): number {
  return a.kind === "exact" ? a.cents : Math.floor((a.minCents + a.maxCents) / 2);
}
export function lowEnd(a: BudgetAmount): number {
  return a.kind === "exact" ? a.cents : a.minCents;
}
export function highEnd(a: BudgetAmount): number {
  return a.kind === "exact" ? a.cents : a.maxCents;
}

function makeCategory(items: BudgetItem[]): BudgetCategory {
  const subtotalMinCents = items.reduce((s, i) => s + lowEnd(i.amount), 0);
  const subtotalMaxCents = items.reduce((s, i) => s + highEnd(i.amount), 0);
  return {
    items,
    subtotalCents: Math.floor((subtotalMinCents + subtotalMaxCents) / 2),
    subtotalMinCents,
    subtotalMaxCents,
  };
}

export function roomsFor(travelerCount: number): number {
  return Math.ceil(travelerCount / 2);
}

/** 三项随档位变化的花费（中位值，分）。切档差额比较用。 */
function variableCosts(plan: TripPlan, mode: BudgetModeT) {
  const { travelers } = plan.summary;
  const rooms = roomsFor(travelers.count);

  const stay = plan.citySegments
    .filter((s) => s.nights > 0)
    .reduce((sum, s) => sum + STAY_RATE[s.cityTier][mode] * rooms * s.nights, 0);

  const rate = TRANSIT_RATE[mode];
  const perDayTransit = Math.round(
    travelers.count * rate.perDay * PACE_FACTOR[plan.summary.pace] * groupFactorOf(travelers),
  );
  const transit = perDayTransit * plan.days.length;
  const dining = travelers.count * DINING_RATE[mode] * plan.days.length;

  return { stay, transit, dining, total: stay + transit + dining };
}

/**
 * 按给定档位重算住宿 / 当地交通 / 餐饮，并汇总出完整 BudgetBreakdown。
 * 初次生成与后续切档走同一条代码路径，保证两者结果一致。
 */
export function computeBudget(plan: TripPlan, mode: BudgetModeT): BudgetBreakdown {
  const { travelers, totalBudgetCents } = plan.summary;
  const rooms = roomsFor(travelers.count);
  const now = new Date().toISOString();

  // ── 跨城交通：不随档位变化，沿用已有条目 ──
  const intercityItems: BudgetItem[] = plan.intercityLegs.map((leg) => leg.price);

  // ── 住宿 ──
  const accommodationItems: BudgetItem[] = plan.citySegments
    .filter((seg) => seg.nights > 0)
    .map((seg) => {
      const nightly = STAY_RATE[seg.cityTier][mode] * rooms * seg.nights;
      const stay = plan.stays.find((s) => s.cityName === seg.cityName);
      return {
        label: `${seg.cityName} ${seg.nights} 晚（${stay?.areaName ?? "市中心"}，${rooms} 间）`,
        amount: {
          kind: "range" as const,
          minCents: Math.round(nightly * (1 - STAY_RANGE)),
          maxCents: Math.round(nightly * (1 + STAY_RANGE)),
        },
        sourceType: "estimate" as const,
        provider: "estimate",
        fetchedAt: now,
        refType: "stay" as const,
        refId: seg.cityName,
      };
    });

  // ── 当地交通 ──
  const rate = TRANSIT_RATE[mode];
  const perDayTransit = Math.round(
    travelers.count * rate.perDay * PACE_FACTOR[plan.summary.pace] * groupFactorOf(travelers),
  );
  const localTransitItems: BudgetItem[] = plan.days.map((day) => ({
    label: `第 ${day.dayIndex} 天 ${day.cityName} 当地交通（公交 ${Math.round(rate.transitShare * 100)}% / 打车 ${Math.round(rate.taxiShare * 100)}%）`,
    amount: { kind: "exact" as const, cents: perDayTransit },
    sourceType: "estimate" as const,
    provider: "estimate",
    fetchedAt: now,
    refType: "day" as const,
    refId: String(day.dayIndex),
  }));

  // ── 餐饮 ──
  const perDayDining = travelers.count * DINING_RATE[mode];
  const diningItems: BudgetItem[] = plan.days.map((day) => ({
    label: `第 ${day.dayIndex} 天餐饮（${travelers.count} 人）`,
    amount: { kind: "exact" as const, cents: perDayDining },
    sourceType: "estimate" as const,
    provider: "estimate",
    fetchedAt: now,
    refType: "day" as const,
    refId: String(day.dayIndex),
  }));

  // ── 门票：由活动决定，不随档位变化 ──
  const ticketItems: BudgetItem[] = plan.days.flatMap((day) =>
    day.activities
      .filter((a) => a.ticketCents > 0)
      .map((a) => ({
        label: `${a.name} 门票 × ${travelers.count}`,
        amount: { kind: "exact" as const, cents: a.ticketCents * travelers.count },
        sourceType: "estimate" as const,
        provider: "estimate",
        fetchedAt: now,
        refType: "activity" as const,
        refId: `${day.dayIndex}:${a.poiId}`,
      })),
  );

  const intercity = makeCategory(intercityItems);
  const accommodation = makeCategory(accommodationItems);
  const localTransit = makeCategory(localTransitItems);
  const dining = makeCategory(diningItems);
  const tickets = makeCategory(ticketItems);

  const subtotalMid =
    intercity.subtotalCents + accommodation.subtotalCents +
    localTransit.subtotalCents + dining.subtotalCents + tickets.subtotalCents;
  const subtotalMin =
    intercity.subtotalMinCents + accommodation.subtotalMinCents +
    localTransit.subtotalMinCents + dining.subtotalMinCents + tickets.subtotalMinCents;
  const subtotalMax =
    intercity.subtotalMaxCents + accommodation.subtotalMaxCents +
    localTransit.subtotalMaxCents + dining.subtotalMaxCents + tickets.subtotalMaxCents;

  const contingency = makeCategory([
    {
      label: "机动金（8%）",
      amount: {
        kind: "range" as const,
        minCents: Math.round(subtotalMin * CONTINGENCY_RATE),
        maxCents: Math.round(subtotalMax * CONTINGENCY_RATE),
      },
      sourceType: "estimate" as const,
      provider: "estimate",
      fetchedAt: now,
      refType: "global" as const,
      refId: "contingency",
    },
  ]);

  const estimatedTotalCents = subtotalMid + contingency.subtotalCents;
  const estimatedMinCents = subtotalMin + contingency.subtotalMinCents;
  const estimatedMaxCents = subtotalMax + contingency.subtotalMaxCents;
  // 用户没设预算时不做超支判断：gap 归零、不给削减建议，
  // 只把预计花费如实呈现出来。
  const budgetUnknown = isBudgetUnknown(totalBudgetCents);
  const gapCents = budgetUnknown ? 0 : totalBudgetCents - estimatedTotalCents;

  return {
    currency: "CNY",
    totalBudgetCents,
    categories: { intercity, accommodation, localTransit, dining, tickets, contingency },
    estimatedTotalCents,
    estimatedMinCents,
    estimatedMaxCents,
    gapCents,
    cuttableSuggestions: !budgetUnknown && gapCents < 0 ? buildCuttables(plan, mode) : [],
  };
}

const yuan = (cents: number) => `¥${Math.round(cents / 100)}`;

/** 超预算时给出可削减项，按可省金额降序（§8.3）。不静默超支。 */
function buildCuttables(plan: TripPlan, mode: BudgetModeT): string[] {
  const out: { text: string; save: number }[] = [];
  const order: BudgetModeT[] = ["budget", "balanced", "comfortable"];
  const lowerMode = order[Math.max(0, order.indexOf(mode) - 1)];

  if (lowerMode !== mode) {
    const current = variableCosts(plan, mode);
    const lower = variableCosts(plan, lowerMode);
    const label = MODE_LABEL[lowerMode];

    const staySave = current.stay - lower.stay;
    const transitSave = current.transit - lower.transit;
    const diningSave = current.dining - lower.dining;

    if (staySave > 0) out.push({ text: `住宿降为${label}档可省 ${yuan(staySave)}`, save: staySave });
    if (transitSave > 0) out.push({ text: `减少打车比例（${label}档）可省 ${yuan(transitSave)}`, save: transitSave });
    if (diningSave > 0) out.push({ text: `餐饮降为${label}档可省 ${yuan(diningSave)}`, save: diningSave });
  }

  const paidTickets = plan.days
    .flatMap((d) => d.activities)
    .filter((a) => a.ticketCents > 0)
    .sort((a, b) => b.ticketCents - a.ticketCents);
  if (paidTickets.length) {
    const top = paidTickets[0];
    const save = top.ticketCents * plan.summary.travelers.count;
    out.push({ text: `去掉「${top.name}」可省 ${yuan(save)}`, save });
  }

  out.sort((a, b) => b.save - a.save);
  return out.slice(0, 5).map((o) => o.text);
}

/**
 * 切换预算档位。纯服务端计算，不调模型、不扣 Credits（规格书 §8.3）。
 * 返回新的 TripPlan；城市、日期、活动完全不变。
 */
export function rebudget(plan: TripPlan, mode: BudgetModeT): TripPlan {
  const budget = computeBudget(plan, mode);
  const warnings = plan.warnings.filter((w) => w.code !== "W-BUDGET-OVER");
  if (budget.gapCents < 0) {
    warnings.push({
      code: "W-BUDGET-OVER",
      severity: "warn",
      message: `预计花费超出预算 ${yuan(-budget.gapCents)}`,
      refType: null,
      refId: null,
    });
  }
  return {
    ...plan,
    summary: { ...plan.summary, budgetMode: mode, estimatedTotalCents: budget.estimatedTotalCents },
    budget,
    warnings,
  };
}
