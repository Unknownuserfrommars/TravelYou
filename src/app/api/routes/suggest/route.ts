import { requireUser } from "@/lib/auth/session";
import { AppError, errorResponse } from "@/lib/errors";
import { getPlaceProvider } from "@/lib/providers/place";
import { suggestCityOrder } from "@/lib/pipeline/city-order";

/**
 * 城市校验 + 顺序建议（规格书 §8.1）。
 * 用户输入顺序始终保留；建议顺序需用户显式接受才生效。
 */
export async function POST(req: Request) {
  try {
    await requireUser();
    const body = (await req.json()) as {
      originCity?: string;
      returnCity?: string;
      cities?: string[];
    };
    const cities = (body.cities ?? []).map((c) => c.trim()).filter(Boolean);
    if (!body.originCity?.trim() || !cities.length) throw new AppError("E-INPUT-006");

    const provider = getPlaceProvider();
    const origin = await provider.geocodeCity(body.originCity);
    const returnCity = await provider.geocodeCity(body.returnCity?.trim() || body.originCity);
    const destinations = [];
    for (const name of cities) {
      const loc = await provider.geocodeCity(name);
      destinations.push({ name: loc.name, location: loc.location });
    }

    const suggestion = await suggestCityOrder(
      { name: origin.name, location: origin.location },
      destinations,
      { name: returnCity.name, location: returnCity.location },
      provider,
    );

    return Response.json({
      ...suggestion,
      savedMinutes: suggestion.originalMinutes - suggestion.suggestedMinutes,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
