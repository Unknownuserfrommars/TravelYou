import { get, uuid } from "@/lib/db";
import { requireAdmin } from "@/lib/auth/session";
import { grantCredits } from "@/lib/credits/ledger";
import { AppError, errorResponse } from "@/lib/errors";

export async function POST(req: Request) {
  try {
    await requireAdmin();
    const { email, amount, reason } = (await req.json()) as {
      email?: string; amount?: number; reason?: string;
    };
    if (!email || !amount || amount <= 0) throw new AppError("E-INPUT-006");

    const target = get<{ id: string }>("select id from users where email = ?", email.trim().toLowerCase());
    if (!target) throw new AppError("E-NOTFOUND", "user not found");

    const account = grantCredits(target.id, Math.floor(amount), reason ?? "管理员发放", uuid());
    return Response.json({ available: account.available });
  } catch (err) {
    return errorResponse(err);
  }
}
