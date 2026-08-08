/**
 * 访谈链路真机冒烟：跑几轮对话，看模型给的 patch 有多少能通过出处校验。
 *
 * 关注的不是「模型答得好不好」，而是 **出处校验有没有在真实输出上生效** ——
 * 采纳率 100% 和 0% 都值得怀疑：前者可能是校验没跑，后者说明提示词没让模型照抄原话。
 *
 *   node --import ./tests/register.mjs scripts/interview-smoke.mjs
 */
import { readFileSync } from "node:fs";

for (const line of readFileSync(".env.local", "utf8").split("\n")) {
  const i = line.indexOf("=");
  if (i > 0 && !line.trimStart().startsWith("#")) {
    process.env[line.slice(0, i).trim()] ||= line.slice(i + 1).trim();
  }
}

const { runInterviewTurn } = await import("@/lib/profile/interview");
const { mergeDNA } = await import("@/lib/profile/store");
const { emptyDNA } = await import("@/lib/profile/dna");

const SCRIPT = [
  "我一般不太喜欢人多的地方，上次去西湖被挤得够呛。比较喜欢逛博物馆和老街。",
  "对了我不坐飞机，恐高，能坐火车就坐火车。慢一点没关系。",
  "预算方面不用太省，但也不想住太贵的酒店。这次是我和我老婆两个人。",
];

const plan = {
  modelId: process.env.M48_MODEL_ID ?? "deepseek-v4-flash",
  thinking: false,
  timeoutMs: 45_000,
  maxTokens: 4000,
};

let dna = emptyDNA(new Date().toISOString());
const messages = [];
let totalApplied = 0;
let totalRejected = 0;

for (const text of SCRIPT) {
  messages.push({ role: "user", content: text });
  console.log(`\n用户：${text}`);

  const started = Date.now();
  const turn = await runInterviewTurn(messages, dna, plan);
  const elapsed = Date.now() - started;
  messages.push({ role: "assistant", content: turn.reply });

  const userMessages = messages.filter((m) => m.role === "user").map((m) => m.content);
  const merged = mergeDNA(dna, turn.patch, userMessages);
  dna = merged.dna;
  totalApplied += merged.applied.length;
  totalRejected += merged.rejected.length;

  console.log(`助手（${(elapsed / 1000).toFixed(1)}s，done=${turn.done}）：${turn.reply}`);
  console.log(`  采纳 ${merged.applied.length}：${merged.applied.join("、") || "—"}`);
  if (merged.rejected.length) {
    for (const r of merged.rejected) {
      console.log(`  ✗ 丢弃 ${r.field}：「${r.quote}」（用户原话里找不到）`);
    }
  }
}

console.log("\n──────── 最终画像 ────────");
console.log("兴趣：", Object.entries(dna.interests).map(([k, v]) => `${k}=${v}`).join("、") || "—");
console.log("倾向：", Object.entries(dna.behavior).map(([k, v]) => `${k}=${v}`).join("、") || "—");
console.log("不坐：", dna.constraints.avoidModes.join("、") || "—");
console.log("预填：", JSON.stringify(dna.defaults));
console.log("总结：", dna.summary || "—");
console.log(`\n采纳 ${totalApplied} 项 / 丢弃 ${totalRejected} 项`);

// 这轮脚本里用户明确说了「不坐飞机」，这一条必须落地——它直接决定后面排不排航班
if (!dna.constraints.avoidModes.includes("flight")) {
  console.error("\n✗ 用户明说了不坐飞机，画像里却没有记下 —— 提示词或校验有问题");
  process.exitCode = 1;
} else {
  console.log("✓ 「不坐飞机」已进入硬约束");
}
