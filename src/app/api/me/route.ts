import { getCurrentUser, isAnonymousUser } from "@/lib/auth/session";
import { getAccount } from "@/lib/credits/ledger";
import { errorResponse } from "@/lib/errors";

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return Response.json({ user: null });
    const account = getAccount(user.id);
    const anonymous = isAnonymousUser(user);
    return Response.json({
      user: {
        id: user.id,
        // 匿名邮箱是内部生成的占位值，没有展示价值
        email: anonymous ? null : user.email,
        displayName: anonymous ? "访客" : user.email,
        anonymous,
        role: user.role,
      },
      credits: { available: account.available, reserved: account.reserved },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
