import { all } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { errorResponse } from "@/lib/errors";
import type { TripPlan } from "@/lib/types/trip";

export async function GET() {
  try {
    const user = await requireUser();
    const rows = all<{
      id: string; trip_plan: string; budget_mode: string; created_at: string;
      generation_job_id: string;
    }>(
      "select id, trip_plan, budget_mode, created_at, generation_job_id from itineraries where user_id = ? order by created_at desc",
      user.id,
    );

    return Response.json({
      itineraries: rows.map((row) => {
        const plan = JSON.parse(row.trip_plan) as TripPlan;
        return {
          id: row.id,
          title: plan.summary.title,
          startDate: plan.summary.startDate,
          endDate: plan.summary.endDate,
          totalDays: plan.summary.totalDays,
          cities: plan.citySegments.map((c) => c.cityName),
          budgetMode: row.budget_mode,
          modelPlanId: plan.summary.modelPlanId,
          estimatedTotalCents: plan.summary.estimatedTotalCents,
          createdAt: row.created_at,
        };
      }),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
