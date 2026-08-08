import { requireUser } from "@/lib/auth/session";
import { AppError, errorResponse } from "@/lib/errors";
import { confirmMysteryTransport, refreshMysteryTransport } from "@/lib/mystery/store";
import {
  confirmMysteryTrial,
  isMysteryTrial,
  refreshMysteryTrial,
} from "@/lib/mystery/trial-store";

/** 刷新随机交通或确认并锁定当前抽取。 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const body = (await req.json()) as { action?: "refresh" | "confirm" };
    const trial = isMysteryTrial(user.id, id);
    if (body.action === "refresh") {
      return Response.json(trial
        ? refreshMysteryTrial(user.id, id)
        : await refreshMysteryTransport(user.id, id));
    }
    if (body.action === "confirm") {
      return Response.json(trial
        ? confirmMysteryTrial(user.id, id)
        : confirmMysteryTransport(user.id, id));
    }
    throw new AppError("E-INPUT-006", "action 只能是 refresh 或 confirm");
  } catch (error) {
    return errorResponse(error);
  }
}
