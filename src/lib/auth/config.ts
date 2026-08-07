/**
 * Temporary product switch for the public smoke-test build.
 *
 * Keep this in source control rather than an environment file so every deploy
 * has the same access policy. Set it back to false to restore the OTP flow.
 */
export const AUTH_DISABLED = true;

export const ANONYMOUS_USER_EMAIL = "guest@m48.local";

/**
 * 匿名体验额度。
 *
 * AUTH_DISABLED 下所有访客共用一个账户，而管理端要求 admin 角色 —— 匿名用户拿不到，
 * 于是发放 Credits 和生成兑换码这两条补充途径都是 403。没有下面这个自动补额，
 * 账户会在 200 赠送额度用完（快速档两次）后永久锁死，且无任何恢复手段。
 *
 * 补到 FLOOR，每 COOLDOWN 最多补一次 —— 既不会锁死，也给刷量设了上限。
 * 关掉 AUTH_DISABLED 恢复正常登录后，这段逻辑自动失效。
 */
export const ANONYMOUS_CREDIT_FLOOR = 600;
export const ANONYMOUS_TOPUP_COOLDOWN_MS = 60 * 60_000;
