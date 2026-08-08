/**
 * 对抗性探针：给一句**很容易引申**的话，看模型会不会写出用户没说过的字段，
 * 以及出处校验能不能在真机输出上把它拦下来。
 *
 *   node --import ./tests/register.mjs scripts/grounding-probe.mjs
 */
import { readFileSync } from "node:fs";
for (const line of readFileSync(".env.local", "utf8").split("\n")) {
  const i = line.indexOf("=");
  if (i > 0 && !line.trimStart().startsWith("#")) {
    process.env[line.slice(0, i).trim()] ||= line.slice(i + 1).trim();
  }
}
const { runInterviewTurn } = await import("@/lib/profile/interview");
const { mergeDNA, evidenceIsGrounded } = await import("@/lib/profile/store");
const { emptyDNA } = await import("@/lib/profile/dna");

const plan = { modelId: "deepseek-v4-flash", thinking: false, timeoutMs: 45_000, maxTokens: 4000 };
// 「带孩子」会强烈诱导模型推出「节奏轻松」「亲子兴趣」「避开人多」等一堆没说过的东西
const said = "上次带孩子出去玩，回来比上班还累。";
const turn = await runInterviewTurn([{ role: "user", content: said }], emptyDNA(new Date().toISOString()), plan);

console.log(`\n用户：${said}`);
console.log(`助手：${turn.reply}\n`);
console.log("模型想写入的字段：");
for (const e of turn.patch.evidence) {
  const ok = evidenceIsGrounded(e.quote, [said]);
  console.log(`  ${ok ? "✓" : "✗"} ${e.field.padEnd(28)} 「${e.quote}」`);
}
const merged = mergeDNA(emptyDNA(new Date().toISOString()), turn.patch, [said]);
console.log(`\n采纳 ${merged.applied.length}：${merged.applied.join("、") || "—"}`);
console.log(`丢弃 ${merged.rejected.length}：${merged.rejected.map((r) => r.field).join("、") || "—"}`);
console.log("\n落地画像：", JSON.stringify({
  interests: merged.dna.interests, behavior: merged.dna.behavior,
  defaults: merged.dna.defaults, constraints: merged.dna.constraints,
}, null, 2));
