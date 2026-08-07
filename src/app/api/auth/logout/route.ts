import { cookies } from "next/headers";
import { destroySession, SESSION_COOKIE } from "@/lib/auth/session";
import { errorResponse } from "@/lib/errors";

export async function POST() {
  try {
    const store = await cookies();
    const token = store.get(SESSION_COOKIE)?.value;
    if (token) destroySession(token);
    store.delete(SESSION_COOKIE);
    return Response.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
