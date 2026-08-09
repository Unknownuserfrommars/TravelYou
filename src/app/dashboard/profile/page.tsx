"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { InfoHint } from "@/components/InfoHint";

/**
 * 旅行访谈：聊几句，攒出一份「旅行基因」。
 *
 * 界面上刻意做了两件事：
 * 1. **把采纳/丢弃摊开给用户看。** 每轮都显示这次记住了什么、
 *    哪些因为找不到原话被丢掉了——画像不能是个黑盒。
 * 2. **随时可以清空重来。** 画像会影响后续所有行程，
 *    用户必须有个明确的撤销出口。
 */

interface ChatMessage { role: "user" | "assistant"; content: string }

interface DNA {
  interests: Record<string, number>;
  domains: Record<string, number>;
  behavior: Record<string, number | undefined>;
  obsession: { rarityPreference?: number; intensity?: number; maxDetourMeters?: number };
  experienced: { ref: string; at: string }[];
  constraints: { avoidModes: string[]; mustVisit: string[]; avoidCities: string[] };
  defaults: { pace?: string; budgetMode?: string; groupType?: string };
  tripDraft: {
    originCity?: string; returnCity?: string; destinations?: string[];
    startDate?: string; endDate?: string; budgetYuan?: number;
    travelers?: { count?: number; adults?: number; children?: number; elderly?: number };
    specialRequirements?: string;
  };
  summary: string;
  evidence: { field: string; quote: string; at: string }[];
  updatedAt: string;
}

const MODE_LABEL: Record<string, string> = {
  flight: "飞机", highspeed_rail: "高铁", train: "普通火车", bus: "长途汽车", car: "自驾",
};
const PACE_LABEL: Record<string, string> = { relaxed: "轻松", balanced: "适中", intensive: "紧凑" };
const BUDGET_LABEL: Record<string, string> = { budget: "穷游", balanced: "均衡", comfortable: "舒适" };
const GROUP_LABEL: Record<string, string> = {
  solo: "独自", couple: "情侣", friends: "朋友", family: "亲子", with_elderly: "带老人",
};

const DOMAIN_LABEL: Record<string, string> = {
  rail: "铁道", food: "吃的", anime: "二次元", photo: "摄影",
  festival: "节庆", show: "演出", outdoor: "户外", local_life: "在地生活",
};

const FIELD_LABEL: Record<string, string> = {
  "obsession.rarityPreference": "偏好冷门",
  "obsession.intensity": "执念强度",
  "obsession.maxDetourMeters": "愿意绕路",
  experienced: "已体验过",
  "constraints.avoidModes": "不坐的交通方式",
  "constraints.mustVisit": "必去",
  "constraints.avoidCities": "不去的城市",
  "defaults.pace": "节奏",
  "defaults.budgetMode": "预算档",
  "defaults.groupType": "同行类型",
  "tripDraft.originCity": "出发地",
  "tripDraft.returnCity": "返程地",
  "tripDraft.destinations": "目的地",
  "tripDraft.startDate": "出发日期",
  "tripDraft.endDate": "结束日期",
  "tripDraft.budgetYuan": "预算",
  "tripDraft.travelers": "同行人数",
  "tripDraft.specialRequirements": "特殊要求",
  "behavior.crowdAvoidance": "避开人多",
  "behavior.transferTolerance": "换乘容忍度",
  "behavior.comfortNeed": "舒适需求",
  "behavior.detourTolerance": "绕路容忍度",
};

function fieldLabel(field: string): string {
  if (FIELD_LABEL[field]) return FIELD_LABEL[field];
  if (field.startsWith("interests.")) return `兴趣・${field.slice("interests.".length)}`;
  if (field.startsWith("domains.")) {
    const key = field.slice("domains.".length);
    return `领域・${DOMAIN_LABEL[key] ?? key}`;
  }
  return field;
}

