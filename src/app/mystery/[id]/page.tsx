"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";

/**
 * 开盒界面。
 *
 * ★ 这一页**永远拿不到未开盒子的内容** —— 服务端就没发。
 *   所以这里不需要（也不能）做任何「隐藏」逻辑：没有的东西藏不了，也漏不了。
 */

const REACTIONS = [
  ["love", "😍 太想去了"],
  ["maybe", "🙂 可以试试"],
  ["meh", "😐 一般"],
  ["reject", "🔄 换一个"],
] as const;

/** ★ 「换一个」时问的那一句 —— 兜底同时变成画像的学习机会 */
const REJECT_REASONS = [
  ["too_tiring", "太折腾"],
  ["not_my_thing", "这个主题兴趣不大"],
  ["want_easy", "今天更想轻松"],
  ["just_curious", "没什么，就是想看另一个"],
] as const;

interface BoxItem {
  title: string; category: string;
  startTime: string | null; durationMinutes: number | null;
  ticketCents: number | null; address: string | null; reason: string;
}

interface BoxView {
  id: string; seq: number; dayIndex: number;
  unlockAt: string; teaser: string;
  state: "locked" | "openable" | "opened";
  openedAt?: string;
  chosen?: "primary" | "fallback";
  reaction?: { reaction: string; discoveryHit: boolean; wasKnownBefore: boolean; reason: string | null } | null;
  tier?: "main" | "side";
  content?: { primary: BoxItem; fallback: BoxItem | null };
}

interface TripView {
  trip: { id: string; status: string; itineraryId: string };
  boxes: BoxView[];
  openedCount: number;
  totalCount: number;
}

