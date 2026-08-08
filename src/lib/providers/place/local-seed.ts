import { AppError } from "@/lib/errors";
import {
  estimateCityMinutes,
  estimateIntercityMinutes,
  haversine,
  pickIntercityMode,
} from "@/lib/geo";
import type { GeoPoint } from "@/lib/types/trip";
import { findSeedCity, SEED_CITY_NAMES } from "./seed-data";
import type {
  CityLocation, CityRouteContext, CityRouteMode, PlaceProvider, RouteInfo, StayArea,
  TransportHub, VerifiedPlace,
} from "./types";

/**
 * 离线 POI Provider。未配置 AMAP_WEB_SERVICE_KEY 时使用。
 * 所有输出 sourceType = "seed"，管线会据此附加 W-POI-SEED 警告。
 */
export class LocalSeedPlaceProvider implements PlaceProvider {
  readonly id = "local-seed";
  readonly sourceType = "seed" as const;

  async geocodeCity(name: string): Promise<CityLocation> {
    const found = findSeedCity(name);
    if (!found) {
      throw new AppError(
        "E-PLACE-001",
        `离线数据集未收录「${name}」。已收录：${SEED_CITY_NAMES.join("、")}`,
      );
    }
    return {
      name: found.key,
      adcode: found.city.adcode,
      tier: found.city.tier,
      location: { lng: found.city.lng, lat: found.city.lat },
    };
  }

  async searchPois(city: CityLocation, interests: string[], limit: number): Promise<VerifiedPlace[]> {
    const found = findSeedCity(city.name);
    if (!found) throw new AppError("E-PLACE-001", city.name);

    const wanted = new Set(interests);
    const scored = found.city.pois.map((poi) => {
      const hits = poi.tags.filter((t) => wanted.has(t)).length;
      return { poi, score: hits };
    });

    // 优先命中兴趣的 POI；不足时用其余高知名度条目补齐到 limit
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map(({ poi }) => ({
      poiId: poi.poiId,
      name: poi.name,
      category: poi.category,
      tags: poi.tags,
      location: { lng: poi.lng, lat: poi.lat },
      address: poi.address,
      ticketCents: poi.ticketCents,
      suggestedMinutes: poi.suggestedMinutes,
    }));
  }

  async findTransportHub(_name: string, _scope?: CityLocation): Promise<TransportHub | null> {
    // 离线种子不维护全国车站/机场坐标，不能伪装成已核验站点。
    return null;
  }

  async searchTransportHubs(_scope: CityLocation, _limit: number): Promise<TransportHub[]> {
    return [];
  }

  async getCityRoute(
    from: GeoPoint,
    to: GeoPoint,
    mode: CityRouteMode,
    _context?: CityRouteContext,
  ): Promise<RouteInfo> {
    const distanceMeters = haversine(from, to);
    return {
      distanceMeters,
      durationMinutes: estimateCityMinutes(mode, distanceMeters),
      sourceType: "estimate",
      provider: this.id,
      fetchedAt: new Date().toISOString(),
    };
  }

  async getIntercityRoute(from: GeoPoint, to: GeoPoint): Promise<RouteInfo> {
    const distanceMeters = haversine(from, to);
    const mode = pickIntercityMode(distanceMeters);
    return {
      distanceMeters,
      durationMinutes: estimateIntercityMinutes(mode, distanceMeters),
      sourceType: "estimate",
      provider: this.id,
      fetchedAt: new Date().toISOString(),
    };
  }

  stayAreas(city: CityLocation): StayArea[] {
    return findSeedCity(city.name)?.city.stayAreas ?? [];
  }
}
