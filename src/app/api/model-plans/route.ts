import { errorResponse } from "@/lib/errors";
import { listEnabledPlans } from "@/lib/quote";
import { isLivePlaceData } from "@/lib/providers/place";

export async function GET() {
  try {
    return Response.json({
      plans: listEnabledPlans().map((p) => ({
        id: p.id,
        displayName: p.display_name,
        provider: p.provider,
        modelId: p.model_id,
        thinking: p.thinking === 1,
        baseCredits: p.base_credits,
      })),
      placeData: isLivePlaceData() ? "amap" : "seed",
    });
  } catch (err) {
    return errorResponse(err);
  }
}
