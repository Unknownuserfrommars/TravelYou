import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { SUPABASE_ANON_KEY, SUPABASE_URL, isSupabaseConfigured } from "./supabase-config";

/**
 * Supabase 只负责**认证**，不存业务数据。
 *
 * ★ 这是有意的取舍：credits / itineraries / traveler_profiles / mystery_*
 *   十几张表全部外键到本地 `users.id`。把它们整体搬到 Postgres 是另一件事，
 *   而登录今天就要能用。所以：
 *
 *     Supabase 认人 → 本地 users 表存一行 → 业务数据照旧全走 SQLite
 *
 *   两边靠 `users.supabase_user_id` 对上（见 auth/link.ts）。
 *
 * ★ 顶上的 `server-only` 是护栏：这个文件用了 `next/headers`，
 *   一旦被客户端组件误 import，构建期就会报错，而不是运行时整页 500 ——
 *   那正是拆分之前踩过的坑。浏览器端请用 `supabase-browser.ts`。
 */

export { SUPABASE_URL, SUPABASE_ANON_KEY, isSupabaseConfigured };

/**
 * 服务端客户端。读写 Supabase 的会话 cookie，
 * 这样刷新页面之后 `getSupabaseUser()` 还认得出人。
 */
export async function serverSupabase() {
  const store = await cookies();
  return createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          for (const { name, value, options } of list) store.set(name, value, options);
        } catch {
          // Server Component 里写 cookie 会抛错，交给 Route Handler 处理
        }
      },
    },
  });
}

export interface SupabaseIdentity {
  supabaseUserId: string;
  email: string;
}

/** 当前 Supabase 登录用户；未登录或未配置都返回 null。 */
export async function getSupabaseUser(): Promise<SupabaseIdentity | null> {
  if (!isSupabaseConfigured()) return null;
  try {
    const supabase = await serverSupabase();
    // ★ 用 getUser() 而不是 getSession()：前者会向 Supabase 校验 JWT，
    //   后者只解本地 cookie，被伪造了也认。认证判定必须走能验签的那个。
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user?.email) return null;
    return { supabaseUserId: data.user.id, email: data.user.email.toLowerCase() };
  } catch {
    return null;
  }
}
