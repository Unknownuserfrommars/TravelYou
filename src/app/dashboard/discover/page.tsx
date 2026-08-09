"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { CityCombobox } from "@/components/CityCombobox";
import { InfoHint } from "@/components/InfoHint";
import { formatDuration } from "@/lib/time";

/**
 * 体验发现。
 *
 * ★ 这一页要证明的不是「AI 找到了」，而是让用户说出：
 *   **「这个我原来不知道，但我真想去。」**
 *   心动标注是双分数模型唯一的 ground truth，所以这一页本身就是数据采集口。
 *
 * ★ 代价（偏移 / 时间 / 花费）必须和推荐**同屏**展示。
 *   点「心动」如果是零成本的，用户会对什么都点，标注就通胀作废了。
 *   要让它成为一次有取舍的选择，而不是一个点赞按钮。
 */

interface Reason {
  dimension: string;
  text: string;
  grounding:
    | { kind: "dna"; field: string; quote: string }
    | { kind: "fact"; key: string; value: string | number };
}

interface ExperienceWindow {
  kind: "always" | "daily" | "seasonal" | "dated" | "ending";
  from?: string; to?: string; months?: number[]; dates?: string[];
  endsAt?: string; note?: string;
}

interface Item {
  id: string;
  title: string;
  domainLabel: string;
  modality: string;
  window: ExperienceWindow;
  facts: Record<string, string | number>;
  trust: { source: string; confidence: number; fetchedAt: string; sponsored: boolean };
  valueScore: number;
  fitScore: number;
  finalScore: number;
  cost: {
    detourKm: number | null;
    extraMinutes: number;
    extraYuan: number;
    routeData?: {
      distanceMeters: number | null;
      durationMinutes: number | null;
      source: "live" | "estimate" | "on_route" | "unavailable";
      provider: string | null;
      fetchedAt: string | null;
    } | null;
  };
  experienced: boolean;
  reasons: Reason[];
}

function windowText(w: ExperienceWindow): string {
  switch (w.kind) {
    case "daily": return `每天 ${w.from}–${w.to}${w.note ? `（${w.note}）` : ""}`;
    case "seasonal": return `只在 ${w.months?.join("、")} 月${w.note ? `（${w.note}）` : ""}`;
    case "dated": return `限定 ${w.dates?.join("、")}`;
    case "ending": return `${w.endsAt} 之后就没有了`;
    default: return "随时";
  }
}

function detourText(item: Item): string {
  const { detourKm, routeData } = item.cost;
  if (routeData?.source === "on_route") return "在原路线上";
  if (detourKm == null || routeData?.source === "unavailable") return "暂无路线数据";

  const distance = Number.isInteger(detourKm) ? String(detourKm) : detourKm.toFixed(1);
  const source = routeData?.source === "live" ? "高德路线" : "估算";
  return `${distance} 公里（${source}）`;
}

function routeSourceText(item: Item): string | null {
  const data = item.cost.routeData;
  if (!data) return null;
  if (data.source === "on_route") return "该体验锚点位于你输入的既有路线上";
  if (data.source === "unavailable") return "未取得可用的路径数据，未用 0 公里代替";

  const provider = data.source === "live" && data.provider === "amap"
    ? "高德路径规划"
    : data.provider ?? "本地距离模型";
  const updated = data.fetchedAt
    ? `，更新于 ${new Date(data.fetchedAt).toLocaleString("zh-CN", { hour12: false })}`
    : "";
  return `偏移数据：${provider}${data.source === "estimate" ? "（估算）" : ""}${updated}`;
}

