import { all, get, nowIso, run } from "@/lib/db";
import type { TripPlan } from "@/lib/types/trip";
import {
  MAX_TRANSPORT_REFRESHES,
  drawTransport,
  fallbackTransportPool,
  type MysteryTransportDraw,
  type MysteryTransportDrawLeg,
} from "./transport";

function chinaToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** 到返程日次日自动结束，避免漏开盒导致用户永久被旧行程锁住。 */
export function completeExpiredMysteryTrips(userId: string, today = chinaToday()): number {
  const rows = all<{ id: string; trip_plan: string }>(
    `select t.id, i.trip_plan
       from mystery_trips t join itineraries i on i.id = t.itinerary_id
      where t.user_id = ? and t.status = 'active'`,
    userId,
  );
  let completed = 0;
  for (const row of rows) {
    try {
      const plan = JSON.parse(row.trip_plan) as { summary?: { endDate?: string } };
      if (!plan.summary?.endDate || plan.summary.endDate >= today) continue;
      run(
        "update mystery_trips set status = 'completed', updated_at = ? where id = ? and status = 'active'",
        nowIso(), row.id,
      );
      completed++;
    } catch {
      // 数据损坏不应自动解除锁定；详情读取会给出明确的数据错误。
    }
  }
  return completed;
}

/** 已确认交通或已经开过盒的行程才进入不可更换状态。 */
export function lockedMysteryTripId(userId: string): string | null {
  completeExpiredMysteryTrips(userId);
  return get<{ id: string }>(
    `select t.id from mystery_trips t
      left join mystery_transport_state s on s.trip_id = t.id
      where t.user_id = ? and t.status = 'active'
        and (s.confirmed_at is not null or exists (
          select 1 from mystery_boxes b where b.trip_id = t.id and b.opened_at is not null
        ))
      order by t.created_at desc limit 1`,
    userId,
  )?.id ?? null;
}

/** 重置只废弃尚未确认、也从未开盒的草稿。 */
export function abandonUnconfirmedMysteryTrips(userId: string, at = nowIso()): number {
  return Number(run(
    `update mystery_trips
        set status = 'abandoned', updated_at = ?
      where user_id = ? and status = 'active'
        and not exists (
          select 1 from mystery_transport_state s
           where s.trip_id = mystery_trips.id and s.confirmed_at is not null
        )
        and not exists (
          select 1 from mystery_boxes b
           where b.trip_id = mystery_trips.id and b.opened_at is not null
        )`,
    at, userId,
  ).changes);
}

/** 普通行程接口的遮蔽守卫。 */
export function activeMysteryTripId(userId: string, itineraryId: string): string | null {
  completeExpiredMysteryTrips(userId);
  return get<{ id: string }>(
    `select id from mystery_trips
      where user_id = ? and itinerary_id = ? and status = 'active'
      order by created_at desc limit 1`,
    userId, itineraryId,
  )?.id ?? null;
}

export interface MysteryTransportView {
  title: string;
  startDate: string;
  endDate: string;
  totalDays: number;
  cities: string[];
  legs: MysteryTransportDrawLeg[];
  refreshesUsed: number;
  refreshesRemaining: number;
  confirmedAt: string | null;
  confirmed: boolean;
}

/** Only the booking-critical cross-city layer is safe before boxes open. */
export function projectMysteryTransport(
  plan: TripPlan,
  draw: MysteryTransportDraw | null = null,
  refreshesUsed = 0,
  confirmedAt: string | null = null,
): MysteryTransportView {
  const visible = draw ?? drawTransport(fallbackTransportPool(plan), null, () => 0);
  return {
    title: plan.summary.title,
    startDate: plan.summary.startDate,
    endDate: plan.summary.endDate,
    totalDays: plan.summary.totalDays,
    cities: plan.citySegments.map((city) => city.cityName),
    legs: visible.legs,
    refreshesUsed,
    refreshesRemaining: Math.max(0, MAX_TRANSPORT_REFRESHES - refreshesUsed),
    confirmedAt,
    confirmed: Boolean(confirmedAt),
  };
}
