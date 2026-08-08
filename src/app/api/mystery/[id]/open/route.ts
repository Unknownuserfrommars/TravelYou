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
      reaction?: "love" | "maybe" | "meh" | "reject";
      wasKnownBefore?: boolean;
      reason?: "too_tiring" | "not_my_thing" | "want_easy" | "just_curious" | null;
    };

    if (!body.boxId) throw new AppError("E-INPUT-006", "缺少 boxId");

    const chosen = body.chosen ?? "primary";
    if (chosen !== "primary" && chosen !== "fallback") {
      throw new AppError("E-INPUT-006", "chosen 只能是 primary 或 fallback");
    }

    const box = openBox(user.id, body.boxId, chosen);

    let adjustedBoxes = 0;
    if (body.reaction) {
      if (!["love", "maybe", "meh", "reject"].includes(body.reaction)) {
        throw new AppError("E-INPUT-006", "reaction 不合法");
      }
      // ★ 「换一个」时那句「哪一点没打动你」会写回 Traveler DNA，
      //   并立刻重算后面还没开的盒 —— 闭环在这里合上
      const result = recordReaction(user.id, body.boxId, {
        reaction: body.reaction,
        wasKnownBefore: body.wasKnownBefore === true,
        reason: body.reason ?? null,
      });
      adjustedBoxes = result.adjustedBoxes;
    }

    return Response.json({ box, adjustedBoxes });
  } catch (err) {
    return errorResponse(err);
  }
}
