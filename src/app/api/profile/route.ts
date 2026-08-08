import { requireUser } from "@/lib/auth/session";
import { errorResponse } from "@/lib/errors";
import { loadDNA, resetDNA } from "@/lib/profile/store";
import { interestsToTags, isDNAEmpty } from "@/lib/profile/dna";

export async function GET() {
  try {
    const user = await requireUser();
    const dna = loadDNA(user.id);
    return Response.json({
      dna,
      empty: isDNAEmpty(dna),
      // 表单预填用的派生值
      prefill: {
        interests: interestsToTags(dna.interests),
        pace: dna.defaults.pace ?? null,
        budgetMode: dna.defaults.budgetMode ?? null,
        groupType: dna.defaults.groupType ?? null,
        ...dna.tripDraft,
        // ★ 硬约束不是表单字段，但生成时会真的生效。
        //   不告诉用户的话，他会对着一趟 40 小时的火车百思不得其解。
        avoidModes: dna.constraints.avoidModes,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/** 清空画像重新来过。 */
export async function DELETE() {
  try {
    const user = await requireUser();
    resetDNA(user.id);
    return Response.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