export default function DiscoverPage() {
  const [cities, setCities] = useState<string[]>(["北京", "上海"]);
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [marked, setMarked] = useState<Record<string, string>>({});
  const [sources, setSources] = useState<string[]>([]);
  const [searched, setSearched] = useState(false);
  const [personalization, setPersonalization] = useState<{
    hasDomains: boolean; hasObsession: boolean; experiencedCount: number;
  } | null>(null);

  const discover = useCallback(async () => {
    const list = cities.map((c) => c.trim()).filter(Boolean);
    if (!list.length || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/experiences", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cities: list }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error?.message ?? "发现失败");
      setItems(d.items ?? []);
      setSources(d.sources ?? []);
      setPersonalization(d.personalization ?? null);
      setSearched(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "发现失败");
    } finally {
      setBusy(false);
    }
  }, [cities, busy]);

  useEffect(() => { void discover(); /* 首屏先跑一次默认路线 */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function react(item: Item, reaction: "excited" | "meh" | "been") {
    setMarked((m) => ({ ...m, [item.id]: reaction }));
    await fetch("/api/experiences", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        experienceId: item.id,
        reaction,
        fitScore: item.fitScore,
        // 存快照，权重改了还能回溯校准
        snapshot: {
          id: item.id, domain: item.domainLabel, title: item.title,
          modality: item.modality, window: item.window, facts: item.facts,
          anchors: [], trust: item.trust,
          value: {
            rarity: 0, uniqueness: 0, seasonality: 0, timeScarcity: 0,
            score: item.valueScore,
          },
        },
      }),
    }).catch(() => { /* 标注失败不该打断浏览 */ });
  }

  const excitedCount = Object.values(marked).filter((r) => r === "excited").length;

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-8">
      <div className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight">
          发现体验
          <InfoHint text={
            "我们找的不是「有什么地方」，而是「什么时候、以什么方式、为什么值得你去」。"
            + "每条推荐都会说清为什么是你，以及为它要多花多少。"
          } />
        </h1>
        <p className="muted mt-1 text-sm">
          先告诉我们大概想去哪一带，我们从中找出你可能没想到、但会心动的体验。
          确认之后才排路线。发现不消耗 Credits。
        </p>
      </div>

      {/* 路线锚点 */}
      <section className="panel space-y-3 p-4">
        <div className="flex items-center justify-between">
          <span className="label">大致路线（只用来判断值不值得为它绕路）</span>
          <button type="button" className="btn btn-ghost text-xs"
            onClick={() => setCities([...cities, ""])}>+ 添加</button>
        </div>
        <div className="space-y-2">
          {cities.map((city, i) => (
            <div key={i} className="flex items-center gap-2">
              <span className="muted w-5 shrink-0 text-center text-xs">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <CityCombobox
                  value={city}
                  ariaLabel={`第 ${i + 1} 个城市`}
                  placeholder="输入城市名 / 拼音"
                  onChange={(next) => setCities(cities.map((c, k) => (k === i ? next : c)))}
                />
              </div>
              {cities.length > 1 && (
                <button type="button" className="icon-btn" aria-label={`删除第 ${i + 1} 个城市`}
                  onClick={() => setCities(cities.filter((_, k) => k !== i))}>×</button>
              )}
            </div>
          ))}
        </div>
        <button className="btn btn-primary" onClick={() => void discover()} disabled={busy}>
          {busy ? "正在找…" : "找找看"}
        </button>
      </section>

      {error && (
        <p className="mt-4 text-sm" style={{ color: "var(--danger, #dc2626)" }}>{error}</p>
      )}

      {searched && !busy && items.length === 0 && (
        <p className="muted mt-6 text-sm">
          这条线上暂时没有能推荐的体验。换几个城市试试，
          或者先去<Link href="/dashboard/profile" className="underline">旅行基因</Link>聊两句，
          我们会更懂你想要什么。
        </p>
      )}

      {/* 画像不够时如实说明 —— 否则「为什么推荐给你」只剩偏移公里，
          看起来像个性化坏了，其实是我们还不了解他 */}
      {personalization && !personalization.hasDomains && items.length > 0 && (
        <div className="panel mt-6 p-3 text-sm">
          现在只能按「稀不稀缺」推荐 —— 我们还不知道你对什么有执念，
          所以说不出「为什么是你」。
          去<Link href="/dashboard/profile" className="underline">聊两句</Link>，
          这一页会完全不一样。
        </div>
      )}

      {items.length > 0 && (
        <p className="muted mt-6 text-xs">
          共 {items.length} 条，来自 {sources.join(" / ")}。按「对你值不值得」排序。
        </p>
      )}

      <div className="mt-3 space-y-4">
        {items.map((item) => {
          const mark = marked[item.id];
          return (
            <article key={item.id} className="panel space-y-3 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="muted text-xs">{item.domainLabel}</span>
                  <h2 className="font-medium">{item.title}</h2>
                  <p className="muted mt-0.5 text-sm">{item.modality}</p>
                </div>
                <div className="shrink-0 text-right text-sm">
                  <div><strong>{item.finalScore}</strong><span className="muted"> 分</span></div>
                  <div className="muted text-xs">
                    匹配 {item.fitScore} · 稀缺 {item.valueScore}
                  </div>
                </div>
              </div>

              {/* 什么时候 —— POI 产品没有这一维 */}
              <p className="text-sm">
                <span className="muted">什么时候：</span>{windowText(item.window)}
              </p>

              {/* ★ 代价与推荐同屏。没有这块，心动标注就是废的 */}
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                <span><span className="muted">路线偏移：</span>{detourText(item)}</span>
                <span><span className="muted">增加时间：</span>{formatDuration(item.cost.extraMinutes)}</span>
                <span><span className="muted">增加花费：</span>¥{item.cost.extraYuan}</span>
                <span>
                  <span className="muted">你的历史：</span>
                  {item.experienced ? "已体验过" : "未体验"}
                </span>
              </div>

              {/* 为什么是你 —— 每条都指回出处 */}
              {item.reasons.length > 0 && (
                <div className="text-sm">
                  <p className="muted text-xs">为什么推荐给你</p>
                  <ul className="mt-1 space-y-1">
                    {item.reasons.map((r, i) => (
                      <li key={i}>
                        · {r.text}
                        <span className="muted">
                          {" — "}
                          {r.grounding.kind === "dna"
                            ? `你说过「${r.grounding.quote}」`
                            : `${r.grounding.key}：${r.grounding.value}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <details className="text-xs">
                <summary className="muted cursor-pointer">数据与事实</summary>
                <p className="muted mt-1">
                  来源 {item.trust.source}（可信度 {item.trust.confidence}，
                  {item.trust.sponsored ? "★ 赞助内容" : "非赞助"}）
                </p>
                {routeSourceText(item) && (
                  <p className="muted mt-1">{routeSourceText(item)}</p>
                )}
                <ul className="mt-1">
                  {Object.entries(item.facts).map(([k, v]) => (
                    <li key={k} className="muted">{k}：{v}</li>
                  ))}
                </ul>
              </details>

              <div className="flex flex-wrap items-center gap-2">
                {([
                  ["excited", "想去"],
                  ["meh", "无感"],
                  ["been", "已经去过"],
                ] as const).map(([value, label]) => (
                  <button key={value} type="button"
                    className={`btn ${mark === value ? "btn-primary" : "btn-ghost"}`}
                    onClick={() => void react(item, value)}>
                    {mark === value ? "✓ " : ""}{label}
                  </button>
                ))}
                {mark === "been" && (
                  <span className="muted text-xs">已记入你的体验清单，以后不再推荐</span>
                )}
              </div>
            </article>
          );
        })}
      </div>

      {excitedCount > 0 && (
        <div className="panel sticky bottom-4 mt-6 flex flex-wrap items-center gap-3 p-4">
          <span className="text-sm">已选 <strong>{excitedCount}</strong> 个想去的体验。</span>
          <Link href="/dashboard" className="btn btn-primary">用它们排一条路线 →</Link>
          <span className="muted text-xs">路线是最后一步，先确定想要什么</span>
        </div>
      )}
    </main>
  );
}
