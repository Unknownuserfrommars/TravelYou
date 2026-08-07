import type { BudgetAmount, PricedOption } from "@/lib/types/trip";

/**
 * 规格书 §11.4 EstimatePricingProvider。
 *
 * ★ 输出必须是区间 + sourceType="estimate" + 跳转深链。
 *   绝不输出具体航班号或车次 —— 那是伪造实时数据（§17 决策 14）。
 */

export type IntercityMode = "flight" | "highspeed_rail" | "train" | "bus" | "car";

// 每公里票价基准（分/人）与区间宽度
const RATE: Record<IntercityMode, { perKm: number; spread: number; base: number }> = {
  flight:         { perKm: 55, spread: 0.4,  base: 20000 },
  highspeed_rail: { perKm: 45, spread: 0.2,  base: 2000 },
  train:          { perKm: 20, spread: 0.25, base: 1500 },
  bus:            { perKm: 30, spread: 0.2,  base: 1000 },
  car:            { perKm: 65, spread: 0.3,  base: 0 }, // 含油费过路费，按车计
};

const MODE_LABEL: Record<IntercityMode, string> = {
  flight: "飞机", highspeed_rail: "高铁", train: "普速列车", bus: "长途汽车", car: "自驾/包车",
};

export function modeLabel(mode: IntercityMode): string {
  return MODE_LABEL[mode];
}

function bookingUrl(mode: IntercityMode, from: string, to: string, date: string): string {
  const q = encodeURIComponent(`${from} 到 ${to} ${date}`);
  if (mode === "flight") return `https://flights.ctrip.com/online/list/oneway?searchtext=${q}`;
  if (mode === "highspeed_rail" || mode === "train") return `https://www.12306.cn/index/?q=${q}`;
  return `https://you.ctrip.com/?q=${q}`;
}

export function estimateIntercityPrice(
  mode: IntercityMode,
  distanceMeters: number,
  travelers: number,
): BudgetAmount {
  const km = (distanceMeters / 1000) * 1.25;
  const { perKm, spread, base } = RATE[mode];
  const perPerson = base + km * perKm;
  // 自驾按车计费，其余按人计费
  const units = mode === "car" ? Math.ceil(travelers / 4) : travelers;
  const mid = perPerson * units;
  return {
    kind: "range",
    minCents: Math.round(mid * (1 - spread)),
    maxCents: Math.round(mid * (1 + spread)),
  };
}

export function estimateIntercityOption(
  mode: IntercityMode,
  distanceMeters: number,
  travelers: number,
  from: string,
  to: string,
  date: string,
): PricedOption {
  return {
    providerRef: null, // ★ 不编造航班号/车次
    departTime: null,
    arriveTime: null,
    amount: estimateIntercityPrice(mode, distanceMeters, travelers),
    sourceType: "estimate",
    provider: "estimate",
    fetchedAt: new Date().toISOString(),
    bookingUrl: bookingUrl(mode, from, to, date),
  };
}

/** 该交通方式对应的提示警告码。 */
export function warningCodeFor(mode: IntercityMode): string {
  if (mode === "flight") return "W-FLIGHT-ESTIMATE";
  if (mode === "highspeed_rail" || mode === "train") return "W-RAIL-ESTIMATE";
  return "W-ROUTE-ESTIMATED";
}
