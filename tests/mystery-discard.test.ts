import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(path.join(tmpdir(), "m48-mystery-discard-"));
process.env.M48_DB_PATH = path.join(dir, "discard.db");

/**
 * 未确认就离开 = 当作没开过。
 *
 * ★ 这一组断言守的是一条**双向**的规则，两个方向都会出人命：
 *   删多了 → 用户开过盒的反馈没了（Discovery Hit 的测量数据，最贵的东西）；
 *   删少了 → 「我没开过」变成假话，列表里冒出他不认识的记录，
 *            而且那份普通行程会被一个僵尸草稿继续遮蔽。
 */

let seq = 0;
async function setup() {
  const db = await import("@/lib/db");
  const userId = `discard-user-${++seq}`;
  db.run("insert or ignore into users (id,email,role,created_at) values (?,?,?,?)",
    userId, `${userId}@example.test`, "user", db.nowIso());
  return { ...db, userId };
}

type Db = Awaited<ReturnType<typeof setup>>;

/**
 * 造一份真实行程 —— mystery_trips 的外键指向它。
 *
 * ★ 外键链是 itineraries → generation_jobs → generation_quotes → model_plans，
 *   而 node:sqlite 默认开着 foreign_keys，所以整条链都得真建出来。
 *   不图省事关掉外键：正因为外键是开的，「删盲盒不会连坐删掉行程」这条
 *   断言才有意义。
 */
function insertItinerary(db: Db, id: string): string {
  const ts = db.nowIso();
  const jobId = `job-${id}`;
  const quoteId = `quote-${id}`;
  const planId = db.get<{ id: string }>("select id from model_plans limit 1")!.id;
  db.run(
    `insert into generation_quotes
       (id,user_id,model_plan_id,trip_days,quoted_credits,request_hash,created_at,expires_at)
     values (?,?,?,3,1,?,?,?)`,
    quoteId, db.userId, planId, `hash-${id}`, ts, ts,
  );
  db.run(
    `insert into generation_jobs
       (id,user_id,quote_id,idempotency_key,status,quoted_credits,
        model_plan_id,model_id,trip_request,created_at)
     values (?,?,?,?,'succeeded',1,?,'test-model',?,?)`,
    jobId, db.userId, quoteId, `idem-${id}`, planId, "{}", ts,
  );
  db.run(
    `insert into itineraries
       (id,user_id,generation_job_id,trip_request,trip_plan,budget_mode,created_at,updated_at)
     values (?,?,?,?,?,'balanced',?,?)`,
    id, db.userId, jobId, "{}",
    JSON.stringify({ summary: { title: "测试", startDate: "2026-09-01", endDate: "2026-09-03", totalDays: 3 }, citySegments: [], days: [] }),
    ts, ts,
  );
  return id;
}

function insertTrip(db: Db, tripId: string, opts: {
  itineraryId: string;
  transportConfirmed?: boolean;
  boxOpened?: boolean;
}) {
  const ts = db.nowIso();
  db.run(
    `insert into mystery_trips (id,user_id,itinerary_id,status,created_at,updated_at)
     values (?,?,?,'active',?,?)`,
    tripId, db.userId, opts.itineraryId, ts, ts,
  );
  db.run(
    `insert into mystery_transport_state
       (trip_id,pool_json,current_draw_json,refreshes_used,confirmed_at,confirmed_draw_json,updated_at)
     values (?,?,?,0,?,?,?)`,
    // confirmed_at 与 confirmed_draw_json 有 CHECK：要么都空，要么都不空
    tripId, "{}", JSON.stringify({ legs: [] }),
    opts.transportConfirmed ? ts : null,
    opts.transportConfirmed ? JSON.stringify({ legs: [] }) : null,
    ts,
  );
  db.run(
    `insert into mystery_boxes
       (id,trip_id,seq,day_index,unlock_at,primary_ref,teaser,fit_score,tier,opened_at,created_at)
     values (?,?,0,0,?,?,?,50,'main',?,?)`,
    `${tripId}-box`, tripId, ts, "activity:0:0", "🎁",
    opts.boxOpened ? ts : null, ts,
  );
}

function insertTrial(db: Db, id: string, confirmed = false) {
  const ts = db.nowIso();
  db.run(
    `insert into mystery_transport_trials
       (id,user_id,origin_city,return_city,depart_date,return_date,budget_cents,
        pool_json,current_draw_json,refreshes_used,confirmed_at,status,created_at,updated_at)
     values (?,?,'上海','上海','2026-09-01','2026-09-05',500000,?,?,0,?,?,?,?)`,
    id, db.userId, "{}", JSON.stringify({ legs: [] }),
    confirmed ? ts : null, confirmed ? "active" : "draft", ts, ts,
  );
}

const count = (db: Db, sql: string, ...p: unknown[]) =>
  db.get<{ n: number }>(sql, ...p)!.n;

test("★ 未确认的交通盲盒：返回之后整行消失，不是标记成「已放弃」", async () => {
  const db = await setup();
  const { discardMysteryDraft } = await import("@/lib/mystery/discard");
  insertTrial(db, "t-draft");

  assert.equal(discardMysteryDraft(db.userId, "t-draft"), "discarded");
  assert.equal(
    count(db, "select count(*) n from mystery_transport_trials where id = ?", "t-draft"),
    0,
    "草稿必须被删掉；留一行写着 abandoned 一样会出现在列表里",
  );
});

test("已确认的交通盲盒不会被返回删掉", async () => {
  const db = await setup();
  const { discardMysteryDraft } = await import("@/lib/mystery/discard");
  insertTrial(db, "t-confirmed", true);

  assert.equal(discardMysteryDraft(db.userId, "t-confirmed"), "committed");
  assert.equal(count(db, "select count(*) n from mystery_transport_trials where id = ?", "t-confirmed"), 1);
});

