import { requireAdmin } from "@/lib/auth/session";
import { errorResponse } from "@/lib/errors";
import { sweepStuckJobs } from "@/lib/pipeline/sweeper";

/** 手动触发兜底扫描（规格书 §7.3）。定时任务每 5 分钟也会跑一次。 */
export async function POST() {
  try {
    await requireAdmin();
    return Response.json(sweepStuckJobs());
  } catch (err) {
    return errorResponse(err);
  }
}
