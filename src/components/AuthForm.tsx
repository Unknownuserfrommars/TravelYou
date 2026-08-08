"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { browserSupabase, isSupabaseConfigured } from "@/lib/auth/supabase-browser";

/**
 * 登录 / 注册表单（邮箱 + 密码，走 Supabase Auth）。
 *
 * ★ Supabase 只认人，业务数据仍在本地 —— 登录成功后由服务端的
 *   `linkSupabaseUser` 把身份对到本地 users 行（见 lib/auth/link.ts）。
 *
 * ★ 没配 Supabase 时整页降级成「继续以访客身份使用」，
 *   不报错、不挡路 —— 免登录体验本来就是可用的。
 */

type Mode = "signin" | "signup";

const COPY: Record<Mode, {
  kicker: string; title: string; lede: string; submit: string;
  switchText: string; switchHref: string; switchLabel: string;
}> = {
  signin: {
    kicker: "WELCOME BACK",
    title: "继续你的\n旅行画像。",
    lede: "登录后，你聊出来的偏好、开过的盲盒和攒下的行程都会跟着你走。",
    submit: "登录",
    switchText: "还没有账户？",
    switchHref: "/signup",
    switchLabel: "注册一个",
  },
  signup: {
    kicker: "START HERE",
    title: "先聊两句，\n再决定去哪。",
    lede: "注册之后，这台设备上已经攒下的画像与行程会自动带过去，不会重来一遍。",
    submit: "注册",
    switchText: "已经有账户了？",
    switchHref: "/signin",
    switchLabel: "去登录",
  },
};

/** Supabase 的英文报错对用户没意义，翻译成人话。 */
function friendlyError(raw: string): string {
  const m = raw.toLowerCase();
  if (m.includes("invalid login credentials")) return "邮箱或密码不对";
  if (m.includes("already registered") || m.includes("already been registered")) {
    return "这个邮箱已经注册过了，直接登录就行";
  }
  if (m.includes("password should be at least")) return "密码太短了，至少 6 位";
  if (m.includes("invalid email")) return "邮箱格式不对";
  if (m.includes("email not confirmed")) return "邮箱还没验证，去收件箱点一下确认链接";
  if (m.includes("rate limit") || m.includes("too many")) return "试得太频繁了，等一会儿再来";
  return raw;
}

export function AuthForm({ mode }: { mode: Mode }) {
  const copy = COPY[mode];
  const router = useRouter();
  const configured = isSupabaseConfigured();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !configured) return;
    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const supabase = browserSupabase();
      const result = mode === "signin"
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({ email, password });

      if (result.error) throw new Error(result.error.message);

      // ★ 开了邮箱验证时，注册**不会**立刻给 session —— 得如实告诉用户去收信，
      //   而不是假装登录成功然后把他弹进一个空白的 dashboard。
      if (!result.data.session) {
        setNotice("注册成功。去邮箱点一下确认链接，然后回来登录。");
        setBusy(false);
        return;
      }

      // 让服务端认一次，顺便把匿名数据升级到这个账号
      await fetch("/api/me", { cache: "no-store" });
      router.push("/dashboard");
      router.refresh();
    } catch (err) {
      setError(friendlyError(err instanceof Error ? err.message : "出错了"));
      setBusy(false);
    }
  }

  return (
    <main className="auth-placeholder-page">
      <Link href="/" className="auth-back">← 返回首页</Link>

      <section className="auth-placeholder-card auth-form-card">
        <div className="auth-placeholder-mark">路</div>
        <p className="landing-kicker"><span /> {copy.kicker}</p>
        <h1>{copy.title.split("\n").map((line, i) => (
          <span key={i}>{line}{i === 0 && <br />}</span>
        ))}</h1>
        <p>{copy.lede}</p>

        {!configured ? (
          // 没配 Supabase 就别摆一个点了没反应的表单
          <div className="auth-placeholder-actions">
            <p className="auth-note">账户系统还没接上，先用本地访客身份完整体验。</p>
            <Link href="/dashboard" className="landing-try">
              <span>以访客身份继续</span><span className="landing-try-arrow">→</span>
            </Link>
          </div>
        ) : (
          <form className="auth-form" onSubmit={submit}>
            <label>
              <span>邮箱</span>
              <input type="email" required autoComplete="email" value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com" disabled={busy} />
            </label>
            <label>
              <span>密码</span>
              <input type="password" required minLength={6}
                autoComplete={mode === "signin" ? "current-password" : "new-password"}
                value={password} onChange={(e) => setPassword(e.target.value)}
                placeholder="至少 6 位" disabled={busy} />
            </label>

            {error && <p className="auth-error" role="alert">{error}</p>}
            {notice && <p className="auth-notice" role="status">{notice}</p>}

            <button type="submit" className="landing-try auth-submit" disabled={busy}>
              <span>{busy ? "处理中…" : copy.submit}</span>
              <span className="landing-try-arrow" aria-hidden="true">→</span>
            </button>

            <p className="auth-note">
              {copy.switchText}
              <Link href={copy.switchHref} className="auth-text-link">{copy.switchLabel}</Link>
              <span className="auth-divider">·</span>
              <Link href="/dashboard" className="auth-text-link">先以访客试试</Link>
            </p>
          </form>
        )}
      </section>
    </main>
  );
}
