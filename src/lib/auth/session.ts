import { cookies } from "next/headers";
import { get, nowIso, run, uuid } from "@/lib/db";
import { grantCredits, ensureAccount } from "@/lib/credits/ledger";
import { AppError } from "@/lib/errors";
import {
  ANONYMOUS_CREDIT_FLOOR, AUTH_DISABLED, isAnonymousEmail, newAnonymousEmail,
} from "./config";
import { ensureAnonymousAllowance } from "./anonymous";
import { getSupabaseUser } from "./supabase";
import { linkSupabaseUser } from "./link";

export const SESSION_COOKIE = "m48_session";
const SESSION_DAYS = 30;
const OTP_TTL_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;
export const WELCOME_CREDITS = 200;

export interface User {
  id: string;
  email: string;
  role: "user" | "admin";
  created_at: string;
}

function plusDays(n: number): string {
  return new Date(Date.now() + n * 86_400_000).toISOString();
}

function plusMinutes(n: number): string {
  return new Date(Date.now() + n * 60_000).toISOString();
}

/**
 * 生成并"发送"OTP。本地版把验证码打印到服务端控制台而不是发邮件
 * ——这样无需邮件服务即可跑通与线上一致的登录流程。
 */
export function issueOtp(email: string): void {
  const normalized = email.trim().toLowerCase();
  const code = String(Math.floor(100000 + Math.random() * 900000));
  run(
    "insert into otp_codes (email, code, expires_at, consumed, attempts, created_at) values (?,?,?,0,0,?)",
    normalized, code, plusMinutes(OTP_TTL_MINUTES), nowIso(),
  );
  // 仅本地开发使用。日志白名单（规格书 §15.1）禁止记录 OTP，上线前必须删掉这行。
  console.log(
    `\n┌─ 路由你 登录验证码 ───────────────────\n` +
    `│  ${normalized}\n` +
    `│  验证码: ${code}   (${OTP_TTL_MINUTES} 分钟内有效)\n` +
    `└───────────────────────────────────────\n`,
  );
}

export function verifyOtp(email: string, code: string): User {
  const normalized = email.trim().toLowerCase();
  const row = get<{ rowid: number; code: string; expires_at: string; consumed: number; attempts: number }>(
    `select rowid, code, expires_at, consumed, attempts from otp_codes
      where email = ? and consumed = 0
      order by created_at desc limit 1`,
    normalized,
  );
  if (!row) throw new AppError("E-AUTH-004");
  if (row.expires_at < nowIso()) throw new AppError("E-AUTH-004");
  if (row.attempts >= OTP_MAX_ATTEMPTS) throw new AppError("E-AUTH-004");

  if (row.code !== code.trim()) {
    run("update otp_codes set attempts = attempts + 1 where rowid = ?", row.rowid);
    throw new AppError("E-AUTH-004");
  }
  run("update otp_codes set consumed = 1 where rowid = ?", row.rowid);
  return upsertUser(normalized);
}

function upsertUser(email: string): User {
  const existing = get<User>("select * from users where email = ?", email);
  if (existing) return existing;

  const bootstrap = (process.env.BOOTSTRAP_ADMIN_EMAIL ?? "").trim().toLowerCase();
  const role = bootstrap && bootstrap === email ? "admin" : "user";
  const id = uuid();
  try {
    run("insert into users (id, email, role, created_at) values (?,?,?,?)", id, email, role, nowIso());
  } catch (err) {
    // 并发的首次请求可能同时插入同一邮箱，唯一索引会拦下后来者
    const raced = get<User>("select * from users where email = ?", email);
    if (raced) return raced;
    throw err;
  }
  ensureAccount(id);
  // 新用户赠送（规格书 §4.1）。refId = 用户 id，保证只发一次。
  grantCredits(id, WELCOME_CREDITS, "新用户赠送", `welcome:${id}`);
  return get<User>("select * from users where id = ?", id)!;
}


export function createSession(userId: string): string {
  const token = uuid() + uuid().replace(/-/g, "");
  run(
    "insert into sessions (id, user_id, created_at, expires_at) values (?,?,?,?)",
    token, userId, nowIso(), plusDays(SESSION_DAYS),
  );
  return token;
}

export function destroySession(token: string): void {
  run("delete from sessions where id = ?", token);
}

export async function getCurrentUser(): Promise<User | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;

  /**
   * ★ Supabase 身份优先。
   *   没配 Supabase 时 getSupabaseUser() 直接返回 null，
   *   下面的免登录/OTP 逻辑一行不变 —— 这个功能是**叠加**上去的，不是替换。
   */
  const identity = await getSupabaseUser();
  if (identity) {
    // 当前如果是匿名会话，把它就地升级，保住已攒的画像与行程
    const anonId = token
      ? get<{ user_id: string }>(
        "select user_id from sessions where id = ? and expires_at >= ?", token, nowIso(),
      )?.user_id
      : undefined;
    const user = linkSupabaseUser(identity, anonId);
    // 本地会话跟着换成这个用户，后续请求不必每次都问 Supabase
    if (!token || anonId !== user.id) {
      store.set(SESSION_COOKIE, createSession(user.id), sessionCookieOptions);
    }
    return user;
  }

  if (token) {
    const row = get<User & { expires_at: string }>(
      `select u.*, s.expires_at from sessions s
         join users u on u.id = s.user_id
        where s.id = ?`,
      token,
    );
    if (row && row.expires_at >= nowIso()) {
      const user = { id: row.id, email: row.email, role: row.role, created_at: row.created_at };
      if (AUTH_DISABLED) ensureAnonymousAllowance(user);
      return user;
    }
    if (row) destroySession(token);
  }

  if (!AUTH_DISABLED) return null;

  // 免登录模式：没有有效会话就发一位新访客身份。
  // ★ 每位访客独立账户，额度与行程互不相干；身份靠 cookie 维系。
  //   本函数只在 Route Handler 中被调用，所以这里写 cookie 是安全的。
  const guest = createAnonymousUser();
  store.set(SESSION_COOKIE, createSession(guest.id), sessionCookieOptions);
  return guest;
}

function createAnonymousUser(): User {
  const id = uuid();
  const email = newAnonymousEmail();
  run("insert into users (id, email, role, created_at) values (?,?,?,?)", id, email, "user", nowIso());
  ensureAccount(id);
  // 直接发到补额门槛，避免首次请求后余额再发生跳变。
  grantCredits(id, ANONYMOUS_CREDIT_FLOOR, "访客赠送", `welcome:${id}`);
  return get<User>("select * from users where id = ?", id)!;
}

/** 供 UI 判断是否显示为「访客」。 */
export function isAnonymousUser(user: User): boolean {
  return isAnonymousEmail(user.email);
}

export async function requireUser(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) throw new AppError("E-AUTH-001");
  return user;
}

export async function requireAdmin(): Promise<User> {
  const user = await requireUser();
  if (user.role !== "admin") throw new AppError("E-AUTH-003");
  return user;
}

export const sessionCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  path: "/",
  maxAge: SESSION_DAYS * 86_400,
};
