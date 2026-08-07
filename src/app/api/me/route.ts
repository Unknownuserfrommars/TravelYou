import { getCurrentUser } from "@/lib/auth/session";
import { getAccount } from "@/lib/credits/ledger";
import { errorResponse } from "@/lib/errors";

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return Response.json({ user: null });
    const account = getAccount(user.id);
    return Response.json({
      user: { id: user.id, email: user.email, role: user.role },
      credits: { available: account.available, reserved: account.reserved },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
