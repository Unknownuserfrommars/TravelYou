import { all } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { AppError, errorResponse } from "@/lib/errors";
import { createMysteryTrip } from "@/lib/mystery/store";

/** 列出我的盲盒行程。 */
export async function GET() {
  try {
    const user = await requireUser();
    const rows = all<{
      id: string; itinerary_id: string; status: string; created_at: string;
      total: number; opened: number;
    }>(
      `select t.id, t.itinerary_id, t.status, t.created_at,
              count(b.id) total,
              sum(case when b.opened_at is not null then 1 else 0 end) opened
         from mystery_trips t left join mystery_boxes b on b.trip_id = t.id
        where t.user_id = ?
        group by t.id
        order by t.created_at desc`,
      user.id,
    );
    return Response.json({
      trips: rows.map((r) => ({
        id: r.id, itineraryId: r.itinerary_id, status: r.status,
        createdAt: r.created_at, total: r.total, opened: r.opened ?? 0,
      })),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * 把一份已生成的行程变成盲盒。
 *
 * ★ 不重新规划 —— 盲盒是状态层，行程本身仍由现有管线产出并已通过全部校验。
 */
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = (await req.json()) as { itineraryId?: string };
    if (!body.itineraryId) throw new AppError("E-INPUT-006", "缺少 itineraryId");

    const result = await createMysteryTrip(user.id, body.itineraryId);
    return Response.json(result, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
