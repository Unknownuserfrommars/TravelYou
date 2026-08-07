import { requireUser } from "@/lib/auth/session";
import { redeemCode } from "@/lib/credits/ledger";
import { AppError, errorResponse } from "@/lib/errors";

/** 首轮唯一的自助充值入口（规格书 §6.2）。支付适配器接口已留，实现留空。 */
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const { code } = (await req.json()) as { code?: string };
    if (!code?.trim()) throw new AppError("E-INPUT-006");

    const { account, credits } = redeemCode(user.id, code);
    return Response.json({ credits, available: account.available });
  } catch (err) {
    return errorResponse(err);
  }
}
