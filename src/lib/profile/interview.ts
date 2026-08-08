import { callJson, type ModelPlanConfig } from "@/lib/providers/model/deepseek";
import { zDNAPatch, INTEREST_KEYS, type DNAPatch, type TravelerDNA } from "./dna";

/**
 * Interview Agent：用聊天了解用户，产出 Traveler DNA 增量。
 *
 * ★ 它只负责【理解人】，不负责决定行程。日期、城市这些硬事实仍由表单给出——
 *   从闲聊里猜日期猜错了用户没地方改，失败面太大。
 *
 * ★ 每个字段必须附用户原话。store.ts 会逐条核对那句话是否真的出现在
 *   用户消息里，核不上就丢弃。所以这里反复强调「照抄原话」。
 */

const INTERVIEW_TIMEOUT_MS = 45_000;
const MAX_HISTORY = 12;

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export const SYSTEM_INTERVIEW = `你是旅行访谈助手。目标是通过自然聊天弄清「这个人是什么样的旅行者」，
而不是收集行程参数。日期、城市、人数这些由表单负责，你不用问，也不要猜。

该问的是这类事：
- 平时旅行最在意什么？喜欢热闹还是清静？
- 更愿意深度待一两个地方，还是多走几处？
- 路上折腾一点没关系，还是希望轻松？
- 有没有一定要去的地方，或者一定不接受的方式（比如不坐飞机）？

对话要求：
- 一次只问一到两个问题，像聊天不像问卷。
- 用户已经说过的不要重复问。
- 三到四轮之内应该能把画像聊得差不多，然后告诉用户「差不多了，可以去规划了」。

输出必须是单个 JSON 对象，不含解释文字与 Markdown 代码块标记：
{
  "reply": string,              // 回给用户的话，口语、简短，不超过 80 字
  "done": boolean,              // 画像是否已经够用
  "patch": {                    // 本轮【新获得】的信息；没有就留空对象
    "interests": { "历史": 0.8 },        // 0–1 权重，键只能用下面列出的
    "behavior": {
      "crowdAvoidance": 0.8,             // 越高越躲人多
      "transferTolerance": 0.3,          // 越高越能接受换乘绕路
      "comfortNeed": 0.7,                // 越高越看重舒适
      "detourTolerance": 0.5             // 越高越愿意为特别体验绕远
    },
    "constraints": {
      "avoidModes": ["flight"],          // 只能是 flight / highspeed_rail / train / bus / car
      "mustVisit": ["迪士尼"],
      "avoidCities": []
    },
    "defaults": {
      "pace": "relaxed",                  // relaxed / balanced / intensive
      "budgetMode": "budget",             // budget / balanced / comfortable
      "groupType": "family"               // solo / couple / friends / family / with_elderly
    },
    "summary": string,                    // 一句话概括这个人怎么旅行
    "evidence": [                         // ★ 必填
      { "field": "interests.历史", "quote": "用户的原话" }
    ]
  }
}

兴趣键只能用：${INTEREST_KEYS.join("、")}

关于 evidence，这是硬性要求：
- patch 里**每一个**字段都要在 evidence 里有对应条目，field 用点号路径
  （interests.历史 / behavior.crowdAvoidance / constraints.avoidModes / defaults.pace）。
- quote 必须是用户**原封不动**的一小段话，照抄，不要改写、不要翻译、不要补字。
- 系统会核对这句话是否真的出现在用户消息里；核不上该字段就会被丢弃。
- 拿不准就不要写进 patch。宁可画像少一点，也不要塞进用户没说过的东西。`;

function renderConversation(messages: ChatMessage[], dna: TravelerDNA): string {
  const known: string[] = [];
  if (Object.keys(dna.interests).length) {
    known.push(`已知兴趣：${Object.entries(dna.interests)
      .map(([k, v]) => `${k}(${v.toFixed(1)})`).join("、")}`);
  }
  if (Object.keys(dna.behavior).length) {
    known.push(`已知倾向：${Object.entries(dna.behavior)
      .map(([k, v]) => `${k}=${v}`).join("、")}`);
  }
  if (dna.constraints.avoidModes.length) {
    known.push(`已知硬性要求：不坐 ${dna.constraints.avoidModes.join("/")}`);
  }
  if (dna.constraints.mustVisit.length) {
    known.push(`必去：${dna.constraints.mustVisit.join("、")}`);
  }

  const history = messages.slice(-MAX_HISTORY)
    .map((m) => `${m.role === "user" ? "用户" : "助手"}：${m.content}`)
    .join("\n");

  return [
    known.length ? `【已经了解到的，不要重复问】\n${known.join("\n")}` : "【这是第一次聊，画像为空】",
    "",
    "【对话记录】",
    history,
    "",
    "请按 Schema 输出 JSON。",
  ].join("\n");
}

export interface InterviewTurn {
  reply: string;
  done: boolean;
  patch: DNAPatch;
}

export async function runInterviewTurn(
  messages: ChatMessage[],
  dna: TravelerDNA,
  modelPlan: ModelPlanConfig,
): Promise<InterviewTurn> {
  const res = await callJson(
    { ...modelPlan, timeoutMs: INTERVIEW_TIMEOUT_MS, thinking: false },
    SYSTEM_INTERVIEW,
    renderConversation(messages, dna),
  );

  const raw = res.data as { reply?: unknown; done?: unknown; patch?: unknown };
  const parsed = zDNAPatch.safeParse(raw.patch ?? {});

  return {
    reply: typeof raw.reply === "string" && raw.reply.trim()
      ? raw.reply.trim()
      : "好的，我记下了。还想聊点别的吗？",
    done: raw.done === true,
    // patch 结构不合法时当作本轮没获得新信息，对话仍可继续
    patch: parsed.success ? parsed.data : { evidence: [] },
  };
}
