import { requireUser } from "@/lib/auth/session";
import { AppError, errorResponse } from "@/lib/errors";
import { createMysteryTrial } from "@/lib/mystery/trial-store";
import type { MysteryTrialPlace } from "@/lib/mystery/trial";

/** 从最小参数开始一次独立交通盲盒测试；目的地由真实票池抽出。 */
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = (await req.json()) as {
      origin?: MysteryTrialPlace;
      returnPlace?: MysteryTrialPlace;
      departDate?: string;
      returnDate?: string;
      budgetCents?: number;
    };
    if (!body.origin || !body.departDate || !body.returnDate
      || typeof body.budgetCents !== "number") {
      throw new AppError("E-INPUT-006");
    }
    const view = await createMysteryTrial(user.id, {
      origin: body.origin,
      returnPlace: body.returnPlace,
      departDate: body.departDate,
      returnDate: body.returnDate,
      budgetCents: body.budgetCents,
    });
    return Response.json(view, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
