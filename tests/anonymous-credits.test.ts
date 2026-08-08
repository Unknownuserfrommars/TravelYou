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
const {
  AUTH_DISABLED, ANONYMOUS_CREDIT_FLOOR, ANONYMOUS_TOPUP_COOLDOWN_MS,
  isAnonymousEmail, newAnonymousEmail,
} =
  await import("@/lib/auth/config");

/**
 * AUTH_DISABLED 下管理端要求 admin 角色（匿名拿不到），发放 Credits 与生成兑换码
 * 两条补充途径都是 403。没有自动补额，账户会在赠送额度用完后永久锁死。
 */

function makeGuest() {
  const guest = { id: uuid(), email: newAnonymousEmail() };
  run("insert into users (id, email, role, created_at) values (?,?,?,?)",
    guest.id, guest.email, "user", nowIso());
  ensureAccount(guest.id);
  grantCredits(guest.id, 200, "访客赠送", `welcome:${guest.id}`);
  return guest;
}

const guest = { id: "", email: "" };

before(() => {
  const made = makeGuest();
  guest.id = made.id;
  guest.email = made.email;
});

after(() => {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test("前提：当前构建启用了匿名访问", () => {
  assert.equal(AUTH_DISABLED, true, "本用例只在 AUTH_DISABLED 时有意义");
  assert.equal(ANONYMOUS_CREDIT_FLOOR, 60_000, "内测匿名账户应获得 60,000 Credits");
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

test("旧的 600 补额流水不会阻止同一小时升级到 60,000", () => {
  const oldGuest = makeGuest();
  const bucket = Math.floor(Date.now() / ANONYMOUS_TOPUP_COOLDOWN_MS);
  grantCredits(oldGuest.id, 400, "旧版匿名补额", `anon_topup:${oldGuest.id}:${bucket}`);
  assert.equal(getAccount(oldGuest.id).available, 600);

  ensureAnonymousAllowance(oldGuest);
  assert.equal(getAccount(oldGuest.id).available, ANONYMOUS_CREDIT_FLOOR);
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

  assert.equal(isAnonymousEmail(normal.email), false);
  ensureAnonymousAllowance(normal);
  assert.equal(getAccount(normal.id).available, 0, "普通账户不应被自动补额");
});

test("★ 每位访客一个独立账户：额度互不影响", () => {
  const a = makeGuest();
  const b = makeGuest();
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.email, b.email);

  // A 花光额度并触发补额
  while (getAccount(a.id).available >= 100) {
    const jobId = uuid();
    reserveCredits(a.id, jobId, 100);
    settleCredits(a.id, jobId, 100);
  }
  ensureAnonymousAllowance(a);
  assert.equal(getAccount(a.id).available, ANONYMOUS_CREDIT_FLOOR);

  // B 完全不受影响，仍是原始赠送额度
  assert.equal(getAccount(b.id).available, 200, "B 的余额不应被 A 的消费或补额改变");
});

test("★ 补额 refId 必须带用户：第二位访客同样能补到额", () => {
  // 曾经 refId 只有时间桶，账本唯一索引是全局的，
  // 于是同一小时内第二位访客会命中第一位的 refId 而拿不到补额。
  const a = makeGuest();
  const b = makeGuest();

  for (const g of [a, b]) {
    while (getAccount(g.id).available >= 100) {
      const jobId = uuid();
      reserveCredits(g.id, jobId, 100);
      settleCredits(g.id, jobId, 100);
    }
  }
  ensureAnonymousAllowance(a);
  ensureAnonymousAllowance(b);

  assert.equal(getAccount(a.id).available, ANONYMOUS_CREDIT_FLOOR, "A 应补到门槛");
  assert.equal(getAccount(b.id).available, ANONYMOUS_CREDIT_FLOOR, "B 也必须补到门槛");
});

test("生成的匿名邮箱能被识别，且每次不同", () => {
  const first = newAnonymousEmail();
  const second = newAnonymousEmail();
  assert.notEqual(first, second);
  assert.ok(isAnonymousEmail(first));
  assert.ok(isAnonymousEmail(second));
  assert.ok(isAnonymousEmail("guest@m48.local"), "旧的共享账户仍应被识别");
});
