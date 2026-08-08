import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { MysteryTicketOption, MysteryTransportDraw } from "@/lib/mystery/transport";
import type { MysteryTrialPool } from "@/lib/mystery/trial";
import type { RouteInfo } from "@/lib/providers/place";

const dir = mkdtempSync(path.join(tmpdir(), "m48-mystery-trial-"));
process.env.M48_DB_PATH = path.join(dir, "trial.db");

function ticket(id: string, mode: "highspeed_rail" | "flight"): MysteryTicketOption {
  return {
    id, mode, providerRef: id, departTime: "08:00", arriveTime: "10:00",
    durationMinutes: 120, vehicleMinutes: 120,
    amount: { kind: "exact", cents: 50_000 }, sourceType: "live", provider: "test",
    fetchedAt: "2026-08-09T00:00:00.000Z", bookingUrl: null,
    fromStation: null, toStation: null, seatName: null, availability: "有",
    note: null, segments: [], flightFare: null,
  };
}

const pool: MysteryTrialPool = {
  originCity: "上海", returnCity: "上海",
  departDate: "2026-09-01", returnDate: "2026-09-05", budgetCents: 500_000,
  routes: [
    {
      destinationCity: "北京",
      outbound: [ticket("G1", "highspeed_rail"), ticket("MU1", "flight")],
      inbound: [ticket("G2", "highspeed_rail"), ticket("MU2", "flight")],
    },
    {
      destinationCity: "成都",
      outbound: [ticket("D1", "highspeed_rail")],
      inbound: [ticket("D2", "highspeed_rail")],
    },
  ],
};

const draw: MysteryTransportDraw = {
  legs: [
    { legIndex: 0, fromCity: "上海", toCity: "北京", departDate: "2026-09-01", ticket: pool.routes[0].outbound[0] },
    { legIndex: 1, fromCity: "北京", toCity: "上海", departDate: "2026-09-05", ticket: pool.routes[0].inbound[0] },
  ],
};

function route(durationMinutes: number, distanceMeters: number, fareCents?: number): RouteInfo {
  return {
    durationMinutes, distanceMeters, fareCents,
    sourceType: "live", provider: "amap", fetchedAt: "2026-08-09T00:00:00.000Z",
  };
}

test("县域站点接驳优先可行的步行/公交，否则使用驾车", async () => {
  const { chooseCountyAccessRoute } = await import("@/lib/mystery/trial");
  assert.equal(chooseCountyAccessRoute(route(25, 1_800), route(20, 5_000), route(12, 4_500))?.mode, "walking");
  assert.equal(chooseCountyAccessRoute(route(50, 4_000), route(45, 18_000, 500), route(20, 16_000))?.mode, "transit");
  assert.equal(chooseCountyAccessRoute(null, route(120, 40_000), route(35, 36_000))?.mode, "taxi");
  assert.equal(chooseCountyAccessRoute(null, null, null), null);
});

async function setup() {
  const db = await import("@/lib/db");
  const userId = "trial-user";
  db.run("insert or ignore into users (id,email,role,created_at) values (?,?,?,?)",
    userId, "trial@example.test", "user", db.nowIso());
  return { ...db, userId };
}

function insertTrial(
  db: Awaited<ReturnType<typeof setup>>,
  id: string,
  status = "draft",
  confirmedAt: string | null = null,
) {
  const ts = db.nowIso();
  db.run(
    `insert into mystery_transport_trials
       (id,user_id,origin_city,return_city,depart_date,return_date,budget_cents,
        pool_json,current_draw_json,refreshes_used,confirmed_at,status,created_at,updated_at)
     values (?,?,?,?,?,?,?,?,?,0,?,?,?,?)`,
    id, db.userId, "上海", "上海", "2026-09-01", "2026-09-05", 500_000,
    JSON.stringify(pool), JSON.stringify(draw), confirmedAt, status, ts, ts,
  );
}

test("交通盲盒最多刷新 3 次，确认后服务端锁死刷新", async () => {
  const db = await setup();
  insertTrial(db, "trial-1");
  const store = await import("@/lib/mystery/trial-store");

  assert.equal(store.refreshMysteryTrial(db.userId, "trial-1").transport.refreshesUsed, 1);
  assert.equal(store.refreshMysteryTrial(db.userId, "trial-1").transport.refreshesUsed, 2);
  assert.equal(store.refreshMysteryTrial(db.userId, "trial-1").transport.refreshesUsed, 3);
  assert.throws(
    () => store.refreshMysteryTrial(db.userId, "trial-1"),
    (error: unknown) => (error as { code?: string }).code === "E-MYSTERY-003",
  );

  const confirmed = store.confirmMysteryTrial(db.userId, "trial-1");
  assert.equal(confirmed.transport.confirmed, true);
  assert.throws(
    () => store.refreshMysteryTrial(db.userId, "trial-1"),
    (error: unknown) => (error as { code?: string }).code === "E-MYSTERY-002",
  );
});

test("未结束的确认行程会阻止确认另一趟盲盒", async () => {
  const db = await setup();
  insertTrial(db, "trial-2");
  const store = await import("@/lib/mystery/trial-store");
  assert.throws(
    () => store.confirmMysteryTrial(db.userId, "trial-2"),
    (error: unknown) => (error as { code?: string }).code === "E-MYSTERY-001",
  );
});
