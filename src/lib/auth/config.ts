/**
 * Temporary product switch for the public smoke-test build.
 *
 * Keep this in source control rather than an environment file so every deploy
 * has the same access policy. Set it back to false to restore the OTP flow.
 */
export const AUTH_DISABLED = true;

export const ANONYMOUS_USER_EMAIL = "guest@m48.local";
