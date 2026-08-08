"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import Link from "next/link";
import { AUTH_DISABLED } from "@/lib/auth/config";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (AUTH_DISABLED) {
    return (
      <div className="panel mx-auto max-w-sm p-6 text-center">
        <h1 className="text-xl font-semibold">当前无需登录</h1>
        <p className="muted my-4 text-sm">
          烟雾测试期间无需登录：每位访客自动获得一个独立的匿名账户，
          额度与行程互不相干。清除浏览器 cookie 即为新访客。
        </p>
        <Link href="/" className="btn btn-primary inline-block">开始规划</Link>
      </div>
    );
  }

  async function sendOtp() {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/auth/otp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    });
    const json = await res.json();
    setBusy(false);
    if (!res.ok) return setError(json.error?.message ?? "发送失败");
    setSent(true);
  }

  async function verify() {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/auth/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, code }),
    });
    const json = await res.json();
    setBusy(false);
    if (!res.ok) return setError(json.error?.message ?? "验证失败");
    router.push("/");
    router.refresh();
  }

  return (
    <div className="mx-auto max-w-sm">
      <h1 className="mb-1 text-xl font-semibold">登录</h1>
      <p className="muted mb-6 text-sm">
        本地版把验证码打印到运行 <code>pnpm dev</code> 的终端窗口，无需邮件服务。
      </p>

      <div className="panel space-y-4 p-5">
        <div>
          <label className="label">邮箱</label>
          <input
            className="field"
            type="email"
            value={email}
            disabled={sent}
            placeholder="you@example.com"
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>

        {sent && (
          <div>
            <label className="label">6 位验证码</label>
            <input
              className="field tracking-[0.4em]"
              inputMode="numeric"
              maxLength={6}
              value={code}
              placeholder="000000"
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            />
            <p className="muted mt-2 text-xs">请查看终端窗口中打印的验证码。</p>
          </div>
        )}

        {error && <p className="text-sm text-red-500">{error}</p>}

        {!sent ? (
          <button className="btn btn-primary w-full" disabled={busy || !email} onClick={sendOtp}>
            {busy ? "发送中…" : "发送验证码"}
          </button>
        ) : (
          <div className="flex gap-2">
            <button
              className="btn btn-primary flex-1"
              disabled={busy || code.length !== 6}
              onClick={verify}
            >
              {busy ? "验证中…" : "登录"}
            </button>
            <button className="btn btn-ghost" onClick={() => { setSent(false); setCode(""); }}>
              重填
            </button>
          </div>
        )}
      </div>

      <p className="muted mt-4 text-xs">首次登录自动创建账户并赠送 200 Credits。</p>
    </div>
  );
}
