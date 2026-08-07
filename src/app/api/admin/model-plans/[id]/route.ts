import { get, nowIso, run } from "@/lib/db";
import { requireAdmin } from "@/lib/auth/session";
import { AppError, errorResponse } from "@/lib/errors";

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await ctx.params;
    const { baseCredits, enabled } = (await req.json()) as {
      baseCredits?: number; enabled?: boolean;
    };

    const plan = get<{ id: string }>("select id from model_plans where id = ?", id);
    if (!plan) throw new AppError("E-NOTFOUND");

    if (typeof baseCredits === "number") {
      if (baseCredits <= 0) throw new AppError("E-INPUT-006", "baseCredits must be positive");
      run("update model_plans set base_credits = ?, updated_at = ? where id = ?",
        Math.floor(baseCredits), nowIso(), id);
    }
    if (typeof enabled === "boolean") {
      run("update model_plans set enabled = ?, updated_at = ? where id = ?",
        enabled ? 1 : 0, nowIso(), id);
    }

    return Response.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
