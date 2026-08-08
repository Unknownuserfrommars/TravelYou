"use client";

import { use, useEffect, useState } from "react";
import type { BudgetAmount, TripPlan } from "@/lib/types/trip";

const MODE_LABEL: Record<string, string> = { budget: "穷游", balanced: "均衡", comfortable: "舒适" };
const CAT_LABEL: Record<string, string> = {
  intercity: "往返及跨城交通", accommodation: "住宿", localTransit: "当地交通",
  dining: "餐饮", tickets: "门票与活动", contingency: "机动金",
};
const SOURCE_LABEL: Record<string, string> = {
  live: "实时", test: "测试", estimate: "估算", seed: "离线数据",
};
const TRANSIT_LABEL: Record<string, string> = {
  walking: "步行", transit: "公交/地铁", driving: "驾车", taxi: "打车",
};
const INTERCITY_MODE_LABEL: Record<string, string> = {
  highspeed_rail: "高铁", train: "火车", flight: "飞机", bus: "长途汽车", car: "自驾",
};
const SEGMENT_LABEL: Record<string, string> = {
  rail: "铁路", flight: "航班", ground: "地面接驳",
};

function hoursText(minutes: number): string {
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

const yuan = (cents: number) => `¥${Math.round(cents / 100).toLocaleString("zh-CN")}`;
const cityScope = (city: { cityName: string; areaName?: string }) =>
  city.areaName ? `${city.cityName} · ${city.areaName}` : city.cityName;
function amountText(a: BudgetAmount): string {
  return a.kind === "exact" ? yuan(a.cents) : `${yuan(a.minCents)} – ${yuan(a.maxCents)}`;
}

export default function TripDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [plan, setPlan] = useState<TripPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetch(`/api/itineraries/${id}`)
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error?.message ?? "加载失败");
        if (d.mysteryMode && d.mysteryTripId) {
          window.location.replace(`/dashboard/mystery/${d.mysteryTripId}`);
          return;
        }
        if (!d.plan) throw new Error("行程数据不完整");
        setPlan(d.plan);
      })
      .catch((e) => setError((e as Error).message));
  }, [id]);

  /**
   * 把这份行程变成盲盒。
   * ★ 不重新规划 —— 行程已经通过全部校验，盲盒只是换一种交付方式。
   */
  async function makeMystery() {
    setBusy(true);
    try {
      const res = await fetch("/api/mystery", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ itineraryId: id }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error?.message ?? "创建盲盒失败");
      window.location.href = `/dashboard/mystery/${d.tripId}`;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function switchMode(mode: string) {
    setBusy(true);
    const res = await fetch(`/api/itineraries/${id}/rebudget`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ budgetMode: mode }),
    });
    const d = await res.json();
    setBusy(false);
    if (res.ok) setPlan(d.plan);
    else setError(d.error?.message ?? "切换失败");
  }

  function copyMarkdown() {
    if (!plan) return;
    const lines: string[] = [`# ${plan.summary.title}`, ""];
    lines.push(`${plan.summary.startDate} → ${plan.summary.endDate}（${plan.summary.totalDays} 天），`
      + `${plan.summary.travelers.count} 人，预算 ${yuan(plan.summary.totalBudgetCents)}，`
      + `预计 ${yuan(plan.summary.estimatedTotalCents)}`, "");
    lines.push("## 跨城交通");
    for (const leg of plan.intercityLegs) {
      const option = leg.options[0];
      lines.push(
        `- ${leg.departDate} ${leg.fromCity} → ${leg.toCity}`
        + `（${INTERCITY_MODE_LABEL[leg.mode] ?? leg.mode}）`
        + (option?.providerRef
          ? `：${option.providerRef} ${option.departTime}–${option.arriveTime} ${option.seatName ?? ""} ${amountText(option.amount)}`
          : `：铁路估算 ${amountText(leg.price.amount)}`),
      );
    }
    lines.push("");
    for (const day of plan.days) {
      const segment = plan.citySegments.find((city) => city.cityName === day.cityName);
      lines.push(`## 第 ${day.dayIndex} 天 · ${day.date} · ${segment ? cityScope(segment) : day.cityName}`
        + `${day.theme ? ` — ${day.theme}` : ""}`);
      day.activities.forEach((a, i) => {
        lines.push(`- **${a.startTime}** ${a.name}（${a.durationMinutes} 分钟${a.ticketCents ? `，门票 ${yuan(a.ticketCents)}/人` : ""}）`);
        lines.push(`  - ${a.reason}`);
        const t = day.transits[i];
        if (t) lines.push(`  - ↓ ${TRANSIT_LABEL[t.mode]} ${t.durationMinutes} 分钟 / ${(t.distanceMeters / 1000).toFixed(1)} km`);
      });
      lines.push("");
    }
    lines.push("## 预算");
    for (const [key, cat] of Object.entries(plan.budget.categories)) {
      lines.push(`- ${CAT_LABEL[key]}：${yuan(cat.subtotalCents)}`);
    }
    navigator.clipboard.writeText(lines.join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  if (error) return <p className="text-sm text-red-500">{error}</p>;
  if (!plan) return <p className="muted text-sm">加载中…</p>;

  const s = plan.summary;
  const overBudget = plan.budget.gapCents < 0;

  return (
    <div className="space-y-5">
      <header className="space-y-2">
        <h1 className="text-xl font-semibold">{s.title}</h1>
        <p className="muted text-sm">
          {s.startDate} → {s.endDate} · {s.totalDays} 天 · {s.travelers.count} 人 ·
          {plan.citySegments.map(cityScope).join(" → ")}
        </p>
        <div className="no-print flex flex-wrap gap-2">
          {["budget", "balanced", "comfortable"].map((m) => (
            <button key={m} className={`btn ${s.budgetMode === m ? "btn-primary" : "btn-ghost"}`}
              disabled={busy} onClick={() => switchMode(m)}>
              {MODE_LABEL[m]}
            </button>
          ))}
          <span className="muted self-center text-xs">切换不额外扣费</span>
          <div className="ml-auto flex gap-2">
            {/* 把已生成的行程变成盲盒 —— 不重新规划，只是换一种交付方式 */}
            <button className="btn btn-ghost" disabled={busy} onClick={makeMystery}>
              🎁 变成盲盒
            </button>
            <button className="btn btn-ghost" onClick={copyMarkdown}>{copied ? "已复制" : "复制 Markdown"}</button>
            <button className="btn btn-ghost" onClick={() => window.print()}>打印</button>
          </div>
        </div>
      </header>

      {plan.warnings.length > 0 && (
        <section className="panel space-y-1 p-4">
          {plan.warnings.map((w, i) => (
            <p key={i} className={`text-sm ${w.severity === "warn" ? "text-amber-500" : "muted"}`}>
              · {w.message}
            </p>
          ))}
        </section>
      )}

      <section className="panel p-5">
        <h2 className="mb-3 text-base font-semibold">预算</h2>
        <div className="mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className="text-2xl font-semibold">{yuan(plan.budget.estimatedTotalCents)}</span>
          <span className="muted text-sm">
            区间 {yuan(plan.budget.estimatedMinCents)} – {yuan(plan.budget.estimatedMaxCents)}
          </span>
          <span className={`text-sm ${overBudget ? "text-red-500" : "text-emerald-500"}`}>
            {overBudget ? `超预算 ${yuan(-plan.budget.gapCents)}` : `预算内，余 ${yuan(plan.budget.gapCents)}`}
          </span>
        </div>
        <div className="space-y-1 text-sm">
          {Object.entries(plan.budget.categories).map(([key, cat]) => (
            <div key={key} className="flex justify-between border-b py-1.5 last:border-0"
              style={{ borderColor: "var(--border)" }}>
              <span>{CAT_LABEL[key]}</span>
              <span>{yuan(cat.subtotalCents)}</span>
            </div>
          ))}
        </div>
        {!!plan.budget.cuttableSuggestions.length && (
          <div className="mt-3 text-sm">
            <p className="muted mb-1">可削减：</p>
            {plan.budget.cuttableSuggestions.map((c, i) => <p key={i}>· {c}</p>)}
          </div>
        )}
      </section>

      <section className="panel p-5">
        <h2 className="mb-3 text-base font-semibold">跨城交通</h2>
        <div className="space-y-3 text-sm">
          {plan.intercityLegs.map((leg) => (
            <div key={leg.legIndex} className="border-b pb-3 last:border-0 last:pb-0"
              style={{ borderColor: "var(--border)" }}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <strong>
                  {leg.fromCity} → {leg.toCity}
                  <span className="ml-2 rounded px-1.5 py-0.5 text-xs font-normal"
                    style={{ background: "var(--border)" }}>
                    {INTERCITY_MODE_LABEL[leg.mode] ?? leg.mode}
                  </span>
                </strong>
                <span>{amountText(leg.price.amount)}</span>
              </div>
              <p className="muted text-xs">
                {leg.departDate} · 门到门约 {hoursText(leg.durationMinutes)}
                {leg.vehicleMinutes && `（${leg.mode === "flight" ? "飞行" : "乘坐"} ${hoursText(leg.vehicleMinutes)}）`}
                · {SOURCE_LABEL[leg.price.sourceType]}
              </p>
              {/* 多段路线（邻近机场接驳、中转）展开显示，单段无需重复 */}
              {leg.segments && leg.segments.length > 1 && (
                <ol className="mt-2 space-y-1 border-l pl-3 text-xs"
                  style={{ borderColor: "var(--border)" }}>
                  {leg.segments.map((seg, i) => (
                    <li key={`${seg.ref ?? "ground"}-${i}`} className="flex flex-wrap gap-x-2">
                      <span className="muted">{SEGMENT_LABEL[seg.kind] ?? seg.kind}</span>
                      {seg.ref && <strong>{seg.ref}</strong>}
                      <span>{seg.fromName} {seg.departTime} → {seg.toName} {seg.arriveTime}</span>
                      <span className="muted">{seg.durationMinutes} 分钟</span>
                      {seg.seatName && <span className="muted">{seg.seatName}</span>}
                    </li>
                  ))}
                </ol>
              )}
              {leg.options.some((option) => option.providerRef) && (
                <div className="mt-2 space-y-1">
                  {leg.options.map((option) => (
                    <div key={`${option.providerRef}-${option.departTime}`} className="flex flex-wrap gap-x-2 text-xs">
                      <strong>{option.providerRef}</strong>
                      <span>{option.fromStation ?? leg.fromCity} {option.departTime} → {option.toStation ?? leg.toCity} {option.arriveTime}</span>
                      <span>{option.seatName} · {option.availability}</span>
                      <span>{amountText(option.amount)} / {s.travelers.count} 人</span>
                    </div>
                  ))}
                </div>
              )}
              {leg.note && <p className="mt-1 text-xs text-amber-500">{leg.note}</p>}
              {leg.options[0]?.bookingUrl && (
                <a className="no-print text-xs underline" href={leg.options[0].bookingUrl}
                  target="_blank" rel="noreferrer">
                  {leg.mode === "flight" ? "前往航司/购票平台确认并出票 →" : "前往 12306 确认并购票 →"}
                </a>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="panel p-5">
        <h2 className="mb-3 text-base font-semibold">住宿</h2>
        <div className="space-y-3 text-sm">
          {plan.stays.map((stay) => (
            <div key={stay.cityName}>
              <div className="flex flex-wrap justify-between gap-2">
                <strong>{stay.cityName} · {stay.areaName}</strong>
                <span>{amountText(stay.nightlyAmount)} / 间夜</span>
              </div>
              <p className="muted text-xs">
                {stay.checkInDate} 入住 · {stay.nights} 晚 · {stay.rooms} 间 · {stay.areaReason}
              </p>
            </div>
          ))}
          {!plan.stays.length && <p className="muted">当日往返，无需住宿。</p>}
        </div>
      </section>

      {plan.days.map((day) => (
        <section key={day.dayIndex} className="panel p-5">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">
              第 {day.dayIndex} 天 · {cityScope(
                plan.citySegments.find((city) => city.cityName === day.cityName) ?? day,
              )}
              {day.theme && <span className="muted font-normal"> — {day.theme}</span>}
            </h2>
            <span className="muted text-xs">
              {day.date} · 约 {Math.floor(day.dailyTotalMinutes / 60)} 小时 · {yuan(day.dailyCostCents)}
            </span>
          </div>

          <ol className="space-y-3">
            {day.activities.map((a, i) => (
              <li key={`${a.poiId}-${i}`}>
                <div className="flex gap-3">
                  <span className="w-12 shrink-0 text-sm font-medium tabular-nums">{a.startTime}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <strong className="text-sm">{a.name}</strong>
                      <span className="muted text-xs">{a.durationMinutes} 分钟</span>
                      {a.ticketCents > 0 && <span className="muted text-xs">门票 {yuan(a.ticketCents)}/人</span>}
                    </div>
                    <p className="muted mt-0.5 text-xs">{a.address}</p>
                    {a.reason && <p className="mt-1 text-xs">{a.reason}</p>}
                    <a className="no-print text-xs underline" href={a.amapUri} target="_blank" rel="noreferrer">
                      在地图中查看 →
                    </a>
                  </div>
                </div>
                {day.transits[i] && (
                  <p className="muted ml-15 mt-2 pl-0 text-xs">
                    ↓ {TRANSIT_LABEL[day.transits[i].mode]} 约 {day.transits[i].durationMinutes} 分钟 ·
                    {(day.transits[i].distanceMeters / 1000).toFixed(1)} km
                    {day.transits[i].costCents > 0 && ` · ${yuan(day.transits[i].costCents)}`}
                  </p>
                )}
              </li>
            ))}
          </ol>

          {!!day.notes.length && (
            <div className="mt-3 text-xs">
              {day.notes.map((n, i) => <p key={i} className="muted">· {n}</p>)}
            </div>
          )}
        </section>
      ))}

      <section className="panel p-5 text-xs">
        <h2 className="mb-2 text-base font-semibold">数据来源</h2>
        {plan.provenance.map((p, i) => (
          <p key={i} className="muted">
            {p.domain} · {p.provider} · {SOURCE_LABEL[p.sourceType]} · {p.coverage} ·
            更新于 {new Date(p.fetchedAt).toLocaleString("zh-CN")}
          </p>
        ))}
        <p className="muted mt-2">
          生成档位 {s.modelPlanId} · 生成于 {new Date(s.generatedAt).toLocaleString("zh-CN")}
        </p>
      </section>
    </div>
  );
}
