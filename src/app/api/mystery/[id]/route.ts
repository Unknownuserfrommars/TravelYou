import { requireUser } from "@/lib/auth/session";
import { errorResponse } from "@/lib/errors";
import { getTripView } from "@/lib/mystery/store";
import { getMysteryTrialView, isMysteryTrial } from "@/lib/mystery/trial-store";

/**
 * 取盲盒行程当前状态。
 *
 * ★★ 遮蔽由 `getTripView` 保证：未到点或未开的盒，返回对象里**没有 content 键**。
 *   这个路由绝不能改成「返回完整行程让前端自己藏」—— 那样 F12 一按就穿帮。
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    if (isMysteryTrial(user.id, id)) {
      return Response.json(getMysteryTrialView(user.id, id));
    }
    return Response.json(getTripView(user.id, id));
  } catch (err) {
    return errorResponse(err);
  }
}
