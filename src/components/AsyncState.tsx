"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * 统一的「加载 / 出错 / 空」状态。
 *
 * ★ 页面卡在「加载中…」是最难排查的失败形态：既没有报错也没有内容。
 *   所以这里做三件事：
 *   1) 超时兜底 —— 不让 promise 永远悬着；
 *   2) 响应不是 JSON 也当作错误（服务端 500 会返回 HTML 错误页，
 *      直接 r.json() 会抛 SyntaxError，那个消息对用户毫无意义）；
 *   3) 出错时给「重试」，而不是让用户手动刷新。
 */
const DEFAULT_TIMEOUT_MS = 15_000;

export interface AsyncResult<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

export function useJson<T>(url: string, timeoutMs = DEFAULT_TIMEOUT_MS): AsyncResult<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);

  const reload = useCallback(() => {
    setError(null);
    setLoading(true);
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    (async () => {
      try {
        const res = await fetch(url, { signal: controller.signal });
        const text = await res.text();
        let parsed: unknown = null;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          // 500 时 Next 返回 HTML 错误页，把它当成服务端错误而不是解析错误
          throw new Error(`服务端返回异常（HTTP ${res.status}）`);
        }
        const body = parsed as { error?: { message?: string } } | null;
        if (!res.ok) throw new Error(body?.error?.message ?? `请求失败（HTTP ${res.status}）`);
        if (!cancelled) { setData(parsed as T); setLoading(false); }
      } catch (err) {
        if (cancelled) return;
        const aborted = err instanceof Error && err.name === "AbortError";
        setError(aborted ? "请求超时，请检查服务是否正常运行" : (err as Error).message);
        setLoading(false);
      }
    })();

    return () => { cancelled = true; clearTimeout(timer); controller.abort(); };
  }, [url, timeoutMs, nonce]);

  return { data, error, loading, reload };
}

export function LoadingBlock({ label = "加载中…" }: { label?: string }) {
  return (
    <div className="panel p-6 text-center">
      <p className="muted text-sm">{label}</p>
    </div>
  );
}

export function ErrorBlock({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="panel p-6 text-center">
      <p className="mb-3 text-sm text-red-500">{message}</p>
      {onRetry && <button className="btn btn-ghost" onClick={onRetry}>重试</button>}
    </div>
  );
}

export function EmptyBlock({
  title, hint, action,
}: { title: string; hint?: string; action?: React.ReactNode }) {
  return (
    <div className="panel p-8 text-center">
      <p className="text-sm font-medium">{title}</p>
      {hint && <p className="muted mt-2 text-sm">{hint}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
