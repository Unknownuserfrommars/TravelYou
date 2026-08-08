import { z } from "zod";
import { callJson, type ModelPlanConfig, type ModelResult } from "@/lib/providers/model/deepseek";
import { describeTravelers } from "./prompts";
import type { PlanWarning, TripPlan, TripRequest } from "@/lib/types/trip";

/**
 * 第二层：主观质量评审。
 *
 * ★ 它【不】重查客观错误。POI 是否存在、时间窗、预算求和、日期覆盖
 *   已经被 validate.ts 的确定性规则全部拦住了，再让模型查一遍是纯浪费
 *   （多一次调用的钱和几十秒延迟，换不到任何新信息）。
 *   这里只管规则判不了的事：节奏是否真的适合这组同行人、
 *   推荐理由是否与用户诉求矛盾、跨天主题是否过度同质。
 *
 * ★ 只出建议，不改行程。自动修复循环会让「同一份输入产出同一份行程」不再成立，
 *   还要再加一轮延迟；把问题作为警告交给用户判断更诚实。
 */

const CRITIC_TIMEOUT_MS = 60_000;
const MAX_ISSUES = 5;

export const SYSTEM_CRITIC = `你是资深旅行编辑，负责审阅一份已经通过机器校验的行程。

机器已经确认过这些，**不要再重复检查**：景点真实存在、时间窗与车次/航班衔接、
预算分类求和、日期完整覆盖、单日时长上限。

只评审机器判不了的主观问题：
1. 节奏是否真的适合这组同行人（带幼童/老人却排得太满、通勤太长）
2. 推荐理由是否与用户的特殊要求矛盾（例如说了"避开人多"却全是热门打卡点）
3. 跨天主题是否过度同质（连续几天同一类型；完全相同的 POI 已由机器自动替换或删除，不要再报告）
4. 用餐、休息时间是否被忽略

输出必须是单个 JSON 对象，不含任何解释文字与 Markdown 代码块标记：
{
  "score": number,          // 1–5，5 为很好
  "issues": [
    { "dayIndex": number|null,       // 涉及哪一天；整体问题填 null
      "severity": "info"|"warn",
      "message": string }            // 一句话，不超过 40 字，直接说问题
  ]
}

没有值得一提的问题就返回 {"score":5,"issues":[]}。不要为凑数而挑刺。`;

const zCriticIssue = z.object({
  dayIndex: z.number().int().nullable(),
  severity: z.enum(["info", "warn"]),
  message: z.string().max(200),
});

const zCriticResult = z.object({
  score: z.number().min(1).max(5),
  issues: z.array(zCriticIssue).default([]),
});

export type CriticResult = z.infer<typeof zCriticResult>;

/**
 * 压缩成摘要再送评审：完整 TripPlan 有几十 KB，
 * 而评审只需要"每天安排了什么、为什么"。
 */
export function summarizeForCritic(plan: TripPlan, request: TripRequest): string {
  const lines: string[] = [
    `同行：${describeTravelers(request.travelers)}`,
    `节奏：${request.pace}　预算风格：${request.budgetMode}`,
    `兴趣：${request.interests.join("、") || "未指定"}`,
    `特殊要求：${request.specialRequirements || "无"}`,
    "",
  ];
  for (const day of plan.days) {
    const items = day.activities.map((a) =>
      `${a.startTime} ${a.name}(${a.durationMinutes}分)`).join(" → ") || "（无安排）";
    const commute = day.transits.reduce((s, t) => s + t.durationMinutes, 0);
    lines.push(
      `第${day.dayIndex}天 ${day.cityName}${day.theme ? `·${day.theme}` : ""}：${items}`
      + `　[通勤合计${commute}分]`,
    );
    for (const a of day.activities) {
      if (a.reason) lines.push(`    理由：${a.name} — ${a.reason}`);
    }
  }
  return lines.join("\n");
}

export interface CriticOutcome {
  warnings: PlanWarning[];
  score: number | null;
  usage: ModelResult<unknown>["usage"] | null;
}

/**
 * 跑一次评审。任何失败都只是拿不到建议，绝不影响已经生成好的行程。
 */
export async function critiquePlan(
  plan: TripPlan,
  request: TripRequest,
  modelPlan: ModelPlanConfig,
): Promise<CriticOutcome> {
  try {
    const res = await callJson(
      { ...modelPlan, timeoutMs: CRITIC_TIMEOUT_MS },
      SYSTEM_CRITIC,
      summarizeForCritic(plan, request),
    );
    const parsed = zCriticResult.safeParse(res.data);
    if (!parsed.success) {
      console.warn("[m48] critic 返回结构不合法，忽略");
      return { warnings: [], score: null, usage: res.usage };
    }

    const warnings: PlanWarning[] = parsed.data.issues.slice(0, MAX_ISSUES).map((issue) => ({
      code: "W-QUALITY",
      severity: issue.severity,
      message: issue.message,
      refType: issue.dayIndex === null ? null : "day",
      refId: issue.dayIndex === null ? null : String(issue.dayIndex),
    }));
    return { warnings, score: parsed.data.score, usage: res.usage };
  } catch (err) {
    // 评审失败不影响主流程——行程本身已经通过全部客观校验
    console.warn(
      "[m48] critic 调用失败，跳过:",
      err instanceof Error ? err.message : "unknown error",
    );
    return { warnings: [], score: null, usage: null };
  }
}
