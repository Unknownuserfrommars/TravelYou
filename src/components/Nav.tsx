"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AUTH_DISABLED } from "@/lib/auth/config";
import { PLAN_DRAFT_STORAGE_KEY } from "@/lib/dashboard-session";

interface Me {
  user: { id: string; email: string | null; displayName: string; anonymous: boolean; role: string } | null;
  credits?: { available: number; reserved: number };
}

export function Nav() {
  const [me, setMe] = useState<Me | null>(null);
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    if (!pathname.startsWith("/dashboard")) return;
    fetch("/api/me")
      .then((r) => r.json())
      .then(setMe)
      .catch(() => setMe({ user: null }));
  }, [pathname]);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    try { window.sessionStorage.removeItem(PLAN_DRAFT_STORAGE_KEY); } catch { /* Storage 可能被浏览器禁用 */ }
    setMe({ user: null });
    router.push("/signin");
    router.refresh();
  }

  const links = [
    { href: "/dashboard", label: "规划" },
    // 盲盒是主打的 Demo 模式，放在第二位
    { href: "/dashboard/mystery", label: "🎁 盲盒" },
    { href: "/dashboard/discover", label: "发现体验" },
    { href: "/dashboard/profile", label: "旅行基因" },
    { href: "/dashboard/trips", label: "我的行程" },
    { href: "/dashboard/credits", label: "Credits" },
    { href: "/dashboard/redeem", label: "兑换" },
  ];

  // ★ 不再需要按路径自我屏蔽 —— Nav 现在只挂在 dashboard/layout.tsx 里，
  //   落地页与登录页各用自己的顶栏。

  return (
    <header className="no-print border-b" style={{ borderColor: "var(--border)" }}>
      <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3">
        <Link href="/dashboard" className="text-base font-semibold tracking-tight">
          路由你
        </Link>
        <nav className="flex flex-1 flex-wrap items-center gap-4 text-sm">
          {links.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className={pathname === l.href ? "font-medium" : "muted hover:underline"}
            >
              {l.label}
            </Link>
          ))}
          {me?.user?.role === "admin" && (
            <Link href="/dashboard/admin" className={pathname === "/dashboard/admin" ? "font-medium" : "muted hover:underline"}>
              管理
            </Link>
          )}
        </nav>

        {AUTH_DISABLED ? (
          <div className="flex items-center gap-3 text-sm">
            <span title="可用 / 冻结">
              <strong>{me?.credits?.available ?? 0}</strong>
              <span className="muted"> Credits</span>
              {!!me?.credits?.reserved && <span className="muted"> (冻结 {me.credits.reserved})</span>}
            </span>
            <span className="muted hidden sm:inline">免登录体验</span>
          </div>
        ) : me?.user ? (
          <div className="flex items-center gap-3 text-sm">
            <span title="可用 / 冻结">
              <strong>{me.credits?.available ?? 0}</strong>
              <span className="muted"> Credits</span>
              {!!me.credits?.reserved && <span className="muted"> (冻结 {me.credits.reserved})</span>}
            </span>
            <span className="muted hidden sm:inline">{me.user.displayName}</span>
            <button onClick={logout} className="btn btn-ghost">
              退出
            </button>
          </div>
        ) : (
          <Link href="/signin" className="btn btn-primary">
            登录
          </Link>
        )}
      </div>
    </header>
  );
}
