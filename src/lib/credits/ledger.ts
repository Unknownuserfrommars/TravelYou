import { all, get, nowIso, run, tx, uuid } from "@/lib/db";
import { AppError } from "@/lib/errors";

/**
 * 规格书 §5.2/§5.3 的账本实现。
 *
 * 并发正确性：Postgres 版靠 `SELECT ... FOR UPDATE` 锁账户行；SQLite 版靠
 * `BEGIN IMMEDIATE` 取写锁 + 单进程串行化。两者都保证「读余额 → 判断 → 写入」
 * 是一个不可分割的临界区，两个并发 reserve 不会双花。
 */

export type LedgerType =
  | "grant" | "redeem" | "purchase"
  | "reserve" | "settle" | "release"
  | "refund" | "chargeback";

export interface Account {
  user_id: string;
  available: number;
  reserved: number;
  version: number;
  updated_at: string;
}

export interface LedgerRow {
  id: string;
  type: LedgerType;
  available_delta: number;
  reserved_delta: number;
  available_after: number;
  reserved_after: number;
  reference_type: string;
  reference_id: string | null;
  metadata: string;
  created_at: string;
}

export function ensureAccount(userId: string): Account {
  const existing = get<Account>("select * from credit_accounts where user_id = ?", userId);
  if (existing) return existing;
  run(
    "insert into credit_accounts (user_id, available, reserved, version, updated_at) values (?,0,0,0,?)",
    userId,
    nowIso(),
  );
  return get<Account>("select * from credit_accounts where user_id = ?", userId)!;
}

export function getAccount(userId: string): Account {
  return ensureAccount(userId);
}

export function listLedger(userId: string, limit = 50): LedgerRow[] {
  return all<LedgerRow>(
    "select * from credit_ledger where user_id = ? order by created_at desc, rowid desc limit ?",
    userId,
    limit,
  );
}

/**
 * 幂等判定：该 (type, refType, refId) 是否已经记过账。
 *
 * ★ 必须在改动余额【之前】检查。applyDelta 是先更新 credit_accounts 再插 credit_ledger，
 *   若等到唯一索引报错再吞掉异常，账户余额已经被改过了——会凭空生成 Credits。
 *   credit_ledger_ref_uniq 只作为最后一道防线，触发时必须回滚而不是吞掉。
 */
function alreadyApplied(type: LedgerType, refType: string, refId: string | null): boolean {
  if (refId === null) return false;
  return Boolean(
    get<{ one: number }>(
      "select 1 as one from credit_ledger where type = ? and reference_type = ? and reference_id = ?",
      type, refType, refId,
    ),
  );
}

/** 内部：锁账户 → 改快照 → 写流水。必须在 tx() 内调用。 */
function applyDelta(
  userId: string,
  type: LedgerType,
  availableDelta: number,
  reservedDelta: number,
  refType: string,
  refId: string | null,
  metadata: Record<string, unknown> = {},
): Account {
  const acct = get<Account>("select * from credit_accounts where user_id = ?", userId);
  if (!acct) throw new AppError("E-INTERNAL-001", "account not found");

  const available = acct.available + availableDelta;
  const reserved = acct.reserved + reservedDelta;
  if (reserved < 0) throw new AppError("E-INTERNAL-001", "reserved would go negative");

  const ts = nowIso();
  run(
    "update credit_accounts set available = ?, reserved = ?, version = version + 1, updated_at = ? where user_id = ?",
    available, reserved, ts, userId,
  );
  run(
    `insert into credit_ledger
       (id, user_id, type, available_delta, reserved_delta, available_after, reserved_after,
        reference_type, reference_id, metadata, created_at)
     values (?,?,?,?,?,?,?,?,?,?,?)`,
    uuid(), userId, type, availableDelta, reservedDelta, available, reserved,
    refType, refId, JSON.stringify(metadata), ts,
  );

  return { user_id: userId, available, reserved, version: acct.version + 1, updated_at: ts };
}

/** 发放（新用户赠送 / 管理员发放）。同一 refId 只生效一次。 */
export function grantCredits(
  userId: string,
  amount: number,
  reason: string,
  refId: string = uuid(),
): Account {
  if (amount <= 0) throw new AppError("E-INPUT-006", "amount must be positive");
  return tx(() => {
    const acct = ensureAccount(userId);
    if (alreadyApplied("grant", "grant", refId)) return acct;
    return applyDelta(userId, "grant", amount, 0, "grant", refId, { reason });
  });
}

/** 兑换码。首轮唯一的自助充值入口（规格书 §6.2）。 */
export function redeemCode(userId: string, code: string): { account: Account; credits: number } {
  return tx(() => {
    ensureAccount(userId);
    const row = get<{ code: string; credits: number; used_by: string | null; expires_at: string | null }>(
      "select code, credits, used_by, expires_at from redeem_codes where code = ?",
      code.trim().toUpperCase(),
    );
    if (!row || row.used_by) throw new AppError("E-CREDIT-003");
    if (row.expires_at && row.expires_at < nowIso()) throw new AppError("E-CREDIT-003");

    // 条件更新 + 检查影响行数：并发下只有一个调用能把码标记为已用
    const claimed = run(
      "update redeem_codes set used_by = ?, used_at = ? where code = ? and used_by is null",
      userId, nowIso(), row.code,
    );
    if (Number(claimed.changes) !== 1) throw new AppError("E-CREDIT-003");

    const account = applyDelta(userId, "redeem", row.credits, 0, "redeem", row.code, {});
    return { account, credits: row.credits };
  });
}

/**
 * 冻结。规格书 §5.3：余额检查必须在取得写锁之后，否则两个并发请求会双花。
 */
export function reserveCredits(userId: string, jobId: string, amount: number): Account {
  if (amount <= 0) throw new AppError("E-INPUT-006", "amount must be positive");
  return tx(() => {
    const acct = ensureAccount(userId);
    if (acct.available < 0) throw new AppError("E-CREDIT-002");
    if (acct.available < amount) throw new AppError("E-CREDIT-001");
    return applyDelta(userId, "reserve", -amount, amount, "generation", jobId);
  });
}

/** 结算（生成成功）。同一 jobId 只生效一次。 */
export function settleCredits(userId: string, jobId: string, amount: number): Account {
  return tx(() => {
    const acct = ensureAccount(userId);
    if (alreadyApplied("settle", "generation", jobId)) return acct;
    return applyDelta(userId, "settle", 0, -amount, "generation", jobId);
  });
}

/** 释放（生成失败/超时）。同一 jobId 只生效一次。 */
export function releaseCredits(userId: string, jobId: string, amount: number): Account {
  return tx(() => {
    const acct = ensureAccount(userId);
    // 已结算的任务不得再释放，否则会双倍回补
    if (alreadyApplied("release", "generation", jobId)) return acct;
    if (alreadyApplied("settle", "generation", jobId)) return acct;
    return applyDelta(userId, "release", amount, -amount, "generation", jobId);
  });
}

/** 退款（管理员或申诉）。只追加反向流水，不修改历史。 */
export function refundGeneration(
  userId: string,
  jobId: string,
  amount: number,
  reason: string,
): Account {
  return tx(() => {
    const acct = ensureAccount(userId);
    if (alreadyApplied("refund", "generation", jobId)) return acct;
    return applyDelta(userId, "refund", amount, 0, "generation", jobId, { reason });
  });
}
