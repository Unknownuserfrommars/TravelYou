import { get, nowIso, run, tx, uuid } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { releaseCredits, reserveCredits } from "@/lib/credits/ledger";
import { AppError, errorResponse } from "@/lib/errors";
import { consumeQuote } from "@/lib/quote";
import { runGeneration } from "@/lib/pipeline/run";
import { zTripRequest } from "@/lib/types/trip";

/**
 * 创建生成任务（规格书 §7.2）。
 *
 * 顺序严格如下，不可调换：
 *   1) 校验报价 / hash / 档位
 *   2) 同一事务内：冻结 Credits + 写 generation_jobs(queued)
 *   3) 启动管线；启动失败立即释放冻结
 */
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = (await req.json()) as {
      quoteId?: string;
      request?: unknown;
      idempotencyKey?: string;
    };
    if (!body.quoteId || !body.idempotencyKey) throw new AppError("E-INPUT-006");

    const parsed = zTripRequest.safeParse(body.request);
    if (!parsed.success) throw new AppError("E-INPUT-006", parsed.error.issues[0]?.message);
    const request = parsed.data;

    // 幂等：同一 key 直接返回已有任务
    const existing = get<{ id: string }>(
      "select id from generation_jobs where user_id = ? and idempotency_key = ?",
      user.id, body.idempotencyKey,
    );
    if (existing) return Response.json({ jobId: existing.id, deduplicated: true });

    const active = get<{ id: string }>(
      "select id from generation_jobs where user_id = ? and status in ('queued','running')",
      user.id,
    );
    if (active) throw new AppError("E-JOB-001");

    const quote = consumeQuote(user.id, body.quoteId, request);
    const modelPlan = get<{ model_id: string }>(
      "select model_id from model_plans where id = ? and enabled = 1",
      quote.model_plan_id,
    );
    if (!modelPlan) throw new AppError("E-QUOTE-003");

    const jobId = uuid();
    try {
      tx(() => {
        reserveCredits(user.id, jobId, quote.quoted_credits);
        run(
          `insert into generation_jobs
             (id, user_id, quote_id, idempotency_key, status, quoted_credits,
              model_plan_id, model_id, trip_request, created_at)
           values (?,?,?,?, 'queued', ?,?,?,?,?)`,
          jobId, user.id, quote.id, body.idempotencyKey, quote.quoted_credits,
          quote.model_plan_id, modelPlan.model_id, JSON.stringify(request), nowIso(),
        );
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("generation_jobs_one_active")) throw new AppError("E-JOB-001");
      if (msg.includes("generation_jobs_idem_uniq")) throw new AppError("E-JOB-002");
      throw err;
    }

    // fire-and-forget：本地版用进程内异步执行代替 Cloudflare Workflow
    void runGeneration(jobId).catch((err) => {
      console.error("[m48] runGeneration crashed:", err);
      try {
        releaseCredits(user.id, jobId, quote.quoted_credits);
        run(
          "update generation_jobs set status='failed', error_code='E-INTERNAL-001', finished_at=? where id=?",
          nowIso(), jobId,
        );
      } catch {
        /* 兜底扫描会处理 */
      }
    });

    return Response.json({ jobId, quotedCredits: quote.quoted_credits }, { status: 202 });
  } catch (err) {
    return errorResponse(err);
  }
}
