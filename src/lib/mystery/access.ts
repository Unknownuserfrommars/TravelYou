import { get } from "@/lib/db";
import type { IntercityLeg, TripPlan } from "@/lib/types/trip";

/**
 * Return the active mystery wrapper for an itinerary, if one exists.
 *
 * This is the guard used by the ordinary itinerary APIs. Once a trip is
 * wrapped as a mystery, those endpoints must not keep returning the complete
 * activity plan or the server-side reveal boundary becomes meaningless.
 */
export function activeMysteryTripId(userId: string, itineraryId: string): string | null {
  const row = get<{ id: string }>(
    `select id from mystery_trips
      where user_id = ? and itinerary_id = ? and status = 'active'
      order by created_at desc limit 1`,
    userId, itineraryId,
  );
  return row?.id ?? null;
}

export interface MysteryTransportView {
  title: string;
  startDate: string;
  endDate: string;
  totalDays: number;
  cities: string[];
  legs: IntercityLeg[];
}

/** Only the booking-critical cross-city layer is safe before boxes open. */
export function projectMysteryTransport(plan: TripPlan): MysteryTransportView {
  return {
    title: plan.summary.title,
    startDate: plan.summary.startDate,
    endDate: plan.summary.endDate,
    totalDays: plan.summary.totalDays,
    cities: plan.citySegments.map((city) => city.cityName),
    legs: plan.intercityLegs,
  };
}
