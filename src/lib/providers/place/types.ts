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
  getCityRoute(from: GeoPoint, to: GeoPoint, mode: CityRouteMode): Promise<RouteInfo>;
  getIntercityRoute(from: GeoPoint, to: GeoPoint): Promise<RouteInfo>;
  stayAreas(city: CityLocation): StayArea[];
}
