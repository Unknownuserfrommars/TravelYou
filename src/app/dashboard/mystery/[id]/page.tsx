"use client";

import { use, useCallback, useEffect, useState } from "react";
import type { MysteryTransportView } from "@/lib/mystery/access";
import type { BudgetAmount } from "@/lib/types/trip";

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

/**
 * 返回。
 *
 * ★ 走之前先请服务端丢弃这份草稿 —— 没确认过的盲盒，离开就该像没开过一样：
 *   行程列表里不留记录，对应的普通行程也不再被它遮蔽。
 *
 * ★ 能不能删由**服务端**判断（已确认交通或已开过盒的会被挡下来）。
 *   这里不做任何前置判断：客户端的 view 可能是几秒前的，
 *   而且把「什么该保留」这条规则复制到前端，迟早会和后端走岔。
 *
 * ★ 请求失败也照常返回。列表接口会再清一次，用户不该因为一个清理动作卡在页面上。
 */
function BackButton({ tripId, discardsDraft = false }: { tripId: string; discardsDraft?: boolean }) {
  const [leaving, setLeaving] = useState(false);

  async function goBack() {
    if (leaving) return;
    setLeaving(true);
    try {
      await fetch(`/api/mystery/${tripId}/discard`, { method: "POST" });
    } catch {
      // 网络问题不该挡住返回；GET /api/mystery 会兜住这次没删掉的草稿。
    }
    try {
      const previous = new URL(document.referrer);
      if (previous.origin === window.location.origin
        && previous.pathname === "/dashboard/mystery") {
        // ★ 必须整页跳转，不能 history.back()：后退会命中 bfcache 或路由缓存，
        //   列表接口不重新请求，刚删掉的草稿还会显示在那儿。
        window.location.assign("/dashboard/mystery");
        return;
      }
    } catch {
      // 直接打开详情页时没有可用的站内来源，退回固定的上一级。
    }
    window.location.assign("/dashboard/mystery");
  }

  // ★ 不弹确认框 —— 那会毁掉「和没开过一样」的手感。但按钮要把后果说清楚：
  //   刷新过几次才等来的这个抽取，点下去就没了，用户有权在点之前知道。
  return (
    <button type="button" className="btn btn-ghost mb-4" onClick={goBack} disabled={leaving}>
      {leaving ? "返回中…" : discardsDraft ? "返回（放弃这次抽取）" : "返回"}
    </button>
  );
}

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
  trip: { id: string; status: string; itineraryId: string | null; trial?: boolean };
  transport: MysteryTransportView;
  boxes: BoxView[];
  openedCount: number;
  totalCount: number;
}

const INTERCITY_MODE_LABEL: Record<string, string> = {
  highspeed_rail: "高铁", train: "火车", flight: "飞机", bus: "长途汽车", car: "自驾",
};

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

function yuan(cents: number): string {
  return `¥${Math.round(cents / 100).toLocaleString("zh-CN")}`;
}

function amountText(amount: BudgetAmount): string {
  return amount.kind === "exact"
    ? yuan(amount.cents)
    : `${yuan(amount.minCents)}–${yuan(amount.maxCents)}`;
}

function distance(meters: number | undefined): string {
  if (meters == null) return "";
  return meters < 1_000 ? `${Math.round(meters)} 米` : `${(meters / 1_000).toFixed(1)} 公里`;
}

