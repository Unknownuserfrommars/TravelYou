import { get, run } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { AppError, errorResponse } from "@/lib/errors";
import { activeMysteryTripId } from "@/lib/mystery/access";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const row = get<{ user_id: string; trip_plan: string; budget_mode: string; created_at: string }>(
      "select user_id, trip_plan, budget_mode, created_at from itineraries where id = ?",
      id,
    );
    if (!row || row.user_id !== user.id) throw new AppError("E-NOTFOUND");

    const mysteryTripId = activeMysteryTripId(user.id, id);
    if (mysteryTripId) {
      return Response.json({
        id,
        mysteryMode: true,
        mysteryTripId,
        createdAt: row.created_at,
      });
    }

    return Response.json({
      id,
      plan: JSON.parse(row.trip_plan),
      budgetMode: row.budget_mode,
      createdAt: row.created_at,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/** 删除行程正文；账本与任务记录保留（规格书 §15.8）。 */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const row = get<{ user_id: string }>("select user_id from itineraries where id = ?", id);
    if (!row || row.user_id !== user.id) throw new AppError("E-NOTFOUND");

    run("delete from itineraries where id = ?", id);
    return Response.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
