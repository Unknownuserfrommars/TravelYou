/**
 * Temporary product switch for the public smoke-test build.
 *
 * Keep this in source control rather than an environment file so every deploy
 * has the same access policy. Set it back to false to restore the OTP flow.
 */
export const AUTH_DISABLED = true;

/**
 * 匿名账户的邮箱形态：`guest-<随机>@m48.local`。
 *
 * ★ 每位访客一个独立账户 —— 额度、行程、账本互不相干。
 *   早先所有访客共用一个 `guest@m48.local`，等于共享钱包和行程列表，
 *   任何人都能看到别人的行程、花掉别人的额度。
 *
 * 身份靠 session cookie 维系，仍然不需要登录。清 cookie 就是一位新访客。
 */
export const ANONYMOUS_EMAIL_PREFIX = "guest-";
export const ANONYMOUS_EMAIL_DOMAIN = "@m48.local";

/** 早期共享账户，保留识别能力以便老数据仍能自动补额。 */
const LEGACY_SHARED_ANONYMOUS_EMAIL = "guest@m48.local";

export function isAnonymousEmail(email: string): boolean {
  return (
    email === LEGACY_SHARED_ANONYMOUS_EMAIL
    || (email.startsWith(ANONYMOUS_EMAIL_PREFIX) && email.endsWith(ANONYMOUS_EMAIL_DOMAIN))
  );
}

export function newAnonymousEmail(): string {
  const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  return `${ANONYMOUS_EMAIL_PREFIX}${suffix}${ANONYMOUS_EMAIL_DOMAIN}`;
}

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
