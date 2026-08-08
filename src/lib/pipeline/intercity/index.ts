import type { BudgetModeT } from "@/lib/types/trip";
import { railStrategy } from "./strategies/rail";
import { flightStrategy } from "./strategies/flight";
import { transferFlightStrategy } from "./strategies/transfer";
import { hasAirport } from "@/lib/providers/flight/city-codes";
import { explainChoice, rankCandidates, type CostBreakdown } from "./cost";
import type { RouteCandidate, RouteStrategy, StrategyContext } from "./types";

export * from "./types";
export * from "./constants";
export { rankCandidates, generalizedCost, explainChoice, MODE_WEIGHTS } from "./cost";
export { candidateRailTransferHubs, isOvernightSleeper } from "./strategies/rail";

/**
 * 技能注册表。
 *
 * 每个策略各自产候选，最后统一按广义成本排序 ——
 * 不用级联，因为级联会停在第一个「可接受」的方案上而错过更好的。
 * 加一种新走法 = 加一个文件 + 在这里注册，比较逻辑完全不用动。
 */
export const STRATEGIES: RouteStrategy[] = [
  railStrategy,          // 直达 + 夕发朝至卧铺 + 12306 核验中转（不消耗航班配额）
  flightStrategy,        // 直飞 + 邻近机场
  transferFlightStrategy, // 中转航班
];

export interface IntercityDecision {
  /** 被 P1 硬需求全部挡掉时为 null —— 此时不给方案，如实告知 */
  winner: RouteCandidate | null;
  cost: CostBreakdown | null;
  /** 所有被评估过的候选，按广义成本升序，便于展示与排查 */
  ranked: { candidate: RouteCandidate; cost: CostBreakdown }[];
  reason: string;
  flightLookupsUsed: number;
  /** true 表示是被用户的硬性要求挡住的，而不是数据源查不到 */
  blockedByConstraint?: boolean;
}

/**
 * 为一段跨城交通挑出最优方案。
 * 所有策略并发执行；任一策略失败只记录并跳过，不影响其余候选。
 */
export async function planIntercityLeg(ctx: StrategyContext): Promise<IntercityDecision | null> {
  const avoid = new Set(ctx.avoidModes ?? []);
  // 一个技能的所有产出方式都被禁了就别跑——省的是真金白银的第三方配额。
  // ★ 但要记住「有东西是被禁掉的」：否则技能被全部禁完时结果和
  //   「数据源查不到」长得一模一样，调用方就没法如实告诉用户原因了。
  const normallyRunnable = STRATEGIES.filter((s) => s.applies(ctx));

  const excluded = [...avoid].join("/");
  const blocked = (used: number, exhausted: boolean): IntercityDecision => ({
    winner: null, cost: null, ranked: [], flightLookupsUsed: used,
    blockedByConstraint: true,
    // ★ 「你把方案排除光了」和「剩下的方式没查到票」是两回事，不能混成一句话。
    //   12306 只放售 13 天内的票，行程排在三周后时后一种情况非常常见——
    //   说成前一种会让用户以为是自己的要求太苛刻。
    reason: exhausted
      ? `按你的要求排除了 ${excluded}，这一段没有别的交通方式`
      : `按你的要求排除了 ${excluded}，其余方式暂未查到可售班次`,
  });

  let quotaLeft = ctx.flightQuotaLeft;
  const candidates: RouteCandidate[] = [];
  let flightLookupsUsed = 0;

  // 铁路不吃配额，先并发跑；航空类按剩余配额顺序跑，便于精确扣减
  const freeRunnable = normallyRunnable.filter((s) => s.name === "rail");
  const free = freeRunnable.filter((s) => s.produces.some((m) => !avoid.has(m)));

  const freeResults = await Promise.allSettled(free.map((s) => s.run({ ...ctx })));
  freeResults.forEach((r, i) => {
    if (r.status === "fulfilled") candidates.push(...r.value.candidates);
    else console.warn(`[m48] 策略 ${free[i].name} 失败:`, r.reason?.message ?? r.reason);
  });

  const hasRailCandidate = candidates.some((candidate) => candidate.kind === "rail");
  // 正常距离阈值只负责“铁路有方案时是否值得比较飞机”。铁路完全无方案时，
  // 航空变成兜底，不能再被 800km 阈值挡掉；但仍严格遵守禁飞约束与查询配额。
  const paidRunnable = STRATEGIES.filter((strategy) => {
    if (strategy.name === "rail") return false;
    if (normallyRunnable.includes(strategy)) return true;
    if (hasRailCandidate || ctx.flightQuotaLeft <= 0) return false;
    if (strategy.name === "flight") return true;
    return strategy.name === "transfer-flight"
      && hasAirport(ctx.from.name)
      && hasAirport(ctx.to.name);
  });
  const paid = paidRunnable.filter((s) => s.produces.some((m) => !avoid.has(m)));
  const allRunnable = [...new Set([...freeRunnable, ...paidRunnable])];
  const skippedByConstraint = allRunnable
    .filter((s) => !s.produces.some((m) => !avoid.has(m)))
    .length;
  const applicableCount = free.length + paid.length;

  for (const strategy of paid) {
    if (quotaLeft <= 0) break;
    // ★ 已经有直飞候选就不查中转：中转本来就是「没有直飞时」的兜底，
    //   直飞充足的航线上再查一次纯属浪费配额。
    if (strategy.name === "transfer-flight"
      && candidates.some((c) => c.kind === "flight" || c.kind === "mixed")) {
      continue;
    }
    try {
      const result = await strategy.run({ ...ctx, flightQuotaLeft: quotaLeft });
      candidates.push(...result.candidates);
      quotaLeft -= result.flightLookupsUsed;
      flightLookupsUsed += result.flightLookupsUsed;
    } catch (err) {
      console.warn(
        `[m48] 策略 ${strategy.name} 失败:`,
        err instanceof Error ? err.message : "unknown error",
      );
    }
  }

  // 一个候选都没有：如果确实有技能是被硬约束挡掉的，就得说清楚是这个原因，
  // 而不是含糊地回一个 null 让调用方当成「查不到」。
  if (!candidates.length) {
    return skippedByConstraint > 0 ? blocked(flightLookupsUsed, applicableCount === 0) : null;
  }

  // ── P1 硬需求：过滤掉用户明确拒绝的交通方式 ──
  // ★ 过滤在打分【之前】。放到打分里当成一个大惩罚项是错的：
  //   足够大的价格差仍可能把它拉回来，那就等于悄悄违反了用户的明确要求。
  //   （上面按 produces 已跳过整类技能，这里兜住混合候选里夹带的单段。）
  const allowed = avoid.size
    ? candidates.filter((c) => !avoid.has(c.mode)
        && !c.segments.some((s) => s.kind === "flight" && avoid.has("flight")))
    : candidates;

  // 一个都不剩：不降级、不放宽，交回上层如实告诉用户这段没有合规方案
  if (!allowed.length) return blocked(flightLookupsUsed, true);

  const ranked = rankCandidates(allowed, ctx.budgetMode, ctx.isReturnLeg, ctx.hotelNightCents);
  const [winner, runnerUp] = ranked;
  return {
    winner: winner.candidate,
    cost: winner.cost,
    ranked,
    reason: explainChoice(winner, runnerUp),
    flightLookupsUsed,
  };
}

/** 住宿单价查表用的档位类型，重新导出方便调用方。 */
export type { BudgetModeT };
