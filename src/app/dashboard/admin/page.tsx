"use client";

import { useEffect, useState } from "react";

interface Job {
  id: string; email: string; status: string; stage: string | null; error_code: string | null;
  quoted_credits: number; model_plan_id: string; input_tokens: number | null;
  output_tokens: number | null; provider_cost_usd: number | null; created_at: string;
}
interface Totals { succeeded: number; failed: number; creditsEarned: number; costUsd: number }

export default function AdminPage() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [email, setEmail] = useState("");
  const [amount, setAmount] = useState(500);
  const [codeCredits, setCodeCredits] = useState(1000);
  const [codeCount, setCodeCount] = useState(5);
  const [newCodes, setNewCodes] = useState<string[]>([]);

  async function load() {
    const res = await fetch("/api/admin/jobs");
    const d = await res.json();
    if (!res.ok) return setError(d.error?.message ?? "加载失败");
    setJobs(d.jobs);
    setTotals(d.totals);
  }
  useEffect(() => { void load(); }, []);

  async function grant() {
    setMsg(null); setError(null);
    const res = await fetch("/api/admin/grants", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, amount, reason: "管理员发放" }),
    });
    const d = await res.json();
    if (!res.ok) return setError(d.error?.message ?? "发放失败");
    setMsg(`已发放，${email} 当前余额 ${d.available}`);
  }

  async function makeCodes() {
    setMsg(null); setError(null); setNewCodes([]);
    const res = await fetch("/api/admin/redeem-codes", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ credits: codeCredits, count: codeCount, batch: "manual" }),
    });
    const d = await res.json();
    if (!res.ok) return setError(d.error?.message ?? "生成失败");
    setNewCodes(d.codes);
  }

  return (
    <div className="space-y-5">
      <h1 className="text-xl font-semibold">管理</h1>
      {error && <p className="text-sm text-red-500">{error}</p>}
      {msg && <p className="text-sm text-emerald-500">{msg}</p>}

      {totals && (
        <div className="grid gap-3 sm:grid-cols-4">
          {[
            { l: "成功", v: totals.succeeded },
            { l: "失败", v: totals.failed },
            { l: "Credits 收入", v: totals.creditsEarned },
            { l: "供应商成本", v: `$${totals.costUsd.toFixed(4)}` },
          ].map((x) => (
            <div key={x.l} className="panel p-4">
              <p className="muted text-xs">{x.l}</p>
              <p className="text-xl font-semibold">{x.v}</p>
            </div>
          ))}
        </div>
      )}

      <section className="panel space-y-3 p-5">
        <h2 className="text-base font-semibold">发放 Credits</h2>
        <div className="flex flex-wrap gap-2">
          <input className="field flex-1" placeholder="用户邮箱" value={email}
            onChange={(e) => setEmail(e.target.value)} />
          <input className="field w-32" type="number" value={amount}
            onChange={(e) => setAmount(Number(e.target.value))} />
          <button className="btn btn-primary" disabled={!email} onClick={grant}>发放</button>
        </div>
      </section>

      <section className="panel space-y-3 p-5">
        <h2 className="text-base font-semibold">生成兑换码</h2>
        <div className="flex flex-wrap gap-2">
          <label className="label mb-0 self-center">面额</label>
          <input className="field w-28" type="number" value={codeCredits}
            onChange={(e) => setCodeCredits(Number(e.target.value))} />
          <label className="label mb-0 self-center">数量</label>
          <input className="field w-24" type="number" value={codeCount}
            onChange={(e) => setCodeCount(Number(e.target.value))} />
          <button className="btn btn-primary" onClick={makeCodes}>生成</button>
        </div>
        {!!newCodes.length && (
          <pre className="panel overflow-x-auto p-3 font-mono text-xs">{newCodes.join("\n")}</pre>
        )}
      </section>

      <section className="panel p-5">
        <h2 className="mb-3 text-base font-semibold">最近任务</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="muted">
              <tr>
                {["用户", "档位", "状态", "阶段/错误", "Credits", "tokens", "成本", "时间"].map((h) => (
                  <th key={h} className="py-2 pr-3 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id} className="border-t" style={{ borderColor: "var(--border)" }}>
                  <td className="py-2 pr-3">{j.email}</td>
                  <td className="py-2 pr-3">{j.model_plan_id}</td>
                  <td className="py-2 pr-3">
                    <span className={j.status === "succeeded" ? "text-emerald-500"
                      : j.status === "failed" ? "text-red-500" : ""}>{j.status}</span>
                  </td>
                  <td className="py-2 pr-3">{j.error_code ?? j.stage ?? "—"}</td>
                  <td className="py-2 pr-3">{j.quoted_credits}</td>
                  <td className="py-2 pr-3">{(j.input_tokens ?? 0) + (j.output_tokens ?? 0)}</td>
                  <td className="py-2 pr-3">${(j.provider_cost_usd ?? 0).toFixed(4)}</td>
                  <td className="py-2 pr-3">{new Date(j.created_at).toLocaleString("zh-CN")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!jobs.length && <p className="muted py-3 text-sm">暂无任务</p>}
        </div>
      </section>
    </div>
  );
}
