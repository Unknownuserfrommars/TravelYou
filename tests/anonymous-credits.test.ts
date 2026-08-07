import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const dir = mkdtempSync(path.join(tmpdir(), "m48-anon-"));
process.env.M48_DB_PATH = path.join(dir, "anon.db");

const { get, nowIso, run, uuid } = await import("@/lib/db");
const { ensureAccount, getAccount, grantCredits, reserveCredits, settleCredits } =
  await import("@/lib/credits/ledger");
const { ensureAnonymousAllowance } = await import("@/lib/auth/anonymous");
const { AUTH_DISABLED, ANONYMOUS_USER_EMAIL, ANONYMOUS_CREDIT_FLOOR } =
  await import("@/lib/auth/config");

/**
 * AUTH_DISABLED 下所有访客共用一个账户，而管理端要求 admin 角色（匿名拿不到），
 * 发放 Credits 与生成兑换码两条补充途径都是 403。没有自动补额，账户会在
 * 赠送额度用完后永久锁死，且无任何恢复手段。
 */

const guest = { id: "", email: ANONYMOUS_USER_EMAIL };

before(() => {
  guest.id = uuid();
  run("insert into users (id, email, role, created_at) values (?,?,?,?)",
    guest.id, ANONYMOUS_USER_EMAIL, "user", nowIso());
  ensureAccount(guest.id);
  grantCredits(guest.id, 200, "新用户赠送", `welcome:${guest.id}`);
});

after(() => {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test("前提：当前构建启用了匿名访问", () => {
  assert.equal(AUTH_DISABLED, true, "本用例只在 AUTH_DISABLED 时有意义");
});

test("★ 额度耗尽后自动补足，不会永久锁死", () => {
  // 花光余额：模拟连续生成
  let rounds = 0;
  while (getAccount(guest.id).available >= 100 && rounds < 20) {
    const jobId = `spend-${rounds}`;
    reserveCredits(guest.id, jobId, 100);
    settleCredits(guest.id, jobId, 100);
    rounds++;
  }
  assert.ok(rounds > 0, "应该确实花掉了额度");
  assert.ok(getAccount(guest.id).available < 100, "前提：余额已不足一次生成");

  ensureAnonymousAllowance(guest);

  const after = getAccount(guest.id);
  assert.equal(after.available, ANONYMOUS_CREDIT_FLOOR);
  assert.ok(after.available >= 100, "补额后必须能再发起生成");
});

test("同一冷却窗口内不重复补额", () => {
  const before = getAccount(guest.id).available;
  ensureAnonymousAllowance(guest);
  ensureAnonymousAllowance(guest);
  assert.equal(getAccount(guest.id).available, before, "反复调用不应叠加额度");
});

test("补额写入账本，可审计", () => {
  const row = get<{ available_delta: number; metadata: string }>(
    `select available_delta, metadata from credit_ledger
      where user_id = ? and reference_id like 'anon_topup:%'
      order by created_at desc limit 1`,
    guest.id,
  );
  assert.ok(row, "补额必须留下流水");
  assert.ok(row!.available_delta > 0);
  assert.match(JSON.parse(row!.metadata).reason as string, /匿名/);
});

test("余额充足时不补额", () => {
  grantCredits(guest.id, 5000, "测试充值", "test-topup-guard");
  const before = getAccount(guest.id).available;
  ensureAnonymousAllowance(guest);
  assert.equal(getAccount(guest.id).available, before);
});

test("非匿名账户不受影响", () => {
  const normal = { id: uuid(), email: "someone@example.com" };
  run("insert into users (id, email, role, created_at) values (?,?,?,?)",
    normal.id, normal.email, "user", nowIso());
  ensureAccount(normal.id);

  ensureAnonymousAllowance(normal);
  assert.equal(getAccount(normal.id).available, 0, "普通账户不应被自动补额");
});
