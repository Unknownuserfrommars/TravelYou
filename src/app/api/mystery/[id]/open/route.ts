import { requireUser } from "@/lib/auth/session";
import { AppError, errorResponse } from "@/lib/errors";
import { openBox, recordReaction } from "@/lib/mystery/store";

/**
 * 开盒 / 改选主选备选 / 记录反馈。
 *
 * ★ 时间门在 `openBox` 里由服务端校验 —— 前端算错或被人改都拦得住。
 * ★ 反馈就是 Discovery Hit 的测量点：开盒那一瞬间用户是不是真的想去。
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    await ctx.params; // 路由里的 tripId 只用于路径可读性，鉴权走 boxId
    const body = (await req.json()) as {
      boxId?: string;
      chosen?: "primary" | "fallback";
      reaction?: "excited" | "meh" | "been";
    };

    if (!body.boxId) throw new AppError("E-INPUT-006", "缺少 boxId");

    const chosen = body.chosen ?? "primary";
    if (chosen !== "primary" && chosen !== "fallback") {
      throw new AppError("E-INPUT-006", "chosen 只能是 primary 或 fallback");
    }

    const box = openBox(user.id, body.boxId, chosen);

    if (body.reaction) {
      if (!["excited", "meh", "been"].includes(body.reaction)) {
        throw new AppError("E-INPUT-006", "reaction 不合法");
      }
      recordReaction(user.id, body.boxId, body.reaction);
    }

    return Response.json({ box });
  } catch (err) {
    return errorResponse(err);
  }
}
