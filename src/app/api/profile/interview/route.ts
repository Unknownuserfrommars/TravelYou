import { get } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { AppError, errorResponse } from "@/lib/errors";
import { runInterviewTurn, type ChatMessage } from "@/lib/profile/interview";
import { applyPatch, loadDNA } from "@/lib/profile/store";
import { interestsToTags } from "@/lib/profile/dna";

const MAX_MESSAGES = 24;

/**
 * 访谈一轮：聊天 → 画像增量 → 合并落库。
 *
 * 访谈不扣 Credits：它是了解用户，不是产出行程。
 * 用快速档模型，单轮成本约 $0.0002。
 */
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = (await req.json()) as { messages?: ChatMessage[] };
    const messages = (body.messages ?? []).slice(-MAX_MESSAGES);

    if (!messages.length || messages[messages.length - 1]?.role !== "user") {
      throw new AppError("E-INPUT-006", "最后一条必须是用户消息");
    }
    for (const m of messages) {
      if (typeof m.content !== "string" || m.content.length > 1000) {
        throw new AppError("E-INPUT-005", "单条消息过长");
      }
    }

    const planRow = get<{ model_id: string; config: string }>(
      "select model_id, config from model_plans where id = 'quick'",
    );
    if (!planRow) throw new AppError("E-QUOTE-003");
    const cfg = JSON.parse(planRow.config) as { maxTokens?: number };

    const dna = loadDNA(user.id);
    const turn = await runInterviewTurn(messages, dna, {
      modelId: planRow.model_id,
      thinking: false,
      timeoutMs: 45_000,
      maxTokens: cfg.maxTokens ?? 4000,
    });

    // ★ 只采纳能在用户原话里核对上的字段
    const userMessages = messages.filter((m) => m.role === "user").map((m) => m.content);
    const merged = applyPatch(user.id, turn.patch, userMessages);

    return Response.json({
      reply: turn.reply,
      done: turn.done,
      applied: merged.applied,
      rejected: merged.rejected,
      dna: merged.dna,
      prefill: {
        interests: interestsToTags(merged.dna.interests),
        pace: merged.dna.defaults.pace ?? null,
        budgetMode: merged.dna.defaults.budgetMode ?? null,
        groupType: merged.dna.defaults.groupType ?? null,
        ...merged.dna.tripDraft,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
