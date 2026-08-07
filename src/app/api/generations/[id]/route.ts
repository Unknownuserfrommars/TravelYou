import { get } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { AppError, ERRORS, errorResponse, type ErrorCode } from "@/lib/errors";

const STAGE_LABEL: Record<string, string> = {
  resolve_cities: "解析城市", order_cities: "计算城际路线", allocate_days: "分配每城天数",
  fetch_pois: "检索景点候选", gen_skeleton: "生成行程骨架", gen_days: "生成每日安排",
  enrich: "回填地点信息", fetch_transits: "计算日内通勤", validate: "质量校验",
  repair: "自动修复", compute_budget: "核算预算", persist: "保存行程",
};

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const job = get<{
      id: string; user_id: string; status: string; stage: string | null; progress: number;
      error_code: string | null; itinerary_id: string | null; quoted_credits: number;
      model_plan_id: string;
    }>("select * from generation_jobs where id = ?", id);

    if (!job || job.user_id !== user.id) throw new AppError("E-JOB-404");

    return Response.json({
      jobId: job.id,
      status: job.status,
      stage: job.stage,
      stageLabel: job.stage ? (STAGE_LABEL[job.stage] ?? job.stage) : null,
      progress: job.progress,
      quotedCredits: job.quoted_credits,
      modelPlanId: job.model_plan_id,
      itineraryId: job.itinerary_id,
      error: job.error_code
        ? {
            code: job.error_code,
            message: ERRORS[job.error_code as ErrorCode]?.message ?? "生成失败",
            refunded: ERRORS[job.error_code as ErrorCode]?.refund ?? true,
          }
        : null,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
