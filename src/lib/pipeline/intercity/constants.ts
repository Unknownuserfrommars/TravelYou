/**
 * 跨城交通的时间常量。
 *
 * ★ 门到门才是可比的量。飞机 2 小时不代表 2 小时到：市区→机场、值机安检、
 *   落地取行李→市区加起来通常 3 小时；高铁站多在市中心，进出站 40 分钟够了。
 *   只比乘坐时长会让 800–1200km 的区间错误地选飞机。
 */

/** 铁路进出站总耗时（分钟，两端合计）。 */
export const RAIL_ACCESS_MINUTES = 40;
/** 航空两端总耗时：到机场 + 值机安检 + 落地取行李到市区。 */
export const FLIGHT_ACCESS_MINUTES = 180;

/** 到站后多久才能开始安排活动。 */
export const ARRIVAL_BUFFER_MINUTES: Record<"rail" | "flight" | "mixed", number> = {
  rail: 60,
  flight: 120,
  mixed: 120,
};
/** 返程当天，活动必须在发车/起飞前多久结束。 */
export const DEPARTURE_BUFFER_MINUTES: Record<"rail" | "flight" | "mixed", number> = {
  rail: 90,
  flight: 180,
  mixed: 180,
};

/** 中转最短衔接时间：低于此值视为赶不上，直接丢弃。 */
export const MIN_FLIGHT_CONNECTION_MINUTES = 90;

/** 低于这个直线距离不查航班：高铁门到门基本都赢，查了是浪费配额。 */
export const FLIGHT_MIN_METERS = 800_000;

/** 邻近机场最远接受多远的地面接驳。 */
export const NEARBY_AIRPORT_MAX_METERS = 200_000;
/** 每端最多试几个替代机场城市。 */
export const NEARBY_AIRPORT_LIMIT = 2;
