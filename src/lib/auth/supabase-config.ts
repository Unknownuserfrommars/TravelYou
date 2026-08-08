/**
 * Supabase 的连接常量。
 *
 * ★ 这个文件**不许 import 任何东西** —— 服务端和客户端都要用它。
 *   之前把它和 `next/headers` 放在同一个文件里，客户端组件一 import
 *   就把 server-only 模块拖进浏览器包，整页 500。
 *
 * ★ 只用 anon public key。service_role 能绕过所有 RLS，
 *   绝不能出现在 NEXT_PUBLIC_ 前缀里（那会被打进浏览器包）。
 */

export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
export const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

/** 没配就整个功能降级 —— 不抛错，让免登录体验继续可用。 */
export function isSupabaseConfigured(): boolean {
  return Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
}
