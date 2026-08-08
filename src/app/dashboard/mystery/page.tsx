"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { InfoHint } from "@/components/InfoHint";

/**
 * 我的盲盒。
 *
 * ★ 这一页只列「有哪些盲盒行程、开到第几个了」——
 *   任何盒子的内容都不在这里，遮蔽由服务端保证（见 mystery/store.ts）。
 */

interface TripRow {
  id: string;
  itineraryId: string;
  status: string;
  createdAt: string;
  total: number;
  opened: number;
}

const STATUS_LABEL: Record<string, string> = {
  active: "进行中",
  completed: "已结束",
  abandoned: "已放弃",
};

export default function MysteryListPage() {
  const [trips, setTrips] = useState<TripRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/mystery")
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error?.message ?? "加载失败");
        setTrips(d.trips ?? []);
      })
      .catch((e) => setError((e as Error).message));
  }, []);

  return (
    <main>
      <div className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight">
          我的盲盒
          <InfoHint text={
            "知道去哪，不知道会遇见什么。跨城交通你自己订（所以看得到），"
            + "到了之后的一切按时间一个一个揭晓。"
          } />
        </h1>
        <p className="muted mt-1 text-sm">确定性负责安全，不确定性负责惊喜。</p>
      </div>

      {error && <p className="text-sm" style={{ color: "var(--danger, #dc2626)" }}>{error}</p>}
      {!trips && !error && <p className="muted text-sm">加载中…</p>}

      {trips?.length === 0 && (
        <div className="panel p-4 text-sm">
          还没有盲盒行程。
          <Link href="/dashboard/trips" className="mx-1 underline">挑一份已生成的行程</Link>
          ，点「🎁 变成盲盒」就行 —— 不用重新规划。
        </div>
      )}

      <div className="space-y-3">
        {trips?.map((t) => (
          <Link key={t.id} href={`/dashboard/mystery/${t.id}`}
            className="panel block p-4 hover:underline">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">
                🎁 盲盒行程
                <span className="muted ml-2 text-xs">{STATUS_LABEL[t.status] ?? t.status}</span>
              </span>
              <span className="muted text-sm">
                已开 {t.opened} / {t.total}
              </span>
            </div>
            <p className="muted mt-1 text-xs">
              {new Date(t.createdAt).toLocaleString("zh-CN")}
            </p>
          </Link>
        ))}
      </div>
    </main>
  );
}
