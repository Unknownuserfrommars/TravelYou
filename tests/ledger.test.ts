import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

// ★ 必须在 import @/lib/db 之前设置，模块加载即读取该变量
const dir = mkdtempSync(path.join(tmpdir(), "m48-test-"));
process.env.M48_DB_PATH = path.join(dir, "ledger.db");

const { getDb, nowIso, run, uuid } = await import("@/lib/db");
const {
  ensureAccount, getAccount, grantCredits, listLedger,
  redeemCode, releaseCredits, reserveCredits, settleCredits, refundGeneration,
} = await import("@/lib/credits/ledger");

let userId: string;

before(() => {
  userId = uuid();
  run("insert into users (id, email, role, created_at) values (?,?,?,?)",
    userId, `${userId}@test.local`, "user", nowIso());
  ensureAccount(userId);
});

after(() => {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows 文件占用，忽略 */ }
});

test("发放：余额增加且写入一条流水", () => {
  const acct = grantCredits(userId, 200, "新用户赠送", `welcome:${userId}`);
  assert.equal(acct.available, 200);
  assert.equal(acct.reserved, 0);
  assert.equal(listLedger(userId).filter((l) => l.type === "grant").length, 1);
});

test("发放幂等：同一 refId 重复调用不会重复入账", () => {
  const before = getAccount(userId).available;
  grantCredits(userId, 200, "新用户赠送", `welcome:${userId}`);
  assert.equal(getAccount(userId).available, before, "重复发放不应改变余额");
});

test("冻结：available 减、reserved 增", () => {
  const jobId = uuid();
  const acct = reserveCredits(userId, jobId, 100);
  assert.equal(acct.available, 100);
  assert.equal(acct.reserved, 100);
});

test("余额不足时抛 E-CREDIT-001，且账户不变", () => {
  const before = getAccount(userId);
  assert.throws(
    () => reserveCredits(userId, uuid(), 999_999),
    (e: Error) => e.message.includes("E-CREDIT-001"),
  );
  const after = getAccount(userId);
  assert.equal(after.available, before.available);
  assert.equal(after.reserved, before.reserved);
});

test("结算：reserved 归零，available 不回补", () => {
  const jobId = uuid();
  reserveCredits(userId, jobId, 50);
  const beforeAvailable = getAccount(userId).available;
  const acct = settleCredits(userId, jobId, 50);
  assert.equal(acct.available, beforeAvailable, "结算不回补 available");
  assert.equal(acct.reserved, 100, "只释放本次冻结");
});

test("结算幂等：重复结算被唯一索引拦截", () => {
  const jobId = uuid();
  reserveCredits(userId, jobId, 20);
  const first = settleCredits(userId, jobId, 20);
  const second = settleCredits(userId, jobId, 20);
  assert.equal(second.reserved, first.reserved, "重复结算不应再次扣减 reserved");
});

test("释放：available 回补，reserved 减少", () => {
  const jobId = uuid();
  const beforeAvailable = getAccount(userId).available;
  reserveCredits(userId, jobId, 30);
  const acct = releaseCredits(userId, jobId, 30);
  assert.equal(acct.available, beforeAvailable, "释放后应回到冻结前");
});

test("释放幂等：重复释放不会凭空生成 Credits", () => {
  const jobId = uuid();
  reserveCredits(userId, jobId, 30);
  releaseCredits(userId, jobId, 30);
  const afterFirst = getAccount(userId).available;
  releaseCredits(userId, jobId, 30);
  assert.equal(getAccount(userId).available, afterFirst);
});

test("★ 并发双花：两次冻结不能花掉同一笔余额", () => {
  const solo = uuid();
  run("insert into users (id, email, role, created_at) values (?,?,?,?)",
    solo, `${solo}@test.local`, "user", nowIso());
  ensureAccount(solo);
  grantCredits(solo, 100, "测试", uuid());

  reserveCredits(solo, uuid(), 100);
  assert.throws(
    () => reserveCredits(solo, uuid(), 100),
    (e: Error) => e.message.includes("E-CREDIT-001"),
  );

  const acct = getAccount(solo);
  assert.equal(acct.available, 0);
  assert.equal(acct.reserved, 100);
  assert.ok(acct.available >= 0, "余额不得为负");
});

test("★ 账本只可追加：UPDATE / DELETE 均被拒绝", () => {
  const db = getDb();
  const row = listLedger(userId)[0];
  assert.throws(
    () => db.prepare("update credit_ledger set available_delta = 0 where id = ?").run(row.id),
    (e: Error) => e.message.includes("append-only"),
  );
  assert.throws(
    () => db.prepare("delete from credit_ledger where id = ?").run(row.id),
    (e: Error) => e.message.includes("append-only"),
  );
});

test("兑换码：只能使用一次", () => {
  const code = "M48-TEST-CODE-0001";
  run("insert into redeem_codes (code, credits, created_at) values (?,?,?)", code, 500, nowIso());

  const first = redeemCode(userId, code);
  assert.equal(first.credits, 500);

  assert.throws(
    () => redeemCode(userId, code),
    (e: Error) => e.message.includes("E-CREDIT-003"),
  );
});

test("兑换码：不存在或过期时拒绝", () => {
  assert.throws(() => redeemCode(userId, "M48-NOPE-NOPE-NOPE"),
    (e: Error) => e.message.includes("E-CREDIT-003"));

  const expired = "M48-EXPIRED-0001";
  run("insert into redeem_codes (code, credits, expires_at, created_at) values (?,?,?,?)",
    expired, 500, "2020-01-01T00:00:00.000Z", nowIso());
  assert.throws(() => redeemCode(userId, expired),
    (e: Error) => e.message.includes("E-CREDIT-003"));
});

test("退款只追加反向流水，不修改历史", () => {
  const jobId = uuid();
  reserveCredits(userId, jobId, 40);
  settleCredits(userId, jobId, 40);

  const historyBefore = listLedger(userId, 500).length;
  const acct = refundGeneration(userId, jobId, 40, "质量申诉");

  const ledger = listLedger(userId, 500);
  assert.equal(ledger.length, historyBefore + 1, "只应新增一条");
  assert.equal(ledger[0].type, "refund");
  assert.equal(ledger[0].available_delta, 40);
  assert.equal(ledger[0].available_after, acct.available);
});

test("流水快照与账户余额始终一致", () => {
  const latest = listLedger(userId, 1)[0];
  const acct = getAccount(userId);
  assert.equal(latest.available_after, acct.available);
  assert.equal(latest.reserved_after, acct.reserved);
});
