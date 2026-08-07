import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const dir = mkdtempSync(path.join(tmpdir(), "m48-sweep-"));
process.env.M48_DB_PATH = path.join(dir, "sweep.db");

const { get, nowIso, run, uuid } = await import("@/lib/db");
const { ensureAccount, getAccount, grantCredits, releaseCredits, reserveCredits } =
  await import("@/lib/credits/ledger");
const { sweepStuckJobs, hasActiveJob } = await import("@/lib/pipeline/sweeper");

let userId: string;

function makeJob(status: string, ageMinutes: number, credits = 100) {
  const jobId = uuid();
  const quoteId = uuid();
  const ts = new Date(Date.now() - ageMinutes * 60_000).toISOString();
  run(`insert into generation_quotes (id, user_id, model_plan_id, trip_days, quoted_credits, request_hash, created_at, expires_at)
       values (?,?,?,?,?,?,?,?)`,
    quoteId, userId, "quick", 3, credits, "h", ts, ts);
  reserveCredits(userId, jobId, credits);
  run(`insert into generation_jobs (id, user_id, quote_id, idempotency_key, status, stage, quoted_credits,
         model_plan_id, model_id, trip_request, created_at, started_at)
       values (?,?,?,?,?,?,?,?,?,?,?,?)`,
    jobId, userId, quoteId, uuid(), status, "gen_skeleton", credits,
    "quick", "deepseek-v4-flash", "{}", ts, status === "running" ? ts : null);
  return jobId;
}

before(() => {
  userId = uuid();
  run("insert into users (id, email, role, created_at) values (?,?,?,?)",
    userId, `${userId}@t.local`, "user", nowIso());
  ensureAccount(userId);
  grantCredits(userId, 5000, "test", uuid());
});

after(() => {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test("卡住 15 分钟以上的 running 任务被释放并标记失败", () => {
  const jobId = makeJob("running", 20);
  const before = getAccount(userId);
  assert.equal(before.reserved, 100, "冻结应先生效");

  const result = sweepStuckJobs();
  assert.equal(result.releasedRunning, 1);

  const after = getAccount(userId);
  assert.equal(after.reserved, 0, "冻结应被释放");
  assert.equal(after.available, before.available + 100, "Credits 应退回");

  const job = get<{ status: string; error_code: string }>(
    "select status, error_code from generation_jobs where id = ?", jobId);
  assert.equal(job!.status, "failed");
  assert.equal(job!.error_code, "E-INTERNAL-001");
});

test("正在正常运行的任务不被误伤", () => {
  const jobId = makeJob("running", 1); // 才 1 分钟
  const result = sweepStuckJobs();
  assert.equal(result.releasedRunning, 0);

  const job = get<{ status: string }>("select status from generation_jobs where id = ?", jobId);
  assert.equal(job!.status, "running", "新任务不应被扫掉");
  assert.equal(hasActiveJob(userId), true);

  // 收尾：连同冻结一起清掉，否则会污染后续用例的余额断言
  releaseCredits(userId, jobId, 100);
  run("update generation_jobs set status='failed' where id=?", jobId);
});

test("queued 超过 2 分钟未启动也会被释放", () => {
  const jobId = makeJob("queued", 5);
  const result = sweepStuckJobs();
  assert.equal(result.releasedQueued, 1);
  const job = get<{ status: string }>("select status from generation_jobs where id = ?", jobId);
  assert.equal(job!.status, "failed");
});

test("已成功但漏结算的任务被幂等补上", () => {
  const jobId = uuid();
  const quoteId = uuid();
  const ts = nowIso();
  run(`insert into generation_quotes (id, user_id, model_plan_id, trip_days, quoted_credits, request_hash, created_at, expires_at)
       values (?,?,?,?,?,?,?,?)`, quoteId, userId, "quick", 3, 100, "h", ts, ts);
  reserveCredits(userId, jobId, 100);
  // 模拟"写了成功状态但没记 settle 流水"
  run(`insert into generation_jobs (id, user_id, quote_id, idempotency_key, status, quoted_credits,
         model_plan_id, model_id, trip_request, created_at)
       values (?,?,?,?, 'succeeded', ?,?,?,?,?)`,
    jobId, userId, quoteId, uuid(), 100, "quick", "deepseek-v4-flash", "{}", ts);

  const before = getAccount(userId);
  assert.equal(before.reserved, 100);

  const result = sweepStuckJobs();
  assert.equal(result.settledMissing, 1);
  assert.equal(getAccount(userId).reserved, 0, "冻结应被结算掉");

  // 再扫一次不应重复结算
  assert.equal(sweepStuckJobs().settledMissing, 0);
});

test("扫描是幂等的：连续两次不产生额外变更", () => {
  const first = sweepStuckJobs();
  const second = sweepStuckJobs();
  assert.deepEqual(second, { releasedRunning: 0, releasedQueued: 0, settledMissing: 0 });
  assert.ok(first !== null);
});
