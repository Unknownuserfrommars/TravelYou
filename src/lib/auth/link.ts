import { get, nowIso, run, tx, uuid } from "@/lib/db";
import { ensureAccount, grantCredits } from "@/lib/credits/ledger";
import { ANONYMOUS_CREDIT_FLOOR, isAnonymousEmail } from "./config";
import type { SupabaseIdentity } from "./supabase";

/**
 * 把 Supabase 身份对应到本地 users 行。
 *
 * ★ Supabase 只认人，业务数据仍在本地 SQLite（见 auth/supabase.ts 的说明）。
 *   这个文件就是两边之间那道桥。
 */

export interface User {
  id: string;
  email: string;
  role: "user" | "admin";
  created_at: string;
}

/**
 * 找到或创建 Supabase 用户对应的本地账号。
 *
 * ★ 关键一步：**把免登录时攒的东西带过去**。
 *   用户先匿名逛、聊出画像、开了盲盒，然后才注册 —— 如果这时候另起一个
 *   干净账号，他刚花时间攒的一切当场消失。那是最糟的首次体验。
 *   所以匿名账号直接**升级**成正式账号，行程/画像/Credits 一行都不用搬。
 */
export function linkSupabaseUser(
  identity: SupabaseIdentity, anonymousUserId?: string | null,
): User {
  return tx(() => {
    // ① 之前登录过：直接用那一行
    const linked = get<User>(
      "select id, email, role, created_at from users where supabase_user_id = ?",
      identity.supabaseUserId,
    );
    if (linked) return linked;

    // ② 同邮箱的老账号（比如以前用 OTP 登录过）：补上关联，不新建
    const sameEmail = get<User>(
      "select id, email, role, created_at from users where email = ?",
      identity.email,
    );
    if (sameEmail) {
      run("update users set supabase_user_id = ? where id = ?",
        identity.supabaseUserId, sameEmail.id);
      return sameEmail;
    }

    // ③ 当前是匿名访客 → 就地升级，保住他已经攒下的一切
    if (anonymousUserId) {
      const anon = get<User>(
        "select id, email, role, created_at from users where id = ?", anonymousUserId,
      );
      if (anon && isAnonymousEmail(anon.email)) {
        run(
          "update users set email = ?, supabase_user_id = ? where id = ?",
          identity.email, identity.supabaseUserId, anon.id,
        );
        return { ...anon, email: identity.email };
      }
    }

    // ④ 全新用户
    const id = uuid();
    run(
      "insert into users (id, email, role, created_at, supabase_user_id) values (?,?,?,?,?)",
      id, identity.email, "user", nowIso(), identity.supabaseUserId,
    );
    ensureAccount(id);
    grantCredits(id, ANONYMOUS_CREDIT_FLOOR, "新用户赠送", `welcome:${id}`);
    return get<User>("select id, email, role, created_at from users where id = ?", id)!;
  });
}
