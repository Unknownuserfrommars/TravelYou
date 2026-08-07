import { requireUser } from "@/lib/auth/session";
import { getAccount } from "@/lib/credits/ledger";
import { AppError, errorResponse } from "@/lib/errors";
import { createQuote } from "@/lib/quote";
import { zTripRequest } from "@/lib/types/trip";

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = (await req.json()) as { request?: unknown; modelPlanId?: string };
    if (!body.modelPlanId) throw new AppError("E-INPUT-006");

    const parsed = zTripRequest.safeParse(body.request);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      const path = first.path.join(".");
      if (path.includes("Date")) throw new AppError("E-INPUT-001", first.message);
      if (path.includes("count") || path.includes("amountCents")) {
        throw new AppError("E-INPUT-004", first.message);
      }
      if (path.includes("specialRequirements")) throw new AppError("E-INPUT-005");
      throw new AppError("E-INPUT-006", `${path}: ${first.message}`);
    }

    const quote = createQuote(user.id, parsed.data, body.modelPlanId);
    const account = getAccount(user.id);

    return Response.json({
      quoteId: quote.id,
      quotedCredits: quote.quoted_credits,
      tripDays: quote.trip_days,
      expiresAt: quote.expires_at,
      available: account.available,
      sufficient: account.available >= quote.quoted_credits,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
