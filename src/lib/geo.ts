import type { GeoPoint } from "@/lib/types/trip";

const R = 6_371_000; // 地球平均半径（米）

/** 大圆距离（米）。GCJ-02 与 WGS-84 的偏移在此量级下可忽略。 */
export function haversine(a: GeoPoint, b: GeoPoint): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(s)));
}

/** 市内通勤估算速度（km/h）。用于无实时路线数据时的降级。 */
const CITY_SPEED_KMH = { walking: 4.5, transit: 18, driving: 25, taxi: 25 } as const;

/** 城际估算速度（km/h）。直线距离 × 绕行系数 1.25 后按速度折算。 */
const INTERCITY_SPEED_KMH = {
  flight: 600, highspeed_rail: 200, train: 90, bus: 65, car: 75,
} as const;

export function estimateCityMinutes(
  mode: keyof typeof CITY_SPEED_KMH,
  meters: number,
): number {
  const km = (meters / 1000) * 1.25;
  return Math.max(1, Math.round((km / CITY_SPEED_KMH[mode]) * 60));
}

export function estimateIntercityMinutes(
  mode: keyof typeof INTERCITY_SPEED_KMH,
  meters: number,
): number {
  const km = (meters / 1000) * 1.25;
  const travel = (km / INTERCITY_SPEED_KMH[mode]) * 60;
  // 航班加 150 分钟机场两端耗时；高铁/普速加 40 分钟进出站
  const overhead = mode === "flight" ? 150 : mode === "bus" || mode === "car" ? 10 : 40;
  return Math.max(15, Math.round(travel + overhead));
}

/** 按距离挑选合理的城际交通方式。 */
export function pickIntercityMode(meters: number): keyof typeof INTERCITY_SPEED_KMH {
  const km = meters / 1000;
  if (km > 1200) return "flight";
  if (km > 60) return "highspeed_rail";
  return "car";
}

/** 按距离挑选合理的市内交通方式。 */
export function pickCityMode(meters: number, budgetMode: string): keyof typeof CITY_SPEED_KMH {
  if (meters < 1200) return "walking";
  if (budgetMode === "comfortable") return "taxi";
  if (budgetMode === "budget") return "transit";
  return meters > 8000 ? "taxi" : "transit";
}

/** 市内交通费用估算（分，全团合计）。 */
export function estimateTransitCostCents(
  mode: keyof typeof CITY_SPEED_KMH,
  meters: number,
  travelers: number,
): number {
  const km = (meters / 1000) * 1.25;
  switch (mode) {
    case "walking":
      return 0;
    case "transit":
      return Math.round((km < 6 ? 200 : km < 12 ? 400 : 600) * travelers);
    case "driving":
    case "taxi": {
      const fare = 1400 + Math.max(0, km - 3) * 250; // 起步 14 元 + 2.5 元/km
      const cars = Math.ceil(travelers / 4);
      return Math.round(fare * cars);
    }
  }
}
