"use client";

import Link from "next/link";
import { ErrorBlock, LoadingBlock, useJson } from "@/components/AsyncState";

interface Entry {
  id: string; type: string; typeLabel: string;
  availableDelta: number; reservedDelta: number; availableAfter: number;
  metadata: Record<string, unknown>; createdAt: string;
}

interface CreditsData {
  available: number;
  reserved: number;
  ledger: Entry[];
}

export default function CreditsPage() {
  const { data, error, loading, reload } = useJson<CreditsData>("/api/credits");

  if (loading) return <LoadingBlock />;
  if (error) return <ErrorBlock message={error} onRetry={reload} />;
  if (!data) return <ErrorBlock message="没有取到账户数据" onRetry={reload} />;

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
        暂未开放在线购买。可通过<Link href="/dashboard/redeem" className="underline mx-1">兑换码</Link>
        补充额度；额度用尽时系统也会自动补足，不会卡住体验。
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
          {!data.ledger.length && (
            <p className="muted p-6 text-center text-sm">暂无流水记录</p>
          )}
        </div>
      </div>
    </div>
  );
}
