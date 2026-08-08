import { estimateCityMinutes, haversine } from "@/lib/geo";
import type { PlaceProvider, RouteInfo } from "@/lib/providers/place";
import type { Experience } from "./types";

export type RouteDeviationSource = "live" | "estimate" | "on_route" | "unavailable";

export interface RouteDeviation {
  distanceMeters: number | null;
  durationMinutes: number | null;
  source: RouteDeviationSource;
  provider: string | null;
  fetchedAt: string | null;
}

type RouteAnchor = { name: string; location: { lng: number; lat: number } };
type RouteProvider = Pick<PlaceProvider, "getCityRoute">;

/** Geocoders for the same city can differ slightly; this still counts as the same route point. */
const ON_ROUTE_TOLERANCE_METERS = 500;

interface Pair {
  key: string;
  from: RouteAnchor["location"];
  to: RouteAnchor["location"];
}

function pointKey(point: RouteAnchor["location"]): string {
  return `${point.lng.toFixed(5)},${point.lat.toFixed(5)}`;
}

function nearestRouteAnchor(
  point: RouteAnchor["location"],
  routeAnchors: RouteAnchor[],
): { anchor: RouteAnchor; straightMeters: number } | null {
  let best: { anchor: RouteAnchor; straightMeters: number } | null = null;
  for (const anchor of routeAnchors) {
    const straightMeters = haversine(anchor.location, point);
    if (!best || straightMeters < best.straightMeters) best = { anchor, straightMeters };
  }
  return best;
}

function fallbackRoute(pair: Pair): RouteInfo {
  const distanceMeters = haversine(pair.from, pair.to);
  return {
    distanceMeters,
    durationMinutes: estimateCityMinutes("driving", distanceMeters),
    sourceType: "estimate",
    provider: "haversine-fallback",
    fetchedAt: new Date().toISOString(),
  };
}

/**
 * Resolve the actual branch distance from the user's existing route.
 *
 * A multi-anchor experience often shares its first anchor with the route. The
 * old `min(any experience anchor, any route anchor)` calculation therefore
 * made Shanghai → Kunshan equal 0 km because Shanghai matched. We instead
 * discard anchors already on the route and route every genuinely new anchor
 * from its nearest existing route point.
 *
 * Coordinate pairs are deduplicated before calling the provider, so several
 * train choices on the same branch consume one Amap route lookup.
 */
export async function resolveRouteDeviations(
  experiences: Experience[],
  routeAnchors: RouteAnchor[],
  provider: RouteProvider,
): Promise<Map<string, RouteDeviation>> {
  const pairs = new Map<string, Pair>();
  const pairKeysByExperience = new Map<string, string[]>();
  const output = new Map<string, RouteDeviation>();

  for (const experience of experiences) {
    if (!experience.anchors.length || !routeAnchors.length) {
      output.set(experience.id, {
        distanceMeters: null, durationMinutes: null,
        source: "unavailable", provider: null, fetchedAt: null,
      });
      continue;
    }

    const keys: string[] = [];
    for (const point of experience.anchors) {
      const nearest = nearestRouteAnchor(point, routeAnchors);
      if (!nearest || nearest.straightMeters <= ON_ROUTE_TOLERANCE_METERS) continue;
      const key = `${pointKey(nearest.anchor.location)}>${pointKey(point)}`;
      pairs.set(key, { key, from: nearest.anchor.location, to: point });
      keys.push(key);
    }

    if (!keys.length) {
      output.set(experience.id, {
        distanceMeters: 0, durationMinutes: 0,
        source: "on_route", provider: null, fetchedAt: null,
      });
    } else {
      pairKeysByExperience.set(experience.id, [...new Set(keys)]);
    }
  }

  const routeByPair = new Map<string, RouteInfo>();
  await Promise.all([...pairs.values()].map(async (pair) => {
    try {
      routeByPair.set(pair.key, await provider.getCityRoute(pair.from, pair.to, "driving"));
    } catch {
      // Missing live data must never silently become 0. Keep an explicitly labelled estimate.
      routeByPair.set(pair.key, fallbackRoute(pair));
    }
  }));

  for (const [experienceId, keys] of pairKeysByExperience) {
    const routes = keys.map((key) => routeByPair.get(key)).filter((r): r is RouteInfo => Boolean(r));
    if (!routes.length) {
      output.set(experienceId, {
        distanceMeters: null, durationMinutes: null,
        source: "unavailable", provider: null, fetchedAt: null,
      });
      continue;
    }

    // If an experience has several off-route anchors, the farthest branch is the honest cost signal.
    const route = routes.reduce((largest, current) =>
      current.distanceMeters > largest.distanceMeters ? current : largest);
    output.set(experienceId, {
      distanceMeters: route.distanceMeters,
      durationMinutes: route.durationMinutes,
      source: route.sourceType === "live" ? "live" : "estimate",
      provider: route.provider,
      fetchedAt: route.fetchedAt,
    });
  }

  return output;
}
