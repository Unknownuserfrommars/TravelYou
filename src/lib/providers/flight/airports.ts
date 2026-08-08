import { haversine } from "@/lib/geo";
import type { GeoPoint } from "@/lib/types/trip";
import { CITY_IATA } from "./city-codes";

/**
 * 有民航机场的城市及其坐标。
 *
 * ★ 坐标写死在这里，是为了让「找最近的机场城市」变成纯计算，零 API 调用。
 *   若改成对每个候选城市调一次高德地理编码，一次生成就会多出十几次请求，
 *   而这份表几乎不变。
 *
 * 坐标是城市中心（不是机场），因为我们要算的是「从出发城到该城的地面距离」。
 */
const CITY_POINTS: Record<string, GeoPoint> = {
  北京: { lng: 116.4075, lat: 39.9040 }, 上海: { lng: 121.4737, lat: 31.2304 },
  广州: { lng: 113.2644, lat: 23.1291 }, 深圳: { lng: 114.0579, lat: 22.5431 },
  成都: { lng: 104.0665, lat: 30.5723 }, 杭州: { lng: 120.1551, lat: 30.2741 },
  西安: { lng: 108.9402, lat: 34.3416 }, 重庆: { lng: 106.5516, lat: 29.5630 },
  昆明: { lng: 102.8329, lat: 24.8801 }, 南京: { lng: 118.7674, lat: 32.0415 },
  天津: { lng: 117.1902, lat: 39.1256 }, 青岛: { lng: 120.3826, lat: 36.0671 },
  厦门: { lng: 118.0894, lat: 24.4798 }, 长沙: { lng: 112.9388, lat: 28.2278 },
  武汉: { lng: 114.3055, lat: 30.5928 }, 郑州: { lng: 113.6254, lat: 34.7466 },
  三亚: { lng: 109.5082, lat: 18.2479 }, 海口: { lng: 110.1999, lat: 20.0444 },
  大连: { lng: 121.6147, lat: 38.9140 }, 沈阳: { lng: 123.4315, lat: 41.8057 },
  哈尔滨: { lng: 126.5349, lat: 45.8038 }, 长春: { lng: 125.3235, lat: 43.8171 },
  济南: { lng: 117.0009, lat: 36.6758 }, 福州: { lng: 119.2965, lat: 26.0745 },
  贵阳: { lng: 106.6302, lat: 26.6477 }, 南宁: { lng: 108.3665, lat: 22.8170 },
  兰州: { lng: 103.8343, lat: 36.0611 }, 乌鲁木齐: { lng: 87.6168, lat: 43.8256 },
  拉萨: { lng: 91.1409, lat: 29.6456 }, 西宁: { lng: 101.7782, lat: 36.6171 },
  银川: { lng: 106.2309, lat: 38.4872 }, 呼和浩特: { lng: 111.7519, lat: 40.8414 },
  太原: { lng: 112.5489, lat: 37.8706 }, 合肥: { lng: 117.2272, lat: 31.8206 },
  南昌: { lng: 115.8921, lat: 28.6765 }, 温州: { lng: 120.6994, lat: 27.9944 },
  宁波: { lng: 121.5440, lat: 29.8683 }, 无锡: { lng: 120.3119, lat: 31.4912 },
  珠海: { lng: 113.5767, lat: 22.2707 }, 桂林: { lng: 110.2900, lat: 25.2736 },
  丽江: { lng: 100.2330, lat: 26.8721 }, 大理: { lng: 100.2676, lat: 25.6065 },
  张家界: { lng: 110.4792, lat: 29.1274 }, 敦煌: { lng: 94.6618, lat: 40.1421 },
  喀什: { lng: 75.9898, lat: 39.4677 }, 漠河: { lng: 122.5397, lat: 52.9721 },
  香港: { lng: 114.1694, lat: 22.3193 },
  澳门: { lng: 113.5439, lat: 22.1987 }, 台北: { lng: 121.5654, lat: 25.0330 },
};

export interface AirportCity {
  name: string;
  iata: string;
  location: GeoPoint;
}

export const AIRPORT_CITIES: AirportCity[] = Object.entries(CITY_IATA)
  .filter(([name]) => CITY_POINTS[name])
  .map(([name, iata]) => ({ name, iata, location: CITY_POINTS[name] }));

export interface NearbyAirport extends AirportCity {
  /** 距目标城市的直线距离（米） */
  distanceMeters: number;
}

/**
 * 找目标点附近的机场城市，按距离升序。
 *
 * @param excludeName 排除掉城市自身（它若有机场，直飞策略已经覆盖）
 */
export function nearbyAirportCities(
  point: GeoPoint,
  maxMeters: number,
  limit: number,
  excludeName?: string,
): NearbyAirport[] {
  const exclude = excludeName?.trim();
  return AIRPORT_CITIES
    .filter((city) => city.name !== exclude)
    .map((city) => ({ ...city, distanceMeters: haversine(point, city.location) }))
    .filter((city) => city.distanceMeters <= maxMeters)
    .sort((a, b) => a.distanceMeters - b.distanceMeters)
    .slice(0, limit);
}