export default function MysteryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [view, setView] = useState<TripView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [transportBusy, setTransportBusy] = useState<"refresh" | "confirm" | null>(null);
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

  async function actOnTransport(action: "refresh" | "confirm") {
    if (action === "confirm" && !window.confirm(
      "确认后将锁定当前航班/车次；本次盲盒行程结束前不能更换为另一趟。确定继续吗？",
    )) return;
    setTransportBusy(action);
    setError(null);
    try {
      const res = await fetch(`/api/mystery/${id}/transport`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message ?? "交通方案操作失败");
      setView(data);
    } catch (transportError) {
      setError(transportError instanceof Error ? transportError.message : "交通方案操作失败");
    } finally {
      setTransportBusy(null);
    }
  }

  if (error) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-8">
        <BackButton tripId={id} />
        <p className="text-sm" style={{ color: "var(--danger, #dc2626)" }}>{error}</p>
        <button className="btn btn-ghost mt-3" onClick={() => { setError(null); void load(); }}>重试</button>
      </main>
    );
  }

  if (!view) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-8">
        <BackButton tripId={id} />
        <p className="muted">加载中…</p>
      </main>
    );
  }

  const byDay = new Map<number, BoxView[]>();
  for (const b of view.boxes) {
    if (!byDay.has(b.dayIndex)) byDay.set(b.dayIndex, []);
    byDay.get(b.dayIndex)!.push(b);
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8">
      <BackButton tripId={id} discardsDraft={!view.transport.confirmed} />
      <div className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight">盲盒旅行</h1>
        <p className="muted mt-1 text-sm">
          {!view.trip.trial && `已开 ${view.openedCount} / ${view.totalCount} 个盒。`}
          {view.transport.confirmed
            ? "交通已经确认，到了之后的一切按时间揭晓。"
            : "先从混合池抽取并确认交通，再进入活动盲盒。"}
          <a href="#mystery-transport" className="ml-2 underline">
            交通信息 →
          </a>
        </p>

        {/* ★ 闭环的可见证据：你的反馈真的改变了后面的盒子 */}
        {adjusted > 0 && (
          <div className="panel mt-3 p-3 text-sm">
            ✅ 已根据你刚才的反馈调整了后面 <strong>{adjusted}</strong> 个还没开的盒子。
            <span className="muted">（已经开过的不会动 —— 那是历史）</span>
          </div>
        )}
      </div>

      <section id="mystery-transport" className="panel mb-6 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-medium">随机交通池</h2>
            <p className="muted mt-1 text-xs">
              火车与飞机同池抽取；航班会适度增权，但不会做成机械的五五开。
            </p>
          </div>
          {view.transport.confirmed ? (
            <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs text-emerald-800">
              ✓ 已确认并锁定
            </span>
          ) : (
            <span className="muted text-xs">
              还可刷新 {view.transport.refreshesRemaining} 次
            </span>
          )}
        </div>
        <p className="muted mt-1 text-xs">
          {view.transport.startDate} → {view.transport.endDate} · {view.transport.cities.join(" → ")}
        </p>
        <div className="mt-3 space-y-3">
          {view.transport.legs.map((leg) => {
            const ticket = leg.ticket;
            const accessSegments = ticket.segments.filter((segment) =>
              segment.kind === "ground" && segment.role === "additional");
            return (
              <div key={leg.legIndex} className="border-t pt-3 text-sm"
                style={{ borderColor: "var(--border)" }}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <strong>{leg.fromCity} → {leg.toCity}</strong>
                  <span>{INTERCITY_MODE_LABEL[ticket.mode] ?? ticket.mode}</span>
                </div>
                <p className="muted mt-1 text-xs">
                  {leg.departDate}
                  {ticket.providerRef ? ` · ${ticket.providerRef}` : ""}
                  {ticket.departTime && ticket.arriveTime
                    ? ` · ${ticket.departTime}–${ticket.arriveTime}` : ""}
                  {ticket.seatName ? ` · ${ticket.seatName}` : ""}
                  {` · 全程 ${duration(ticket.durationMinutes)}`}
                </p>
                {ticket.fromStation && ticket.toStation && (
                  <p className="muted mt-1 text-xs">
                    主交通站点：{ticket.fromStation} → {ticket.toStation}
                  </p>
                )}
                {accessSegments.map((segment, accessIndex) => (
                  <div key={`${leg.legIndex}-access-${accessIndex}`}
                    className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                    <p className="font-medium">附加行程 · 不计入盲盒主要行程</p>
                    <p className="mt-1">
                      {segment.fromName} → {segment.toName}
                      {segment.accessMode === "walking" ? " · 步行"
                        : segment.accessMode === "transit" ? " · 公共交通" : " · 驾车/网约车"}
                    </p>
                    <p className="mt-1 tabular-nums">
                      {segment.departTime}–{segment.arriveTime}
                      {segment.distanceMeters != null ? ` · ${distance(segment.distanceMeters)}` : ""}
                      {` · ${duration(segment.durationMinutes)}`}
                      {segment.costCents != null
                        ? ` · ${segment.costEstimated ? "约 " : ""}${yuan(segment.costCents)}` : ""}
                    </p>
                    <p className="mt-1 text-amber-800">
                      距离与耗时：{segment.provider === "amap" ? "高德路径数据" : "估算"}
                      {segment.costEstimated ? "；费用为估算" : "；费用来自路径结果"}
                      {segment.fetchedAt
                        ? `；数据时间 ${new Date(segment.fetchedAt).toLocaleString("zh-CN")}` : ""}
                    </p>
                  </div>
                ))}
                {ticket.flightFare ? (
                  <div className="mt-2 rounded-lg bg-[var(--bg)] p-3 text-xs">
                    <p className="font-medium">含税价 {yuan(ticket.flightFare.totalCents)}</p>
                    <p className="muted mt-1 tabular-nums">
                      票面价 {yuan(ticket.flightFare.baseFareCents)}
                      {` + 民航发展基金 ${yuan(ticket.flightFare.civilAviationFundCents)}`}
                      {` + 燃油附加费 ${yuan(ticket.flightFare.fuelSurchargeCents)}`}
                      {` = 含税 ${yuan(ticket.flightFare.totalCents)}`}
                    </p>
                    <p className="muted mt-1">
                      税费按 2026-06-05 国内标准估算（儿童自动按减免规则）；出票页金额优先。
                    </p>
                    {ticket.amount.kind === "exact"
                      && ticket.amount.cents !== ticket.flightFare.totalCents && (
                      <p className="muted mt-1">
                        含附加接驳的全段费用约 {yuan(ticket.amount.cents)}。
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="mt-2 text-sm">
                    {accessSegments.length ? "含附加接驳的全段费用 " : "票价 "}
                    {amountText(ticket.amount)}
                  </p>
                )}
                {ticket.availability && <p className="muted mt-1 text-xs">余票：{ticket.availability}</p>}
                {ticket.bookingUrl && view.transport.confirmed && (
                  <a href={ticket.bookingUrl} target="_blank" rel="noreferrer"
                    className="mt-1 inline-block text-xs underline">
                    前往购票平台确认 →
                  </a>
                )}
              </div>
            );
          })}
          {!view.transport.legs.length && <p className="muted text-sm">本次没有跨城交通。</p>}
        </div>
        {!view.transport.confirmed && view.transport.legs.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2 border-t pt-4"
            style={{ borderColor: "var(--border)" }}>
            <button type="button" className="btn btn-ghost"
              disabled={transportBusy !== null || view.transport.refreshesRemaining <= 0}
              onClick={() => void actOnTransport("refresh")}>
              {transportBusy === "refresh"
                ? "正在重新抽取…"
                : `换一组（剩 ${view.transport.refreshesRemaining} 次）`}
            </button>
            <button type="button" className="btn btn-primary"
              disabled={transportBusy !== null}
              onClick={() => void actOnTransport("confirm")}>
              {transportBusy === "confirm" ? "确认中…" : "确认选择并锁定行程"}
            </button>
          </div>
        )}
      </section>

      {!view.transport.confirmed && (
        <div className="panel p-4 text-sm">
          🔒 活动盲盒会在你确认交通后出现；确认前服务端不会下发任何活动提示。
        </div>
      )}

      {view.trip.trial && view.transport.confirmed && (
        <div className="panel p-4 text-sm">
          ✅ 本次交通盲盒测试已确认。当前测试入口只验证真实票池、刷新和锁定规则，
          不会额外生成收费的活动行程。
        </div>
      )}

      {view.transport.confirmed && [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([dayIndex, boxes]) => (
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
