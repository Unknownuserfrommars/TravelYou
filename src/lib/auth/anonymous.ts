import { getAccount, grantCredits } from "@/lib/credits/ledger";
import {
  ANONYMOUS_CREDIT_FLOOR, ANONYMOUS_TOPUP_COOLDOWN_MS,
  AUTH_DISABLED, isAnonymousEmail,
} from "./config";

/**
 * 匿名账户自动补额。详见 config.ts 的说明。
 *
 * 单独成文件是为了不牵扯 next/headers —— session.ts 依赖它，
 * 于是那里的逻辑没法在 Next 运行时之外做单元测试。
 */
export function ensureAnonymousAllowance(user: { id: string; email: string }): void {
  if (!AUTH_DISABLED || !isAnonymousEmail(user.email)) return;

  const account = getAccount(user.id);
  if (account.available >= ANONYMOUS_CREDIT_FLOOR) return;

  // refId 带额度版本、用户与时间桶：grantCredits 对同一 refId 幂等，
  // 所以每个账户在每个冷却窗口最多补一次，不必另存状态。
  // ★ 额度版本保证从旧门槛（600）升级时，即使本小时已按旧规则补过，
  //   也能立即补到新门槛；user.id 则保证不同访客不会互相命中。
  const bucket = Math.floor(Date.now() / ANONYMOUS_TOPUP_COOLDOWN_MS);
  grantCredits(
    user.id,
    ANONYMOUS_CREDIT_FLOOR - account.available,
    "匿名体验自动补额",
    `anon_topup:${ANONYMOUS_CREDIT_FLOOR}:${user.id}:${bucket}`,
  );
}