test("★ 未确认的完整盲盒：盒子和交通状态一起删干净，不留孤儿行", async () => {
  const db = await setup();
  const { discardMysteryDraft } = await import("@/lib/mystery/discard");
  insertItinerary(db, "itin-1");
  insertTrip(db, "trip-draft", { itineraryId: "itin-1" });

  assert.equal(discardMysteryDraft(db.userId, "trip-draft"), "discarded");
  assert.equal(count(db, "select count(*) n from mystery_trips where id = ?", "trip-draft"), 0);
  assert.equal(count(db, "select count(*) n from mystery_boxes where trip_id = ?", "trip-draft"), 0);
  assert.equal(count(db, "select count(*) n from mystery_transport_state where trip_id = ?", "trip-draft"), 0);
  // 行程本身是用户的资产，绝不能跟着盲盒一起删
  assert.equal(count(db, "select count(*) n from itineraries where id = ?", "itin-1"), 1);
});

test("★★ 开过盒的行程绝不删 —— 哪怕交通还没确认", async () => {
  const db = await setup();
  const { discardMysteryDraft, discardMysteryDrafts } = await import("@/lib/mystery/discard");
  insertItinerary(db, "itin-2");
  insertTrip(db, "trip-opened", { itineraryId: "itin-2", transportConfirmed: false, boxOpened: true });

  assert.equal(discardMysteryDraft(db.userId, "trip-opened"), "committed");
  discardMysteryDrafts(db.userId); // 批量清扫也必须绕开它
  assert.equal(
    count(db, "select count(*) n from mystery_boxes where trip_id = ? and opened_at is not null", "trip-opened"),
    1,
    "开盒瞬间的反馈是 Discovery Hit 的唯一测量数据，任何清理都不能碰",
  );
});

test("★ 草稿被清掉之后，那份普通行程不再被遮蔽", async () => {
  const db = await setup();
  const { discardMysteryDrafts } = await import("@/lib/mystery/discard");
  const { activeMysteryTripId } = await import("@/lib/mystery/access");
  insertItinerary(db, "itin-3");
  insertTrip(db, "trip-masking", { itineraryId: "itin-3" });

  assert.equal(activeMysteryTripId(db.userId, "itin-3"), "trip-masking");
  discardMysteryDrafts(db.userId);
  assert.equal(
    activeMysteryTripId(db.userId, "itin-3"), null,
    "僵尸草稿会让用户的普通行程一直看不到活动",
  );
});

test("★ 删不动别人的草稿", async () => {
  const a = await setup();
  const b = await setup();
  const { discardMysteryDraft, discardMysteryDrafts } = await import("@/lib/mystery/discard");
  insertTrial(a, "t-owned");

  assert.equal(discardMysteryDraft(b.userId, "t-owned"), "missing");
  discardMysteryDrafts(b.userId);
  assert.equal(count(a, "select count(*) n from mystery_transport_trials where id = ?", "t-owned"), 1);
});

test("丢弃是幂等的：同一个 id 删两次不会报错", async () => {
  const db = await setup();
  const { discardMysteryDraft } = await import("@/lib/mystery/discard");
  insertTrial(db, "t-twice");

  assert.equal(discardMysteryDraft(db.userId, "t-twice"), "discarded");
  assert.equal(discardMysteryDraft(db.userId, "t-twice"), "missing");
});

/*
 * ★ 每个用户只能有一个 status='active' 的 mystery_trips（唯一索引
 *   mystery_trips_one_active），所以「一个已确认的行程 + 一个草稿行程」
 *   这种状态根本不存在 —— 跨种类才构造得出来。
 */
test("批量清扫混着两种盲盒时，只删草稿那一份", async () => {
  const db = await setup();
  const { discardMysteryDrafts } = await import("@/lib/mystery/discard");
  insertTrial(db, "t-keep", true);          // 已确认的交通盲盒
  insertItinerary(db, "itin-4");
  insertTrip(db, "trip-drop", { itineraryId: "itin-4" }); // 未确认的完整盲盒

  assert.equal(discardMysteryDrafts(db.userId), 1);
  assert.equal(count(db, "select count(*) n from mystery_transport_trials where id = ?", "t-keep"), 1);
  assert.equal(count(db, "select count(*) n from mystery_trips where id = ?", "trip-drop"), 0);
});

test("已确认交通的完整盲盒扛得住批量清扫", async () => {
  const db = await setup();
  const { discardMysteryDrafts } = await import("@/lib/mystery/discard");
  insertItinerary(db, "itin-5");
  insertTrip(db, "trip-keep", { itineraryId: "itin-5", transportConfirmed: true });

  assert.equal(discardMysteryDrafts(db.userId), 0);
  assert.equal(count(db, "select count(*) n from mystery_trips where id = ?", "trip-keep"), 1);
});

/**
 * ★ 清扫必须把「一个用户只能有一个进行中盲盒」的名额还回去。
 *   之前标记成 'abandoned' 也能腾出名额（唯一索引只管 active），
 *   但删掉才同时满足「列表里看不见」。这条断言把两件事一起钉住。
 */
test("★ 草稿被清掉后能立刻再开一份新的", async () => {
  const db = await setup();
  const { discardMysteryDrafts } = await import("@/lib/mystery/discard");
  insertItinerary(db, "itin-6");
  insertTrip(db, "trip-first", { itineraryId: "itin-6" });

  discardMysteryDrafts(db.userId);
  insertTrip(db, "trip-second", { itineraryId: "itin-6" }); // 不该撞唯一索引
  assert.equal(count(db, "select count(*) n from mystery_trips where user_id = ?", db.userId), 1);
});