function clock(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function duration(minutes: number | null): string {
  if (!minutes) return "";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h} 小时${m ? ` ${m} 分` : ""}` : `${m} 分钟`;
}

export default function MysteryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [view, setView] = useState<TripView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [known, setKnown] = useState<Record<string, boolean>>({});
  /** 上一次反馈让后面多少个盒子发生了变化 —— 闭环的可见证据 */
  const [adjusted, setAdjusted] = useState<number>(0);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/mystery/${id}`);
      const d = await res.json();
      if (!res.ok) throw new Error(d.error?.message ?? "读取失败");
      setView(d);
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取失败");
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  async function act(
    boxId: string, chosen: "primary" | "fallback",
    reaction?: string, reason?: string,
  ) {
    setBusy(boxId);
    try {
      const res = await fetch(`/api/mystery/${id}/open`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          boxId, chosen, reaction, reason,
          wasKnownBefore: known[boxId] === true,
        }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error?.message ?? "开盒失败");
      if (typeof d.adjustedBoxes === "number") setAdjusted(d.adjustedBoxes);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "开盒失败");
    } finally {
      setBusy(null);
    }
  }

  if (error) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-8">
        <p className="text-sm" style={{ color: "var(--danger, #dc2626)" }}>{error}</p>
        <button className="btn btn-ghost mt-3" onClick={() => { setError(null); void load(); }}>重试</button>
      </main>
    );
  }

  if (!view) {
    return <main className="mx-auto w-full max-w-3xl px-4 py-8"><p className="muted">加载中…</p></main>;
  }

  const byDay = new Map<number, BoxView[]>();
  for (const b of view.boxes) {
    if (!byDay.has(b.dayIndex)) byDay.set(b.dayIndex, []);
    byDay.get(b.dayIndex)!.push(b);
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8">
      <div className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight">盲盒旅行</h1>
        <p className="muted mt-1 text-sm">
          已开 {view.openedCount} / {view.totalCount} 个盒。
          跨城交通你已经知道（要自己订票），到了之后的一切才是盲的。
          <Link href={`/trips/${view.trip.itineraryId}`} className="ml-2 underline">
            交通信息 →
          </Link>
        </p>

        {/* ★ 闭环的可见证据：你的反馈真的改变了后面的盒子 */}
        {adjusted > 0 && (
          <div className="panel mt-3 p-3 text-sm">
            ✅ 已根据你刚才的反馈调整了后面 <strong>{adjusted}</strong> 个还没开的盒子。
            <span className="muted">（已经开过的不会动 —— 那是历史）</span>
          </div>
        )}
      </div>

      {[...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([dayIndex, boxes]) => (
        <section key={dayIndex} className="mb-6">
          <h2 className="muted mb-2 text-xs">第 {dayIndex} 天</h2>
          <div className="space-y-3">
            {boxes.map((box) => (
              <article key={box.id} className="panel p-4">
                {box.state !== "opened" ? (
                  <>
                    {/* 未开：只有 teaser。内容根本没下发到这里 */}
                    <p className="text-sm">{box.teaser}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      {box.state === "openable" ? (
                        <button className="btn btn-primary" disabled={busy === box.id}
                          onClick={() => void act(box.id, "primary")}>
                          {busy === box.id ? "开启中…" : "开盒"}
                        </button>
                      ) : (
                        <span className="muted text-sm">
                          🔒 {clock(box.unlockAt)} 可开
                        </span>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    {(() => {
                      const item = box.chosen === "fallback" && box.content?.fallback
                        ? box.content.fallback
                        : box.content!.primary;
                      return (
                        <>
                          <h3 className="font-medium">{item.title}</h3>
                          <p className="muted mt-0.5 text-sm">
                            {[
                              item.startTime,
                              duration(item.durationMinutes),
                              item.ticketCents ? `¥${Math.round(item.ticketCents / 100)}` : null,
                            ].filter(Boolean).join(" · ")}
                          </p>
                          {item.address && <p className="muted mt-1 text-xs">{item.address}</p>}
                          {item.reason && <p className="mt-2 text-sm">{item.reason}</p>}
                        </>
                      );
                    })()}

                    {/* B 方案：不喜欢可以当场换 */}
                    {box.content?.fallback && (
                      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                        <span className="muted">不想去？</span>
                        <button className="btn btn-ghost text-xs" disabled={busy === box.id}
                          onClick={() => void act(box.id, box.chosen === "fallback" ? "primary" : "fallback")}>
                          {box.chosen === "fallback"
                            ? `换回「${box.content.primary.title}」`
                            : `换成「${box.content.fallback.title}」`}
                        </button>
                      </div>
                    )}

                    {/* ★★ 开盒瞬间就是 Discovery Hit 的测量点 */}
                    <div className="mt-3 space-y-2">
                      <label className="muted flex items-center gap-2 text-xs">
                        <input type="checkbox" checked={known[box.id] ?? false}
                          onChange={(e) => setKnown({ ...known, [box.id]: e.target.checked })} />
                        这个我之前就知道
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        {REACTIONS.map(([value, label]) => (
                          <button key={value} type="button"
                            className={`btn text-xs ${box.reaction?.reaction === value ? "btn-primary" : "btn-ghost"}`}
                            disabled={busy === box.id}
                            onClick={() => {
                              // 「换一个」不直接顶替 —— 先问哪点没打动你，
                              // 这一问把兜底变成了画像的学习机会
                              if (value === "reject") setAsking(box.id);
                              else void act(box.id, box.chosen ?? "primary", value);
                            }}>
                            {box.reaction?.reaction === value ? "✓ " : ""}{label}
                          </button>
                        ))}
                      </div>

                      {box.reaction?.discoveryHit && (
                        <p className="text-xs" style={{ color: "var(--accent, #2563eb)" }}>
                          ✨ 这就是我们要找的：你原本不知道，但真想去
                        </p>
                      )}

                      {/* 极轻量 Checkpoint：哪一点没打动你 */}
                      {asking === box.id && (
                        <div className="panel p-3">
                          <p className="mb-2 text-xs">哪一点没打动你？</p>
                          <div className="flex flex-wrap gap-2">
                            {REJECT_REASONS.map(([value, label]) => (
                              <button key={value} type="button" className="btn btn-ghost text-xs"
                                disabled={busy === box.id}
                                onClick={() => {
                                  setAsking(null);
                                  void act(box.id,
                                    box.content?.fallback ? "fallback" : "primary",
                                    "reject", value);
                                }}>
                                {label}
                              </button>
                            ))}
                          </div>
                          <p className="muted mt-2 text-xs">
                            你选的原因会写回旅行画像 —— 后面的盒子会因此不一样
                          </p>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </article>
            ))}
          </div>
        </section>
      ))}
    </main>
  );
}
