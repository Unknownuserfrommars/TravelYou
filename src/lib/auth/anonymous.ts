import { getAccount, grantCredits } from "@/lib/credits/ledger";
import {
  ANONYMOUS_CREDIT_FLOOR, ANONYMOUS_TOPUP_COOLDOWN_MS,
  ANONYMOUS_USER_EMAIL, AUTH_DISABLED,
} from "./config";

/**
 * 匿名账户自动补额。详见 config.ts 的说明。
 *
 * 单独成文件是为了不牵扯 next/headers —— session.ts 依赖它，
 * 于是那里的逻辑没法在 Next 运行时之外做单元测试。
 */
export function ensureAnonymousAllowance(user: { id: string; email: string }): void {
  if (!AUTH_DISABLED || user.email !== ANONYMOUS_USER_EMAIL) return;

  const account = getAccount(user.id);
  if (account.available >= ANONYMOUS_CREDIT_FLOOR) return;

  // refId 带时间桶：grantCredits 对同一 refId 幂等，
  // 所以每个冷却窗口最多补一次，不必另存状态。
  const bucket = Math.floor(Date.now() / ANONYMOUS_TOPUP_COOLDOWN_MS);
  grantCredits(
    user.id,
    ANONYMOUS_CREDIT_FLOOR - account.available,
    "匿名体验自动补额",
    `anon_topup:${bucket}`,
  );
}
