import { all, nowIso, run } from "@/lib/db";
import { requireAdmin } from "@/lib/auth/session";
import { AppError, errorResponse } from "@/lib/errors";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 去掉易混字符 I/O/0/1

function makeCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const body = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
  return `LYN-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}`;
}

export async function GET() {
  try {
    await requireAdmin();
    return Response.json({
      codes: all<{ code: string; credits: number; batch: string | null; used_by: string | null; used_at: string | null }>(
        "select code, credits, batch, used_by, used_at from redeem_codes order by created_at desc limit 100",
      ),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    await requireAdmin();
    const { credits, count, batch, expiresInDays } = (await req.json()) as {
      credits?: number; count?: number; batch?: string; expiresInDays?: number;
    };
    if (!credits || credits <= 0) throw new AppError("E-INPUT-006", "credits must be positive");
    const n = Math.min(Math.max(1, Math.floor(count ?? 1)), 200);

    const expiresAt = expiresInDays
      ? new Date(Date.now() + expiresInDays * 86_400_000).toISOString()
      : null;

    const created: string[] = [];
    for (let i = 0; i < n; i++) {
      const code = makeCode();
      run(
        "insert into redeem_codes (code, credits, batch, expires_at, created_at) values (?,?,?,?,?)",
        code, Math.floor(credits), batch ?? null, expiresAt, nowIso(),
      );
      created.push(code);
    }
    return Response.json({ codes: created });
  } catch (err) {
    return errorResponse(err);
  }
}
