import OpenAI from "openai";
import { AppError } from "@/lib/errors";

/**
 * DeepSeek Provider（规格书 §3）。
 *
 * 三条必须记住的行为：
 *  1. 思考模式是【请求参数】不是模型名：thinking: { type: "enabled" | "disabled" }
 *  2. ★ 省略 thinking 不等于关闭——默认是【开启】的。实测 deepseek-v4-flash
 *     省略该参数时仍产生 reasoning tokens；长 prompt 下推理会吃光整个 max_tokens，
 *     返回 finish_reason="length" 且 content 为空。必须显式传 "disabled"。
 *  3. 思考模式下思维链走 reasoning_content，与 content 同级；我们不展示，只记 token 数
 *  4. 思考模式下 temperature / top_p / presence_penalty / frequency_penalty
 *     不报错但完全无效——不要设了以为生效
 *
 * deepseek-chat / deepseek-reasoner 旧别名已于 2026-07-24 退役，不得使用。
 */

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number | null;
  cachedInputTokens: number | null;
}

export interface ModelResult<T> {
  data: T;
  usage: ModelUsage;
  providerRequestId: string | null;
  modelId: string;
}

export interface ModelPlanConfig {
  modelId: string;
  thinking: boolean;
  timeoutMs: number;
  maxTokens: number;
}

// 供应商价格（美元/百万 token），核实于 2026-08-07。用于毛利估算，会变，需定期复核。
const PRICING: Record<string, { in: number; out: number }> = {
  "deepseek-v4-flash": { in: 0.14, out: 0.28 },
  "deepseek-v4-pro": { in: 0.435, out: 0.87 },
};

export function estimateCostUsd(modelId: string, usage: ModelUsage): number {
  const price = PRICING[modelId];
  if (!price) return 0;
  return (
    (usage.inputTokens / 1_000_000) * price.in +
    ((usage.outputTokens + (usage.reasoningTokens ?? 0)) / 1_000_000) * price.out
  );
}

let client: OpenAI | null = null;
function getClient(): OpenAI {
  if (!client) {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    // ★ 缺 Key 是永久性故障，不是「暂时不可用」——用 002，别让用户白重试。
    if (!apiKey) throw new AppError("E-PROVIDER-002", "DEEPSEEK_API_KEY missing");
    client = new OpenAI({
      apiKey,
      baseURL: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com",
      // ★ 关闭 SDK 自带重试：callJson 自己管重试次数。
      //   两层重试会相乘（SDK 3 次 × 本地 3 次 = 9 次调用），
      //   既让超时预算失控，也会重复付费。
      maxRetries: 0,
    });
  }
  return client;
}

/** 结构化日志（规格书 §15.1 白名单：不记 prompt、不记响应正文、不记 key）。 */
function logCall(fields: Record<string, string | number | boolean | null>) {
  console.log(`[m48] ${JSON.stringify({ event: "model.call", ...fields })}`);
}

function stripFences(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return (fenced ? fenced[1] : trimmed).trim();
}

/**
 * 调用模型并解析 JSON。空响应最多重试 2 次（§9.4）。
 * 返回的是未经 Zod 校验的原始对象，校验由调用方按各自 schema 完成。
 */
export async function callJson(
  plan: ModelPlanConfig,
  system: string,
  user: string,
): Promise<ModelResult<unknown>> {
  const openai = getClient();
  let lastErr: AppError | null = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), plan.timeoutMs);
    const startedAt = Date.now();
    try {
      const res = await openai.chat.completions.create(
        {
          model: plan.modelId,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          response_format: { type: "json_object" },
          max_tokens: plan.maxTokens,
          // ★ 必须显式给出，省略等于开启（见文件头注释）
          thinking: { type: plan.thinking ? "enabled" : "disabled" },
        } as never,
        { signal: ctrl.signal },
      );

      const choice = res.choices?.[0];
      const content = choice?.message?.content ?? "";
      const usageRaw = res.usage as
        | { prompt_tokens?: number; completion_tokens?: number;
            completion_tokens_details?: { reasoning_tokens?: number };
            prompt_cache_hit_tokens?: number }
        | undefined;

      const usage: ModelUsage = {
        inputTokens: usageRaw?.prompt_tokens ?? 0,
        outputTokens: usageRaw?.completion_tokens ?? 0,
        reasoningTokens: usageRaw?.completion_tokens_details?.reasoning_tokens ?? null,
        cachedInputTokens: usageRaw?.prompt_cache_hit_tokens ?? null,
      };

      const durationMs = Date.now() - startedAt;
      const finishReason = choice?.finish_reason ?? null;

      // 输出被 max_tokens 截断：同样的参数重试必然得到同样的结果，直接失败。
      if (finishReason === "length") {
        logCall({ modelId: plan.modelId, attempt, durationMs, outcome: "truncated", finishReason });
        throw new AppError(
          "E-MODEL-003",
          `output truncated at max_tokens=${plan.maxTokens}`,
        );
      }

      if (!content.trim()) {
        // DeepSeek JSON 输出偶发空内容，退避后重试
        logCall({ modelId: plan.modelId, attempt, durationMs, outcome: "empty", finishReason });
        lastErr = new AppError("E-MODEL-002");
        await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
        continue;
      }

      try {
        const data = JSON.parse(stripFences(content));
        logCall({
          modelId: plan.modelId, attempt, durationMs, outcome: "ok", finishReason,
          tokensIn: usage.inputTokens, tokensOut: usage.outputTokens,
          reasoningTokens: usage.reasoningTokens, cached: usage.cachedInputTokens,
        });
        return { data, usage, providerRequestId: res.id ?? null, modelId: plan.modelId };
      } catch {
        logCall({ modelId: plan.modelId, attempt, durationMs, outcome: "bad_json", finishReason });
        lastErr = new AppError("E-MODEL-003", "invalid json");
        await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
        continue;
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      const durationMs = Date.now() - startedAt;
      // ★ SDK 把中止包成 APIUserAbortError，其 name 不是 "AbortError"。
      //   只匹配 "AbortError" 会让超时落进通用分支继续重试，
      //   实际耗时变成 timeoutMs × 3，且用户侧看到的错误码是错的。
      const name = err instanceof Error ? err.name : "";
      const aborted = ctrl.signal.aborted || name === "AbortError" || name === "APIUserAbortError";
      if (aborted) {
        logCall({ modelId: plan.modelId, attempt, durationMs, outcome: "timeout" });
        throw new AppError("E-MODEL-001");
      }
      logCall({
        modelId: plan.modelId, attempt, durationMs, outcome: "error",
        errorName: name || "unknown",
      });
      lastErr = new AppError("E-PROVIDER-001", err instanceof Error ? err.message.slice(0, 80) : "call failed");
      await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr ?? new AppError("E-MODEL-002");
}
