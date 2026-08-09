import { requireUser } from "@/lib/auth/session";
import { errorResponse } from "@/lib/errors";
import { discardMysteryDraft } from "@/lib/mystery/discard";

/**
 * 未确认就离开时丢弃这份盲盒草稿。
 *
 * ★ 用 POST 而不是 DELETE：语义上是「放弃这次尝试」，而且 POST 能被
 *   navigator.sendBeacon 发出去，将来若要补一条离开信号不用换接口。
 *
 * ★ 幂等，且已确认/已开盒的会被服务端挡下来（committed）——
 *   客户端不需要、也不该自己判断能不能删。
 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const outcome = discardMysteryDraft(user.id, id);
    return Response.json({ outcome, discarded: outcome === "discarded" });
  } catch (err) {
    return errorResponse(err);
  }
}
