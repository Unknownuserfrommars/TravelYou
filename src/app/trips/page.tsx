"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

interface Row {
  id: string; title: string; startDate: string; endDate: string; totalDays: number;
  cities: string[]; budgetMode: string; modelPlanId: string;
  estimatedTotalCents: number; createdAt: string;
}

const MODE_LABEL: Record<string, string> = { budget: "穷游", balanced: "均衡", comfortable: "舒适" };
const PLAN_LABEL: Record<string, string> = { quick: "快速", premium: "精品" };

export default function TripsPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/itineraries")
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error?.message ?? "加载失败");
        setRows(d.itineraries);
      })
      .catch((e) => setError((e as Error).message));
  }, []);

  if (error) return <p className="text-sm text-red-500">{error}</p>;
  if (!rows) return <p className="muted text-sm">加载中…</p>;
  if (!rows.length) {
    return (
      <div className="panel p-6 text-center">
        <p className="muted mb-4 text-sm">还没有生成过行程。</p>
        <Link href="/" className="btn btn-primary inline-block">去规划</Link>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-semibold">我的行程</h1>
      {rows.map((r) => (
        <Link key={r.id} href={`/trips/${r.id}`} className="panel block p-4 hover:opacity-80">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <strong>{r.title}</strong>
            <span className="muted text-xs">{new Date(r.createdAt).toLocaleString("zh-CN")}</span>
          </div>
          <p className="muted mt-1 text-sm">
            {r.startDate} → {r.endDate} · {r.totalDays} 天 · {r.cities.join(" → ")}
          </p>
          <p className="muted mt-1 text-xs">
            {PLAN_LABEL[r.modelPlanId] ?? r.modelPlanId}档 · {MODE_LABEL[r.budgetMode]} ·
            预计 ¥{Math.round(r.estimatedTotalCents / 100)}
          </p>
        </Link>
      ))}
    </div>
  );
}
