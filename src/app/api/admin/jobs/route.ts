import { all } from "@/lib/db";
import { requireAdmin } from "@/lib/auth/session";
import { errorResponse } from "@/lib/errors";

export async function GET() {
  try {
    await requireAdmin();
    const jobs = all<{
      id: string; email: string; status: string; stage: string | null; error_code: string | null;
      error_detail: string | null;
      quoted_credits: number; model_plan_id: string; input_tokens: number | null;
      output_tokens: number | null; provider_cost_usd: number | null; created_at: string;
    }>(
      // ★ error_detail 只给管理员。它是「E-PROVIDER-001 到底是缺 Key 还是被限流」
      //   的唯一答案；写入时已过 redactDetail，不含密钥。
      `select j.id, u.email, j.status, j.stage, j.error_code, j.error_detail,
              j.quoted_credits, j.model_plan_id,
              j.input_tokens, j.output_tokens, j.provider_cost_usd, j.created_at
         from generation_jobs j join users u on u.id = j.user_id
        order by j.created_at desc limit 100`,
    );

    const totals = jobs.reduce(
      (acc, j) => {
        if (j.status === "succeeded") {
          acc.succeeded++;
          acc.creditsEarned += j.quoted_credits;
          acc.costUsd += j.provider_cost_usd ?? 0;
        }
        if (j.status === "failed") acc.failed++;
        return acc;
      },
      { succeeded: 0, failed: 0, creditsEarned: 0, costUsd: 0 },
    );

    return Response.json({ jobs, totals });
  } catch (err) {
    return errorResponse(err);
  }
}
