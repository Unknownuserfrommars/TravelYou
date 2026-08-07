import { cookies } from "next/headers";
import { createSession, SESSION_COOKIE, sessionCookieOptions, verifyOtp } from "@/lib/auth/session";
import { AppError, errorResponse } from "@/lib/errors";

export async function POST(req: Request) {
  try {
    const { email, code } = (await req.json()) as { email?: string; code?: string };
    if (!email || !code) throw new AppError("E-INPUT-006");

    const user = verifyOtp(email, code);
    const token = createSession(user.id);
    (await cookies()).set(SESSION_COOKIE, token, sessionCookieOptions);

    return Response.json({ user: { id: user.id, email: user.email, role: user.role } });
  } catch (err) {
    return errorResponse(err);
  }
}
