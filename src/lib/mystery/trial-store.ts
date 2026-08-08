import { all, get, nowIso, run, tx, uuid } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { findAdministrativeLevelOne } from "@/lib/cities";
import { daysBetween } from "@/lib/types/trip";
import { abandonUnconfirmedMysteryTrips, lockedMysteryTripId } from "./access";
import { MAX_TRANSPORT_REFRESHES, parseTransportDraw } from "./transport";
import {
  buildMysteryTrialPool,
  drawMysteryTrial,
  mysteryTrialHasAlternative,
  parseMysteryTrialPool,
  type MysteryTrialPlace,
} from "./trial";
import type { TripView } from "./store";

interface TrialRow {
  id: string;
  user_id: string;
  origin_city: string;
  return_city: string;
  depart_date: string;
  return_date: string;
  budget_cents: number;
  pool_json: string;
  current_draw_json: string;
  refreshes_used: number;
  confirmed_at: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

function chinaToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

export function completeExpiredMysteryTrials(userId: string, today = chinaToday()): number {
  return Number(run(
    `update mystery_transport_trials
        set status = 'completed', updated_at = ?
      where user_id = ? and status = 'active' and return_date < ?`,
    nowIso(), userId, today,
  ).changes);
}

export function activeMysteryTrialId(userId: string): string | null {
  completeExpiredMysteryTrials(userId);
  return get<{ id: string }>(
    `select id from mystery_transport_trials
      where user_id = ? and status = 'active'
      order by created_at desc limit 1`,
    userId,
  )?.id ?? null;
}

export function isMysteryTrial(userId: string, id: string): boolean {
  return Boolean(get(
    "select 1 ok from mystery_transport_trials where id = ? and user_id = ?",
    id, userId,
  ));
}

function ownedTrial(userId: string, id: string): TrialRow {
  const row = get<TrialRow>(
    "select * from mystery_transport_trials where id = ? and user_id = ?",
    id, userId,
  );
  if (!row) throw new AppError("E-JOB-404");
  return row;
}

function toView(row: TrialRow): TripView {
  const draw = parseTransportDraw(row.current_draw_json);
  if (!draw) throw new AppError("E-INTERNAL-001", "交通盲盒数据不合法");
  const destination = draw.legs[0]?.toCity;
  return {
    trip: { id: row.id, status: row.status, itineraryId: null, trial: true },
    transport: {
      title: destination ? `${destination}交通盲盒` : "交通盲盒测试",
      startDate: row.depart_date,
      endDate: row.return_date,
      totalDays: daysBetween(row.depart_date, row.return_date),
      cities: [row.origin_city, destination, row.return_city].filter((city): city is string => Boolean(city)),
      legs: draw.legs,
      refreshesUsed: row.refreshes_used,
      refreshesRemaining: Math.max(0, MAX_TRANSPORT_REFRESHES - row.refreshes_used),
      confirmedAt: row.confirmed_at,
      confirmed: Boolean(row.confirmed_at),
    },
    boxes: [],
    openedCount: 0,
    totalCount: 0,
  };
}

export function getMysteryTrialView(userId: string, id: string): TripView {
  completeExpiredMysteryTrials(userId);
  return toView(ownedTrial(userId, id));
}

export async function createMysteryTrial(userId: string, input: {
  origin: MysteryTrialPlace;
  returnPlace?: MysteryTrialPlace;
  departDate: string;
  returnDate: string;
  budgetCents: number;
}): Promise<TripView> {
  completeExpiredMysteryTrials(userId);
  if (lockedMysteryTripId(userId) || activeMysteryTrialId(userId)) {
    throw new AppError("E-MYSTERY-001");
  }
  const normalizePlace = (place: MysteryTrialPlace): MysteryTrialPlace => {
    const city = findAdministrativeLevelOne(place.cityName);
    if (!city || city.code !== place.cityCode) throw new AppError("E-INPUT-006");
    if (!place.areaName && !place.areaCode) {
      return { cityName: city.name, cityCode: city.code };
    }
    if (!place.areaName || !place.areaCode) throw new AppError("E-INPUT-006");
    const area = city.areas.find((candidate) =>
      candidate.name === place.areaName && candidate.code === place.areaCode);
    if (!area) throw new AppError("E-INPUT-006");
    return {
      cityName: city.name,
      cityCode: city.code,
      areaName: area.name,
      areaCode: area.code,
    };
  };
  const origin = normalizePlace(input.origin);
  const returnPlace = normalizePlace(input.returnPlace ?? origin);
  const originCity = origin.areaName ?? origin.cityName;
  const returnCity = returnPlace.areaName ?? returnPlace.cityName;
  if (!originCity || !/^\d{4}-\d{2}-\d{2}$/u.test(input.departDate)
    || !/^\d{4}-\d{2}-\d{2}$/u.test(input.returnDate)
    || input.returnDate < input.departDate
    || !Number.isInteger(input.budgetCents) || input.budgetCents <= 0) {
    throw new AppError("E-INPUT-006");
  }

  const pool = await buildMysteryTrialPool({
    originPlace: origin,
    returnPlace,
    departDate: input.departDate,
    returnDate: input.returnDate,
    budgetCents: input.budgetCents,
  });
  const draw = drawMysteryTrial(pool);
  if (!draw.legs.length) throw new AppError("E-MYSTERY-005");
  const id = uuid();
  const ts = nowIso();
  tx(() => {
    if (lockedMysteryTripId(userId)
      || get("select 1 ok from mystery_transport_trials where user_id = ? and status = 'active'", userId)) {
      throw new AppError("E-MYSTERY-001");
    }
    abandonUnconfirmedMysteryTrips(userId, ts);
    // “重新测试”只废弃尚未确认的草稿，历史和已确认行程都保留。
    run(
      `update mystery_transport_trials set status = 'abandoned', updated_at = ?
        where user_id = ? and status = 'draft'`,
      ts, userId,
    );
    run(
      `insert into mystery_transport_trials
         (id, user_id, origin_city, return_city, depart_date, return_date,
          budget_cents, pool_json, current_draw_json, refreshes_used,
          confirmed_at, status, created_at, updated_at)
       values (?,?,?,?,?,?,?,?,?,0,null,'draft',?,?)`,
      id, userId, originCity, returnCity, input.departDate, input.returnDate,
      input.budgetCents, JSON.stringify(pool), JSON.stringify(draw), ts, ts,
    );
  });
  return getMysteryTrialView(userId, id);
}

export function refreshMysteryTrial(userId: string, id: string): TripView {
  return tx(() => {
    const row = ownedTrial(userId, id);
    if (row.confirmed_at || row.status !== "draft") throw new AppError("E-MYSTERY-002");
    if (row.refreshes_used >= MAX_TRANSPORT_REFRESHES) throw new AppError("E-MYSTERY-003");
    const pool = parseMysteryTrialPool(row.pool_json);
    const current = parseTransportDraw(row.current_draw_json);
    if (!pool || !current) throw new AppError("E-INTERNAL-001", "交通盲盒数据不合法");
    if (!mysteryTrialHasAlternative(pool, current)) throw new AppError("E-MYSTERY-005");
    const next = drawMysteryTrial(pool, current);
    run(
      `update mystery_transport_trials
          set current_draw_json = ?, refreshes_used = refreshes_used + 1, updated_at = ?
        where id = ?`,
      JSON.stringify(next), nowIso(), id,
    );
    return toView(ownedTrial(userId, id));
  });
}

export function confirmMysteryTrial(userId: string, id: string): TripView {
  return tx(() => {
    const row = ownedTrial(userId, id);
    if (row.confirmed_at) return toView(row);
    if (row.status !== "draft") throw new AppError("E-MYSTERY-002");
    if (lockedMysteryTripId(userId) || activeMysteryTrialId(userId)) {
      throw new AppError("E-MYSTERY-001");
    }
    const ts = nowIso();
    run(
      `update mystery_transport_trials
          set confirmed_at = ?, status = 'active', updated_at = ?
        where id = ? and status = 'draft'`,
      ts, ts, id,
    );
    return toView(ownedTrial(userId, id));
  });
}

export function listMysteryTrials(userId: string) {
  completeExpiredMysteryTrials(userId);
  return all<TrialRow>(
    `select * from mystery_transport_trials
      where user_id = ? order by created_at desc`,
    userId,
  ).map((row) => ({
    id: row.id,
    itineraryId: null,
    status: row.status,
    createdAt: row.created_at,
    total: 0,
    opened: 0,
    confirmedAt: row.confirmed_at,
    trial: true,
    originCity: row.origin_city,
    returnCity: row.return_city,
    startDate: row.depart_date,
    endDate: row.return_date,
  }));
}
