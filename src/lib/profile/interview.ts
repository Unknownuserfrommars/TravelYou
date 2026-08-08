import { callJson, type ModelPlanConfig } from "@/lib/providers/model/deepseek";
import { zDNAPatch, INTEREST_KEYS, type DNAPatch, type TravelerDNA } from "./dna";

/**
 * Interview Agent：用聊天了解用户，同时提取可修改的本次行程表单草稿。
 *
 * ★ 只提取用户明确说过的信息，不能擅自猜测；所有结果都会在表单中展示并允许修改。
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

export const SYSTEM_INTERVIEW = `你是旅行访谈助手。目标有两个：
1. 通过自然聊天弄清这个人的旅行偏好与「旅行执念」；
2. 把用户明确说出的本次行程信息整理成可修改的表单预填值。

城市、日期、人数和预算可以自然地问，但绝不能猜。用户没说清的字段留空。

★ 兴趣和执念不一样：兴趣决定「顺路会不会看一眼」，执念决定「愿不愿意为它绕两百公里」。
  你要找的是后者。

该问的是这类事：
- 这次从哪里出发、想去哪里、什么时候、几个人、预算大概多少？
- 上一次让你觉得「这趟值了」的旅行，具体是哪个瞬间？
- 有没有什么你一直想试但还没试过的？
- 你更想去别人都去的地方，还是别人不去的地方？
- 有没有什么东西你愿意专门绕路去看/去坐/去吃？
- 你去过哪些地方了？（用来避免推荐重复的东西）
- 有没有一定不接受的方式（比如不坐飞机）？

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
    "domains": {                          // 体验领域权重 0–1，键只能用：
      "rail": 0.9                         // rail/food/anime/photo/festival/show/outdoor/local_life
    },
    "obsession": {
      "rarityPreference": 0.8,            // 越高越偏爱别人不去的东西
      "intensity": 0.9,                   // 0.3 有点喜欢，0.9 非这个不可
      "maxDetourMeters": 300000           // 愿意为一个体验绕多远（米）
    },
    "experienced": ["青藏铁路"],           // 用户说过「去过/坐过/吃过」的东西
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
    "tripDraft": {                         // 本次行程；用户没明确说的字段不要填
      "originCity": "上海",
      "returnCity": "上海",
      "destinations": ["临安区"],
      "startDate": "2026-10-01",          // YYYY-MM-DD；相对日期按下方当前日期换算
      "endDate": "2026-10-05",
      "budgetYuan": 6000,
      "travelers": { "count": 3, "adults": 2, "children": 1, "elderly": 0 },
      "specialRequirements": "晚上早点回酒店"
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
  （interests.历史 / domains.rail / obsession.rarityPreference /
    behavior.crowdAvoidance / constraints.avoidModes / defaults.pace /
    tripDraft.originCity / tripDraft.destinations / tripDraft.travelers）。
  experienced 整个数组对应一条 field 为 "experienced" 的出处。
- quote 必须是用户**原封不动**的一小段话，照抄，不要改写、不要翻译、不要补字。
- 系统会核对这句话是否真的出现在用户消息里；核不上该字段就会被丢弃。
- 拿不准就不要写进 patch。宁可画像少一点，也不要塞进用户没说过的东西。`;

function renderConversation(messages: ChatMessage[], dna: TravelerDNA): string {
  const known: string[] = [];
  if (Object.keys(dna.interests).length) {
    known.push(`已知兴趣：${Object.entries(dna.interests)
      .map(([k, v]) => `${k}(${v.toFixed(1)})`).join("、")}`);
  }
  if (Object.keys(dna.domains).length) {
    known.push(`已知体验领域：${Object.entries(dna.domains)
      .map(([k, v]) => `${k}(${v.toFixed(1)})`).join("、")}`);
  }
  if (Object.keys(dna.behavior).length) {
    known.push(`已知倾向：${Object.entries(dna.behavior)
      .map(([k, v]) => `${k}=${v}`).join("、")}`);
  }
  if (Object.keys(dna.obsession).length) {
    known.push(`已知执念：${Object.entries(dna.obsession)
      .map(([k, v]) => `${k}=${v}`).join("、")}`);
  }
  if (dna.experienced.length) {
    // 已经去过的要让模型知道，否则会反复推荐同样的东西
    known.push(`已体验过：${dna.experienced.slice(-20).map((e) => e.ref).join("、")}`);
  }
  if (dna.constraints.avoidModes.length) {
    known.push(`已知硬性要求：不坐 ${dna.constraints.avoidModes.join("/")}`);
  }
  if (dna.constraints.mustVisit.length) {
    known.push(`必去：${dna.constraints.mustVisit.join("、")}`);
  }
  if (Object.keys(dna.tripDraft).length) {
    known.push(`已知本次行程表单：${JSON.stringify(dna.tripDraft)}`);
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
    `【当前日期（Asia/Shanghai）】${new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date())}`,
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
