import type { CityTier, GeoPoint, SourceType } from "@/lib/types/trip";

export interface CityLocation {
  name: string;
  adcode: string;
  tier: CityTier;
  location: GeoPoint;
}

export interface VerifiedPlace {
  poiId: string;
  name: string;
  category: string;
  tags: string[];
  location: GeoPoint;
  address: string;
  ticketCents: number;
  suggestedMinutes: number;
}

export interface RouteInfo {
  durationMinutes: number;
  distanceMeters: number;
  sourceType: SourceType;
  provider: string;
  fetchedAt: string;
  /** 公交接口返回的全程票价；没有可靠价格时不填，调用方必须明确标注估算。 */
  fareCents?: number;
}

export interface TransportHub {
  poiId: string;
  name: string;
  kind: "rail" | "airport";
  location: GeoPoint;
  address: string;
  /** POI 实际所在县级行政区代码，用来验证站点确实位于用户选择的县域。 */
  adcode: string;
  sourceType: SourceType;
  provider: string;
  fetchedAt: string;
}

export interface CityRouteContext {
  originAdcode?: string;
  destinationAdcode?: string;
}

export interface StayArea {
  name: string;
  reason: string;
}

export type CityRouteMode = "walking" | "transit" | "driving" | "taxi";

/** 规格书 §11.4 PlaceProvider */
export interface PlaceProvider {
  readonly id: string;
  readonly sourceType: SourceType;
  geocodeCity(name: string): Promise<CityLocation>;
  searchPois(city: CityLocation, interests: string[], limit: number): Promise<VerifiedPlace[]>;
  /** 按站名查真实交通枢纽；scope 存在时严格限制在该行政区。 */
  findTransportHub(name: string, scope?: CityLocation): Promise<TransportHub | null>;
  /** 返回行政区内真实存在的铁路站和运输机场，供县域无班次时逐站核验。 */
  searchTransportHubs(scope: CityLocation, limit: number): Promise<TransportHub[]>;
  getCityRoute(
    from: GeoPoint,
    to: GeoPoint,
    mode: CityRouteMode,
    context?: CityRouteContext,
  ): Promise<RouteInfo>;
  getIntercityRoute(from: GeoPoint, to: GeoPoint): Promise<RouteInfo>;
  stayAreas(city: CityLocation): StayArea[];
}
