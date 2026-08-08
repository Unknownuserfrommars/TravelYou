import type { BudgetModeT, IntercityMode, PricedOption } from "@/lib/types/trip";
import type { CityLocation } from "@/lib/providers/place";

/**
 * 一段跨城交通的候选方案。
 *
 * 所有「技能」（策略）产出同一种形状，最后由 cost.ts 统一打分排序。
 * 这样新增一种走法只是加一个策略文件，不用动比较逻辑——
 * 也不会出现「级联在第一个可接受方案就停下、错过更好选择」的问题。
 */

export type IntercityKind = "rail" | "flight" | "mixed";

/** 候选里的一段：可能是列车、航班，或机场/车站之间的地面接驳。 */
export interface CandidateSegment {
  kind: "rail" | "flight" | "ground";
  /** 车次号 / 航班号；地面接驳为 null */
  ref: string | null;
  fromName: string;
  toName: string;
  departTime: string;
  arriveTime: string;
  /** 相对整个候选出发日的天偏移 */
  departDayOffset: number;
  arriveDayOffset: number;
  durationMinutes: number;
  costCents: number;
  seatName: string | null;
  note: string | null;
  /** 县级行政区到车站/机场的接驳不是盲盒主行程。 */
  role?: "main" | "additional";
  distanceMeters?: number;
  /** "test" 用于盲盒试跑抽出来的票，与真实售卖数据区分开 */
  sourceType?: "live" | "estimate" | "seed" | "test";
  provider?: string;
  fetchedAt?: string;
  accessMode?: "walking" | "transit" | "taxi";
  costEstimated?: boolean;
}

export interface RouteCandidate {
  /** 产出它的策略名，便于解释与调试 */
  strategy: string;
  kind: IntercityKind;
  mode: IntercityMode;
  segments: CandidateSegment[];

  /** 第一段出发 / 最后一段到达 */
  departTime: string;
  arriveTime: string;
  arriveDayOffset: number;

  /** 纯乘坐时长合计（不含两端与中转等待） */
  vehicleMinutes: number;
  /** 门到门：含两端进出站/机场、中转等待、地面接驳 */
  doorToDoorMinutes: number;
  /** 全部人的票价 + 地面接驳费用 */
  totalCostCents: number;

  /** 换乘次数（0 = 直达） */
  transferCount: number;
  /** 夕发朝至：省下一晚住宿 */
  savesHotelNight: boolean;

  /** 写进行程的候选项（UI 展示、深链） */
  options: PricedOption[];
  provider: string;
  fetchedAt: string;
  /** 给用户看的一句话说明 */
  note: string;
}

/** 策略执行时能拿到的上下文。 */
export interface StrategyContext {
  from: CityLocation;
  to: CityLocation;
  /** 出发日期 YYYY-MM-DD */
  date: string;
  travelers: number;
  budgetMode: BudgetModeT;
  /** 直线距离（米） */
  distanceMeters: number;
  /** 是否为返程段：影响时段偏好（返程看发车时刻） */
  isReturnLeg: boolean;
  /** 目的城的住宿单价（分/间夜），用于计算夕发朝至省下的钱 */
  hotelNightCents: number;
  /** 剩余可用的航班查询次数，策略必须自觉遵守 */
  flightQuotaLeft: number;
  /**
   * P1 硬需求：用户明确不接受的交通方式。
   * ★ 这不是权重是禁令——宁可这一段给不出方案并明确告知，
   *   也不能因为「综合成本更低」就悄悄让他坐上飞机。
   */
  avoidModes?: IntercityMode[];
  /** 县域内站点核验时禁止偷偷扩展到邻近机场；失败后由上层显式改查地级枢纽。 */
  allowNearbyAirport?: boolean;
  /** 逐个核验具体枢纽时只查直达，避免每个站点重复展开同一批跨城换乘查询。 */
  allowRailTransfers?: boolean;
}

export interface StrategyResult {
  candidates: RouteCandidate[];
  /** 本次实际消耗的航班查询次数，供编排层扣减配额 */
  flightLookupsUsed: number;
}

export interface RouteStrategy {
  name: string;
  /** 人类可读的一句话，说明这个技能在干什么 */
  description: string;
  /**
   * 这个技能可能产出哪些交通方式。
   * ★ 用来在【发请求之前】就跳过被用户禁用的技能：
   *   禁飞时查 VariFlight 是纯浪费——免费额度只有 100 次。
   *   声明式而不是在 applies 里各写一遍，加新技能时不会漏。
   */
  produces: IntercityMode[];
  /** 是否适用于当前航段；不适用就完全不跑，省配额也省时间 */
  applies(ctx: StrategyContext): boolean;
  run(ctx: StrategyContext): Promise<StrategyResult>;
}
