"use client";

import { useState } from "react";

export default function RedeemPage() {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true); setError(null); setResult(null);
    const res = await fetch("/api/redeem", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    const json = await res.json();
    setBusy(false);
    if (!res.ok) return setError(json.error?.message ?? "兑换失败");
    setResult(`成功兑换 ${json.credits} Credits，当前余额 ${json.available}`);
    setCode("");
  }

  return (
    <div className="mx-auto max-w-sm">
      <h1 className="mb-1 text-xl font-semibold">兑换 Credits</h1>
      <p className="muted mb-6 text-sm">
        首轮不开放在线支付。管理员可在管理页批量生成兑换码。
      </p>

      <div className="panel space-y-4 p-5">
        <div>
          <label className="label">兑换码</label>
          <input className="field font-mono" value={code} placeholder="LYN-XXXX-XXXX-XXXX"
            onChange={(e) => setCode(e.target.value.toUpperCase())} />
        </div>
        {error && <p className="text-sm text-red-500">{error}</p>}
        {result && <p className="text-sm text-emerald-500">{result}</p>}
        <button className="btn btn-primary w-full" disabled={busy || !code.trim()} onClick={submit}>
          {busy ? "兑换中…" : "兑换"}
        </button>
      </div>
    </div>
  );
}
