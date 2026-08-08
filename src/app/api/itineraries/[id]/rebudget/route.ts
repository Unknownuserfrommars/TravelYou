import { get, nowIso, run } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { AppError, errorResponse } from "@/lib/errors";
import { rebudget } from "@/lib/pipeline/rebudget";
import { zBudgetMode, type TripPlan } from "@/lib/types/trip";
import { activeMysteryTripId } from "@/lib/mystery/access";

/**
 * 免费切换预算档位（规格书 §8.3）。
 * ★ 纯服务端确定性计算：不调模型、不扣 Credits。
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const body = (await req.json()) as { budgetMode?: string };

    const parsed = zBudgetMode.safeParse(body.budgetMode);
    if (!parsed.success) throw new AppError("E-INPUT-006", "invalid budgetMode");

    const row = get<{ user_id: string; trip_plan: string }>(
      "select user_id, trip_plan from itineraries where id = ?",
      id,
    );
    if (!row || row.user_id !== user.id) throw new AppError("E-NOTFOUND");
    if (activeMysteryTripId(user.id, id)) {
      throw new AppError("E-INPUT-006", "盲盒进行中，不能从普通行程接口改预算");
    }

    const updated = rebudget(JSON.parse(row.trip_plan) as TripPlan, parsed.data);
    run(
      "update itineraries set trip_plan = ?, budget_mode = ?, updated_at = ? where id = ?",
      JSON.stringify(updated), parsed.data, nowIso(), id,
    );

    return Response.json({ plan: updated, budgetMode: parsed.data, charged: 0 });
  } catch (err) {
    return errorResponse(err);
  }
}
