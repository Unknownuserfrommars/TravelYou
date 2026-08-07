"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AUTH_DISABLED } from "@/lib/auth/config";

const INTERESTS = ["历史", "人文", "自然", "美食", "购物", "摄影", "亲子", "夜生活"];
const GROUP_TYPES = [
  { v: "solo", l: "独自" }, { v: "couple", l: "情侣" }, { v: "friends", l: "朋友" },
  { v: "family", l: "亲子" }, { v: "with_elderly", l: "带老人" },
];
const PACES = [{ v: "relaxed", l: "轻松" }, { v: "balanced", l: "适中" }, { v: "intensive", l: "紧凑" }];
const MODES = [{ v: "budget", l: "穷游" }, { v: "balanced", l: "均衡" }, { v: "comfortable", l: "舒适" }];

interface Plan { id: string; displayName: string; modelId: string; thinking: boolean; baseCredits: number }
interface Quote { quoteId: string; quotedCredits: number; tripDays: number; available: number; sufficient: boolean }
interface Suggestion { suggestedOrder: string[]; savedMinutes: number; changed: boolean; estimated: boolean }

function today(offset = 0) {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

export default function PlanPage() {
  const router = useRouter();
  const [authed, setAuthed] = useState<boolean | null>(AUTH_DISABLED ? true : null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [placeData, setPlaceData] = useState<"amap" | "seed">("seed");

  const [originCity, setOriginCity] = useState("上海");
  const [returnCity, setReturnCity] = useState("上海");
  const [startDate, setStartDate] = useState(today(7));
  const [endDate, setEndDate] = useState(today(10));
  const [cities, setCities] = useState<string[]>(["北京", "天津"]);
  const [count, setCount] = useState(2);
  const [groupType, setGroupType] = useState("couple");
  const [budgetYuan, setBudgetYuan] = useState(6000);
  const [interests, setInterests] = useState<string[]>(["历史", "美食"]);
  const [pace, setPace] = useState("balanced");
  const [budgetMode, setBudgetMode] = useState("balanced");
  const [special, setSpecial] = useState("");

  const [planId, setPlanId] = useState("quick");
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ stageLabel: string | null; progress: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!AUTH_DISABLED) {
      fetch("/api/me").then((r) => r.json()).then((d) => setAuthed(Boolean(d.user)));
    }
    fetch("/api/model-plans").then((r) => r.json()).then((d) => {
      setPlans(d.plans);
      setPlaceData(d.placeData);
    });
  }, []);

  // 轮询任务状态
  useEffect(() => {
    if (!jobId) return;
    const timer = setInterval(async () => {
      const res = await fetch(`/api/generations/${jobId}`);
      const d = await res.json();
      if (!res.ok) return;
      setProgress({ stageLabel: d.stageLabel, progress: d.progress });
      if (d.status === "succeeded" && d.itineraryId) {
        clearInterval(timer);
        router.push(`/trips/${d.itineraryId}`);
      }
      if (d.status === "failed") {
        clearInterval(timer);
        setJobId(null);
        setProgress(null);
        setBusy(false);
        setError(`${d.error?.message ?? "生成失败"}${d.error?.refunded ? "（Credits 已退回）" : ""}`);
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [jobId, router]);

  const totalDays = Math.max(
    1,
    Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000) + 1,
  );
  const cleanCities = cities.map((c) => c.trim()).filter(Boolean);
  const tooManyCities = cleanCities.length > totalDays;

  function buildRequest() {
    return {
      originCity: originCity.trim(),
      returnCity: (returnCity || originCity).trim(),
      startDate,
      endDate,
      cities: cleanCities.map((name, i) => ({ name, order: i })),
      travelers: { count, groupType },
      totalBudget: { amountCents: Math.round(budgetYuan * 100), currency: "CNY" },
      interests,
      pace,
      budgetMode,
      ...(special.trim() ? { specialRequirements: special.trim() } : {}),
    };
  }

  async function call<T>(url: string, body: unknown): Promise<T> {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error?.message ?? "请求失败");
    return json as T;
  }

  async function doSuggest() {
    setBusy(true); setError(null);
    try {
      setSuggestion(await call<Suggestion>("/api/routes/suggest", {
        originCity, returnCity: returnCity || originCity, cities: cleanCities,
      }));
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }

  async function doQuote() {
    setBusy(true); setError(null); setQuote(null);
    try {
      setQuote(await call<Quote>("/api/generation-quotes", {
        request: buildRequest(), modelPlanId: planId,
      }));
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }

  async function doGenerate() {
    if (!quote) return;
    setBusy(true); setError(null);
    try {
      const d = await call<{ jobId: string }>("/api/generations", {
        quoteId: quote.quoteId,
        request: buildRequest(),
        idempotencyKey: crypto.randomUUID(),
      });
      setJobId(d.jobId);
      setProgress({ stageLabel: "排队中", progress: 0 });
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }

  if (authed === false) {
    return (
      <div className="panel p-6 text-center">
        <p className="mb-4">请先登录后使用。</p>
        <Link href="/login" className="btn btn-primary inline-block">去登录</Link>
      </div>
    );
  }

  if (jobId) {
    return (
      <div className="panel mx-auto max-w-md p-6 text-center">
        <h2 className="mb-2 text-lg font-semibold">正在生成行程</h2>
        <p className="muted mb-5 text-sm">{progress?.stageLabel ?? "准备中"}…</p>
        <div className="h-2 w-full overflow-hidden rounded-full" style={{ background: "var(--border)" }}>
          <div
            className="h-full transition-all duration-500"
            style={{ width: `${progress?.progress ?? 0}%`, background: "var(--accent)" }}
          />
        </div>
        <p className="muted mt-4 text-xs">
          生成失败会自动退回已冻结的 Credits，可以放心等待。
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">规划一次多城旅行</h1>
        <p className="muted mt-1 text-sm">
          景点数据来源：{placeData === "amap" ? "高德实时 POI" : "内置离线数据集（未配置高德 Key）"}
        </p>
        <p className="mt-1 text-sm text-amber-500">
          烟雾测试模式：跨城交通仅规划火车，并实时查询 12306 可售车次。
        </p>
      </div>

      <section className="panel space-y-4 p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label">出发城市</label>
            <input className="field" value={originCity} onChange={(e) => setOriginCity(e.target.value)} />
          </div>
          <div>
            <label className="label">返程城市</label>
            <input className="field" value={returnCity} placeholder="默认同出发地"
              onChange={(e) => setReturnCity(e.target.value)} />
          </div>
          <div>
            <label className="label">出发日期</label>
            <input className="field" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          <div>
            <label className="label">结束日期</label>
            <input className="field" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </div>
        </div>

        <div>
          <div className="mb-2 flex items-center justify-between">
            <label className="label mb-0">目的地城市（共 {totalDays} 天）</label>
            <button className="btn btn-ghost" onClick={() => setCities([...cities, ""])}>+ 添加</button>
          </div>
          <div className="space-y-2">
            {cities.map((c, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="muted w-5 text-center text-xs">{i + 1}</span>
                <input
                  className="field"
                  value={c}
                  onChange={(e) => setCities(cities.map((x, k) => (k === i ? e.target.value : x)))}
                />
                <button className="btn btn-ghost" disabled={i === 0}
                  onClick={() => {
                    const next = [...cities];
                    [next[i - 1], next[i]] = [next[i], next[i - 1]];
                    setCities(next);
                  }}>↑</button>
                <button className="btn btn-ghost" disabled={cities.length === 1}
                  onClick={() => setCities(cities.filter((_, k) => k !== i))}>×</button>
              </div>
            ))}
          </div>
          {tooManyCities && (
            <p className="mt-2 text-sm text-red-500">
              城市数（{cleanCities.length}）不能超过行程天数（{totalDays}），每城至少一天。
            </p>
          )}
          <div className="mt-3 flex items-center gap-3">
            <button className="btn btn-ghost" disabled={busy || !cleanCities.length} onClick={doSuggest}>
              看看更顺路的顺序
            </button>
            {suggestion && (
              <span className="text-sm">
                {suggestion.changed ? (
                  <>
                    建议：{suggestion.suggestedOrder.join(" → ")}
                    <span className="muted">（省约 {Math.round(suggestion.savedMinutes / 60)} 小时{suggestion.estimated ? "，估算" : ""}）</span>
                    <button className="btn btn-ghost ml-2"
                      onClick={() => { setCities(suggestion.suggestedOrder); setSuggestion(null); setQuote(null); }}>
                      采用
                    </button>
                  </>
                ) : (
                  <span className="muted">当前顺序已是较优顺序</span>
                )}
              </span>
            )}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label className="label">出行人数</label>
            <input className="field" type="number" min={1} max={20} value={count}
              onChange={(e) => setCount(Math.max(1, Number(e.target.value)))} />
          </div>
          <div>
            <label className="label">同行类型</label>
            <select className="field" value={groupType} onChange={(e) => setGroupType(e.target.value)}>
              {GROUP_TYPES.map((g) => <option key={g.v} value={g.v}>{g.l}</option>)}
            </select>
          </div>
          <div>
            <label className="label">全包总预算（元）</label>
            <input className="field" type="number" min={1} value={budgetYuan}
              onChange={(e) => setBudgetYuan(Math.max(1, Number(e.target.value)))} />
          </div>
        </div>

        <div>
          <label className="label">兴趣</label>
          <div className="flex flex-wrap gap-2">
            {INTERESTS.map((t) => (
              <button key={t}
                className={`btn ${interests.includes(t) ? "btn-primary" : "btn-ghost"}`}
                onClick={() => setInterests(interests.includes(t)
                  ? interests.filter((x) => x !== t) : [...interests, t])}>
                {t}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label">游玩节奏</label>
            <select className="field" value={pace} onChange={(e) => setPace(e.target.value)}>
              {PACES.map((p) => <option key={p.v} value={p.v}>{p.l}</option>)}
            </select>
          </div>
          <div>
            <label className="label">预算风格</label>
            <select className="field" value={budgetMode} onChange={(e) => setBudgetMode(e.target.value)}>
              {MODES.map((m) => <option key={m.v} value={m.v}>{m.l}</option>)}
            </select>
          </div>
        </div>

        <div>
          <label className="label">特殊要求（可选，≤200 字）</label>
          <textarea className="field" rows={2} maxLength={200} value={special}
            placeholder="例如：想避开人多的地方，晚上早点回酒店"
            onChange={(e) => setSpecial(e.target.value)} />
        </div>
      </section>

      <section className="panel space-y-4 p-5">
        <label className="label mb-0">生成档位</label>
        <div className="grid gap-3 sm:grid-cols-2">
          {plans.map((p) => (
            <button key={p.id}
              onClick={() => { setPlanId(p.id); setQuote(null); }}
              className="panel p-4 text-left"
              style={{ borderColor: planId === p.id ? "var(--accent)" : "var(--border)", borderWidth: 2 }}>
              <div className="flex items-baseline justify-between">
                <strong>{p.displayName}</strong>
                <span className="text-sm">{p.baseCredits} Credits 起</span>
              </div>
              <p className="muted mt-1 text-xs">
                {p.modelId}{p.thinking ? " · 思考模式" : ""}
              </p>
            </button>
          ))}
        </div>

        {quote && (
          <div className="panel p-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {quote.tripDays} 天行程，本次消耗 <strong>{quote.quotedCredits}</strong> Credits
                <span className="muted">（当前余额 {quote.available}）</span>
              </span>
              {!quote.sufficient && (
                <Link href="/redeem" className="btn btn-ghost">余额不足，去兑换</Link>
              )}
            </div>
            <p className="muted mt-2 text-xs">
              报价 10 分钟内有效。生成失败自动退回；切换预算风格不额外收费。
            </p>
          </div>
        )}

        {error && <p className="text-sm text-red-500">{error}</p>}

        <div className="flex gap-2">
          <button className="btn btn-ghost" disabled={busy || tooManyCities || !cleanCities.length}
            onClick={doQuote}>
            {busy && !quote ? "计算中…" : "查看价格"}
          </button>
          <button className="btn btn-primary" disabled={busy || !quote || !quote.sufficient}
            onClick={doGenerate}>
            确认并生成
          </button>
        </div>
      </section>
    </div>
  );
}