const OPENING = "你好，我是路由你的旅行顾问。告诉我这次大概从哪里出发、想去哪、什么时候、几个人，"
  + "以及你最在意什么。已经确定多少就说多少，我会自动填进规划表。";

export default function ProfilePage() {
  const [messages, setMessages] = useState<ChatMessage[]>([
    { role: "assistant", content: OPENING },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dna, setDna] = useState<DNA | null>(null);
  const [lastApplied, setLastApplied] = useState<string[]>([]);
  const [lastRejected, setLastRejected] = useState<{ field: string; quote: string }[]>([]);
  const [done, setDone] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch("/api/profile")
      .then((r) => r.json())
      .then((d) => setDna(d.dna ?? null))
      .catch(() => { /* 画像加载失败不该挡住对话 */ });
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, busy]);

  async function send() {
    const text = input.trim();
    if (!text || busy) return;

    const next = [...messages, { role: "user" as const, content: text }];
    setMessages(next);
    setInput("");
    setBusy(true);
    setError(null);

    try {
      const res = await fetch("/api/profile/interview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: next }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error?.message ?? "访谈服务暂时不可用");

      setMessages([...next, { role: "assistant", content: d.reply }]);
      setDna(d.dna);
      setLastApplied(d.applied ?? []);
      setLastRejected(d.rejected ?? []);
      setDone(Boolean(d.done));
    } catch (err) {
      setError(err instanceof Error ? err.message : "访谈服务暂时不可用");
      // 把刚发出去的那句还给用户，方便直接重试
      setMessages(messages);
      setInput(text);
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    if (!confirm("确定清空旅行基因？之后生成的行程不会再参考这些偏好。")) return;
    await fetch("/api/profile", { method: "DELETE" });
    setDna(null);
    setMessages([{ role: "assistant", content: OPENING }]);
    setLastApplied([]);
    setLastRejected([]);
    setDone(false);
  }

  const hasProfile = dna && (
    Object.keys(dna.interests).length > 0
    || Object.keys(dna.domains ?? {}).length > 0
    || Object.keys(dna.obsession ?? {}).length > 0
    || (dna.experienced ?? []).length > 0
    || dna.constraints.avoidModes.length > 0
    || dna.constraints.mustVisit.length > 0
    || dna.defaults.pace || dna.defaults.budgetMode || dna.defaults.groupType
    || Object.keys(dna.tripDraft ?? {}).length > 0
  );

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-8">
      <div className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight">
          旅行访谈
          <InfoHint text={
            "聊几句，AI 会记住你的旅行偏好并预填到规划表单里。"
            + "只有你真的说过的内容才会被记下来——每条偏好都能查到出处原话。"
          } />
        </h1>
        <p className="muted mt-1 text-sm">
          说过的目的地、日期、人数、预算和偏好会自动填入规划表，之后仍可修改。访谈不消耗 Credits。
        </p>
      </div>

      <div className="grid gap-6 md:grid-cols-[1fr_18rem]">
        {/* ── 对话 ── */}
        <section className="flex flex-col">
          <div
            className="flex-1 space-y-3 overflow-y-auto rounded border p-4"
            style={{ borderColor: "var(--border)", minHeight: "22rem", maxHeight: "60vh" }}
          >
            {messages.map((m, i) => (
              <div key={i} className={m.role === "user" ? "text-right" : "text-left"}>
                <div
                  className="inline-block max-w-[85%] whitespace-pre-wrap rounded px-3 py-2 text-left text-sm"
                  style={m.role === "user"
                    ? { background: "var(--accent, #2563eb)", color: "#fff" }
                    : { background: "var(--surface-2, rgba(127,127,127,.12))" }}
                >
                  {m.content}
                </div>
              </div>
            ))}
            {busy && <p className="muted text-sm">正在理解你说的话…</p>}
            <div ref={bottomRef} />
          </div>

          {error && (
            <p className="mt-2 text-sm" style={{ color: "var(--danger, #dc2626)" }}>{error}</p>
          )}

          {/* 这一轮记住/丢弃了什么，明确摊给用户看 */}
          {(lastApplied.length > 0 || lastRejected.length > 0) && (
            <div className="mt-2 text-xs">
              {lastApplied.length > 0 && (
                <p className="muted">
                  已记住：{lastApplied.map(fieldLabel).join("、")}
                </p>
              )}
              {lastRejected.length > 0 && (
                <p className="muted">
                  未采纳 {lastRejected.length} 项（在你的原话里找不到依据，已丢弃）
                </p>
              )}
            </div>
          )}

          <div className="mt-3 flex gap-2">
            <textarea
              className="input flex-1"
              rows={2}
              maxLength={1000}
              placeholder="说说你的旅行习惯…（Enter 发送，Shift+Enter 换行）"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); }
              }}
              disabled={busy}
            />
            <button className="btn btn-primary self-end" onClick={() => void send()} disabled={busy || !input.trim()}>
              发送
            </button>
          </div>

          {done && (
            <p className="mt-3 text-sm">
              画像已经够用了。<Link href="/dashboard" className="underline">去规划行程 →</Link>
            </p>
          )}
        </section>

        {/* ── 画像 ── */}
        <aside className="space-y-4 text-sm">
          <div className="rounded border p-4" style={{ borderColor: "var(--border)" }}>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="font-medium">我的旅行基因</h2>
              {hasProfile && (
                <button className="btn btn-ghost text-xs" onClick={() => void reset()}>清空</button>
              )}
            </div>

            {!hasProfile ? (
              <p className="muted">还没有内容。聊几句就会出现在这里。</p>
            ) : (
              <div className="space-y-3">
                {dna!.summary && <p>{dna!.summary}</p>}

                {Object.keys(dna!.interests).length > 0 && (
                  <div>
                    <p className="muted text-xs">兴趣</p>
                    <ul className="mt-1 space-y-1">
                      {Object.entries(dna!.interests)
                        .sort((a, b) => b[1] - a[1])
                        .map(([k, w]) => (
                          <li key={k} className="flex items-center gap-2">
                            <span className="w-12 shrink-0">{k}</span>
                            {/* 权重是连续的：「有点喜欢」和「非看不可」不该长得一样 */}
                            <span
                              className="h-1.5 flex-1 rounded"
                              style={{ background: "var(--surface-2, rgba(127,127,127,.2))" }}
                            >
                              <span
                                className="block h-full rounded"
                                style={{ width: `${Math.round(w * 100)}%`, background: "var(--accent, #2563eb)" }}
                              />
                            </span>
                          </li>
                        ))}
                    </ul>
                  </div>
                )}

                {/* 体验领域 —— 驱动「发现体验」的排序，比兴趣标签更要紧 */}
                {Object.keys(dna!.domains ?? {}).length > 0 && (
                  <div>
                    <p className="muted text-xs">体验领域</p>
                    <ul className="mt-1 space-y-1">
                      {Object.entries(dna!.domains)
                        .sort((a, b) => b[1] - a[1])
                        .map(([k, w]) => (
                          <li key={k} className="flex items-center gap-2">
                            <span className="w-14 shrink-0">{DOMAIN_LABEL[k] ?? k}</span>
                            <span className="h-1.5 flex-1 rounded"
                              style={{ background: "var(--surface-2, rgba(127,127,127,.2))" }}>
                              <span className="block h-full rounded"
                                style={{ width: `${Math.round(w * 100)}%`, background: "var(--accent, #2563eb)" }} />
                            </span>
                          </li>
                        ))}
                    </ul>
                  </div>
                )}

                {/* 执念 —— 决定他愿不愿意为一个体验改路线 */}
                {Object.keys(dna!.obsession ?? {}).length > 0 && (
                  <div>
                    <p className="muted text-xs">执念</p>
                    <p>
                      {[
                        dna!.obsession.rarityPreference != null
                          && `越冷门越来劲 ${Math.round(dna!.obsession.rarityPreference * 100)}%`,
                        dna!.obsession.intensity != null
                          && `强度 ${Math.round(dna!.obsession.intensity * 100)}%`,
                        dna!.obsession.maxDetourMeters != null
                          && `愿绕 ${Math.round(dna!.obsession.maxDetourMeters / 1000)} 公里`,
                      ].filter(Boolean).join("・")}
                    </p>
                  </div>
                )}

                {/* 已体验清单是负面清单：有它才说得出「你从未体验过」 */}
                {(dna!.experienced ?? []).length > 0 && (
                  <div>
                    <p className="muted text-xs">已体验过（不会再推荐）</p>
                    <p>{dna!.experienced.map((e) => e.ref).join("、")}</p>
                  </div>
                )}

                {dna!.constraints.avoidModes.length > 0 && (
                  <div>
                    <p className="muted text-xs">硬性要求</p>
                    <p>不坐：{dna!.constraints.avoidModes.map((m) => MODE_LABEL[m] ?? m).join("、")}</p>
                  </div>
                )}
                {dna!.constraints.mustVisit.length > 0 && (
                  <p><span className="muted text-xs">必去：</span>{dna!.constraints.mustVisit.join("、")}</p>
                )}
                {dna!.constraints.avoidCities.length > 0 && (
                  <p><span className="muted text-xs">不去：</span>{dna!.constraints.avoidCities.join("、")}</p>
                )}

                {(dna!.defaults.pace || dna!.defaults.budgetMode || dna!.defaults.groupType) && (
                  <div>
                    <p className="muted text-xs">表单预填</p>
                    <p>
                      {[
                        dna!.defaults.pace && `节奏 ${PACE_LABEL[dna!.defaults.pace] ?? dna!.defaults.pace}`,
                        dna!.defaults.budgetMode && `预算 ${BUDGET_LABEL[dna!.defaults.budgetMode] ?? dna!.defaults.budgetMode}`,
                        dna!.defaults.groupType && `同行 ${GROUP_LABEL[dna!.defaults.groupType] ?? dna!.defaults.groupType}`,
                      ].filter(Boolean).join("・")}
                    </p>
                  </div>
                )}

                {Object.keys(dna!.tripDraft ?? {}).length > 0 && (
                  <div>
                    <p className="muted text-xs">本次行程预填</p>
                    <ul className="mt-1 space-y-1">
                      {dna!.tripDraft.originCity && <li>出发：{dna!.tripDraft.originCity}</li>}
                      {dna!.tripDraft.returnCity && <li>返程：{dna!.tripDraft.returnCity}</li>}
                      {dna!.tripDraft.destinations?.length
                        ? <li>目的地：{dna!.tripDraft.destinations.join("、")}</li> : null}
                      {(dna!.tripDraft.startDate || dna!.tripDraft.endDate) && (
                        <li>日期：{dna!.tripDraft.startDate ?? "待定"} 至 {dna!.tripDraft.endDate ?? "待定"}</li>
                      )}
                      {dna!.tripDraft.travelers?.count != null
                        && <li>人数：{dna!.tripDraft.travelers.count} 人</li>}
                      {dna!.tripDraft.budgetYuan != null
                        && <li>预算：¥{dna!.tripDraft.budgetYuan}</li>}
                      {dna!.tripDraft.specialRequirements
                        && <li>特殊要求：{dna!.tripDraft.specialRequirements}</li>}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 出处：画像不是黑盒，每条都能翻回原话 */}
          {hasProfile && dna!.evidence.length > 0 && (
            <details className="rounded border p-4" style={{ borderColor: "var(--border)" }}>
              <summary className="cursor-pointer font-medium">
                依据（{dna!.evidence.length}）
              </summary>
              <ul className="mt-2 space-y-2 text-xs">
                {[...dna!.evidence].reverse().map((e, i) => (
                  <li key={i}>
                    <span className="muted">{fieldLabel(e.field)}：</span>
                    <span>「{e.quote}」</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </aside>
      </div>
    </main>
  );
}
