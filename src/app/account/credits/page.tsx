"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

interface Entry {
  id: string; type: string; typeLabel: string;
  availableDelta: number; reservedDelta: number; availableAfter: number;
  metadata: Record<string, unknown>; createdAt: string;
}

export default function CreditsPage() {
  const [data, setData] = useState<{ available: number; reserved: number; ledger: Entry[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/credits")
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error?.message ?? "加载失败");
        setData(d);
      })
      .catch((e) => setError((e as Error).message));
  }, []);

  if (error) return <p className="text-sm text-red-500">{error}</p>;
  if (!data) return <p className="muted text-sm">加载中…</p>;

  return (
    <div className="space-y-5">
      <h1 className="text-xl font-semibold">Credits</h1>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="panel p-5">
          <p className="muted text-xs">可用</p>
          <p className="text-3xl font-semibold">{data.available}</p>
        </div>
        <div className="panel p-5">
          <p className="muted text-xs">冻结中</p>
          <p className="text-3xl font-semibold">{data.reserved}</p>
        </div>
      </div>

      <div className="panel p-4 text-sm">
        首轮暂未开放在线购买。可通过<Link href="/redeem" className="underline mx-1">兑换码</Link>
        或联系管理员发放。
      </div>

      <div>
        <h2 className="mb-2 text-base font-semibold">流水</h2>
        <div className="panel divide-y overflow-hidden" style={{ borderColor: "var(--border)" }}>
          {data.ledger.map((e) => {
            const delta = e.availableDelta;
            return (
              <div key={e.id} className="flex items-center justify-between gap-3 p-3 text-sm"
                style={{ borderColor: "var(--border)" }}>
                <div>
                  <span className="font-medium">{e.typeLabel}</span>
                  {typeof e.metadata.reason === "string" && (
                    <span className="muted ml-2 text-xs">{e.metadata.reason}</span>
                  )}
                  <p className="muted text-xs">{new Date(e.createdAt).toLocaleString("zh-CN")}</p>
                </div>
                <div className="text-right">
                  <span className={delta > 0 ? "text-emerald-500" : delta < 0 ? "text-red-500" : "muted"}>
                    {delta > 0 ? "+" : ""}{delta}
                  </span>
                  <p className="muted text-xs">余额 {e.availableAfter}</p>
                </div>
              </div>
            );
          })}
          {!data.ledger.length && <p className="muted p-4 text-sm">暂无记录</p>}
        </div>
      </div>
    </div>
  );
}
