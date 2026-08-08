"use client";

import Link from "next/link";
import { EmptyBlock, ErrorBlock, LoadingBlock, useJson } from "@/components/AsyncState";

interface Row {
  id: string; title: string; startDate: string; endDate: string; totalDays: number;
  cities: string[]; budgetMode: string; modelPlanId: string;
  estimatedTotalCents: number; createdAt: string;
}

const MODE_LABEL: Record<string, string> = { budget: "穷游", balanced: "均衡", comfortable: "舒适" };
const PLAN_LABEL: Record<string, string> = { quick: "快速", premium: "精品" };

export default function TripsPage() {
  const { data, error, loading, reload } = useJson<{ itineraries: Row[] }>("/api/itineraries");

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-semibold">我的行程</h1>

      {loading && <LoadingBlock />}
      {!loading && error && <ErrorBlock message={error} onRetry={reload} />}

      {!loading && !error && !data?.itineraries.length && (
        <EmptyBlock
          title="还没有生成过行程"
          hint="填一次出行需求就能生成第一份可执行的多城行程。"
          action={<Link href="/dashboard" className="btn btn-primary inline-block">去规划</Link>}
        />
      )}

      {!loading && !error && data?.itineraries.map((r) => (
        <Link key={r.id} href={`/dashboard/trips/${r.id}`} className="panel block p-4 hover:opacity-80">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <strong>{r.title}</strong>
            <span className="muted text-xs">{new Date(r.createdAt).toLocaleString("zh-CN")}</span>
          </div>
          <p className="muted mt-1 text-sm">
            {r.startDate} → {r.endDate} · {r.totalDays} 天 · {r.cities.join(" → ")}
          </p>
          <p className="muted mt-1 text-xs">
            {PLAN_LABEL[r.modelPlanId] ?? r.modelPlanId}档 · {MODE_LABEL[r.budgetMode] ?? r.budgetMode} ·
            预计 ¥{Math.round(r.estimatedTotalCents / 100)}
          </p>
        </Link>
      ))}
    </div>
  );
}
