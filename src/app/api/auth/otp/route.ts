import { issueOtp } from "@/lib/auth/session";
import { AppError, errorResponse } from "@/lib/errors";

export async function POST(req: Request) {
  try {
    const { email } = (await req.json()) as { email?: string };
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      throw new AppError("E-INPUT-006", "invalid email");
    }
    issueOtp(email);
    return Response.json({ ok: true, hint: "验证码已打印到运行 npm run dev 的终端窗口" });
  } catch (err) {
    return errorResponse(err);
  }
}
