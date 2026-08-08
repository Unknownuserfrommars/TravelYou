import type { BudgetModeT } from "@/lib/types/trip";
import { railStrategy } from "./strategies/rail";
import { flightStrategy } from "./strategies/flight";
import { transferFlightStrategy } from "./strategies/transfer";
import { explainChoice, rankCandidates, type CostBreakdown } from "./cost";
import type { RouteCandidate, RouteStrategy, StrategyContext } from "./types";

export * from "./types";
export * from "./constants";
export { rankCandidates, generalizedCost, explainChoice, MODE_WEIGHTS } from "./cost";
export { isOvernightSleeper } from "./strategies/rail";

/**
 * 技能注册表。
 *
 * 每个策略各自产候选，最后统一按广义成本排序 ——
 * 不用级联，因为级联会停在第一个「可接受」的方案上而错过更好的。
 * 加一种新走法 = 加一个文件 + 在这里注册，比较逻辑完全不用动。
 */
export const STRATEGIES: RouteStrategy[] = [
  railStrategy,          // 直达 + 夕发朝至卧铺（不消耗航班配额）
  flightStrategy,        // 直飞 + 邻近机场
  transferFlightStrategy, // 中转航班
];

export interface IntercityDecision {
  winner: RouteCandidate;
  cost: CostBreakdown;
  /** 所有被评估过的候选，按广义成本升序，便于展示与排查 */
  ranked: { candidate: RouteCandidate; cost: CostBreakdown }[];
  reason: string;
  flightLookupsUsed: number;
}

/**
 * 为一段跨城交通挑出最优方案。
 * 所有策略并发执行；任一策略失败只记录并跳过，不影响其余候选。
 */
export async function planIntercityLeg(ctx: StrategyContext): Promise<IntercityDecision | null> {
  const applicable = STRATEGIES.filter((s) => s.applies(ctx));

  let quotaLeft = ctx.flightQuotaLeft;
  const candidates: RouteCandidate[] = [];
  let flightLookupsUsed = 0;

  // 铁路不吃配额，先并发跑；航空类按剩余配额顺序跑，便于精确扣减
  const free = applicable.filter((s) => s.name === "rail");
  const paid = applicable.filter((s) => s.name !== "rail");

  const freeResults = await Promise.allSettled(free.map((s) => s.run({ ...ctx })));
  freeResults.forEach((r, i) => {
    if (r.status === "fulfilled") candidates.push(...r.value.candidates);
    else console.warn(`[m48] 策略 ${free[i].name} 失败:`, r.reason?.message ?? r.reason);
  });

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

  if (!candidates.length) return null;

  const ranked = rankCandidates(candidates, ctx.budgetMode, ctx.isReturnLeg, ctx.hotelNightCents);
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
