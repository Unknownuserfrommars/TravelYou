import { z } from "zod";
import { findCity, type CityOption } from "@/lib/cities";
import { haversine } from "@/lib/geo";
import type { CityLocation } from "@/lib/providers/place";
import type { TripRequest } from "@/lib/types/trip";

export const MIN_EXPANSION_TRIP_DAYS = 5;
export const MAX_EXPANSION_DISTANCE_METERS = 350_000;

export const zNearbyCityExpansion = z.object({
  cities: z.array(z.string().min(1).max(30)).max(2).default([]),
});

export function shouldExpandNearbyCities(
  request: Pick<TripRequest, "allowNearbyCityExpansion" | "cities">,
  totalDays: number,
): boolean {
  return request.allowNearbyCityExpansion === true
    && request.cities.length === 1
    && totalDays >= MIN_EXPANSION_TRIP_DAYS;
}

export interface VerifiedExpandedCity {
  city: CityOption;
  location: CityLocation;
  distanceMeters: number;
}

/**
 * AI 只负责提出候选；正式城市身份、可地理编码性和“周边”距离由服务端验证。
 */
export async function verifyNearbyCitySuggestions(input: {
  baseLocation: CityLocation;
  suggestions: string[];
  excludedCodes: Set<string>;
  maxCities: number;
  geocode: (name: string) => Promise<CityLocation>;
}): Promise<VerifiedExpandedCity[]> {
  const accepted: VerifiedExpandedCity[] = [];
  const seen = new Set(input.excludedCodes);

  for (const suggestion of input.suggestions) {
    if (accepted.length >= input.maxCities) break;
    const city = findCity(suggestion);
    if (!city || seen.has(city.code)) continue;
    try {
      const location = await input.geocode(city.name);
      const distanceMeters = haversine(input.baseLocation.location, location.location);
      if (distanceMeters <= 0 || distanceMeters > MAX_EXPANSION_DISTANCE_METERS) continue;
      accepted.push({ city, location, distanceMeters });
      seen.add(city.code);
    } catch {
      // 无法由地点数据源核验的 AI 建议不能进入正式行程。
    }
  }
  return accepted;
}
