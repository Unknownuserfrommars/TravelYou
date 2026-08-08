import { createBrowserClient } from "@supabase/ssr";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "./supabase-config";

/**
 * 浏览器端 Supabase 客户端（登录/注册表单用）。
 *
 * ★ 单独成文件，是为了**不把 `next/headers` 拖进浏览器包** ——
 *   服务端那半边在 `supabase.ts`，两边只共享 `supabase-config.ts`。
 */
export function browserSupabase() {
  return createBrowserClient(SUPABASE_URL, SUPABASE_ANON_KEY);
}

export { isSupabaseConfigured } from "./supabase-config";
