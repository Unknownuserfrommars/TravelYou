import { all } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { AppError, errorResponse } from "@/lib/errors";
import { createMysteryTrip } from "@/lib/mystery/store";
import { completeExpiredMysteryTrips } from "@/lib/mystery/access";
import { discardMysteryDrafts } from "@/lib/mystery/discard";
import { listMysteryTrials } from "@/lib/mystery/trial-store";

/**
 * 列出我的盲盒行程。
 *
 * ★ 列出之前先清掉未确认的草稿：用户既然在看列表，就说明他已经离开了确认流程。
 *   这一步兜住所有绕开「返回」按钮的路径 —— 浏览器后退、点导航、直接改地址栏。
 *   放在这里而不是 pagehide + sendBeacon，是因为那条路径连按 F5 都会触发，
 *   刷新一下草稿就没了。
 */
export async function GET() {
  try {
    const user = await requireUser();
    discardMysteryDrafts(user.id);
    completeExpiredMysteryTrips(user.id);
    const rows = all<{
      id: string; itinerary_id: string; status: string; created_at: string;
      total: number; opened: number; confirmed_at: string | null;
    }>(
      `select t.id, t.itinerary_id, t.status, t.created_at,
              s.confirmed_at,
              count(b.id) total,
              sum(case when b.opened_at is not null then 1 else 0 end) opened
         from mystery_trips t
         left join mystery_transport_state s on s.trip_id = t.id
         left join mystery_boxes b on b.trip_id = t.id
        where t.user_id = ?
        group by t.id
        order by t.created_at desc`,
      user.id,
    );
    const legacy = rows.map((r) => ({
        id: r.id, itineraryId: r.itinerary_id, status: r.status,
        createdAt: r.created_at, total: r.total, opened: r.opened ?? 0,
        confirmedAt: r.confirmed_at,
        trial: false,
      }));
    const trips = [...legacy, ...listMysteryTrials(user.id)]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return Response.json({
      trips,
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
