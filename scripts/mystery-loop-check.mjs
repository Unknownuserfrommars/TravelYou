/**
 * 闭环验证：开盒 → 反馈「太折腾」→ 后面还没开的盒真的变了。
 *
 * ★ 用显式的 now 越过时间门（服务端函数支持传入），
 *   这是**测试专用路径**；HTTP 层不接受外部传入的 now，见 api/mystery/[id]/open。
 */
import { readFileSync } from "node:fs";
for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const i = line.indexOf("=");
  if (i > 0 && !line.trimStart().startsWith("#")) {
    process.env[line.slice(0, i).trim()] ||= line.slice(i + 1).trim();
  }
}
const { all, get } = await import("@/lib/db");
const { createMysteryTrip, openBox, recordReaction, getTripView } = await import("@/lib/mystery/store");
const { loadDNA } = await import("@/lib/profile/store");

const itin = get("select id, user_id from itineraries order by created_at desc limit 1");
if (!itin) throw new Error("没有行程可用");

const created = await createMysteryTrip(itin.user_id, itin.id);
console.log(`盲盒已建：${created.boxCount} 个盒，首盒最强=${created.headlineIsFirst}`);

const snap = () => all(
  "select id, tier, fit_score, opened_at from mystery_boxes where trip_id = ? order by seq",
  created.tripId,
);

const before = snap();
console.log("\n开盒前：", before.map((b) => `${b.tier}/${b.fit_score}`).join("  "));

const dnaBefore = loadDNA(itin.user_id);
console.log("画像 detourTolerance =", dnaBefore.behavior.detourTolerance ?? "(未设)",
  " comfortNeed =", dnaBefore.behavior.comfortNeed ?? "(未设)");

// 越过时间门开第一个盒
const first = before[0];
openBox(itin.user_id, first.id, "primary", "2099-01-01T00:00:00+08:00");

// 反馈：太折腾
const res = recordReaction(itin.user_id, first.id, {
  reaction: "reject", wasKnownBefore: false, reason: "too_tiring",
});
console.log(`\n反馈「太折腾」→ 调整了 ${res.adjustedBoxes} 个还没开的盒`);

const dnaAfter = loadDNA(itin.user_id);
console.log("画像 detourTolerance =", dnaAfter.behavior.detourTolerance,
  " comfortNeed =", dnaAfter.behavior.comfortNeed);

const after = snap();
console.log("\n反馈后：", after.map((b) => `${b.tier}/${b.fit_score}`).join("  "));

const changed = after.filter((b, i) =>
  b.tier !== before[i].tier || b.fit_score !== before[i].fit_score);
console.log(`\n实际变化 ${changed.length} 个`);

// 已开的那个不能被改 —— 那是历史
const firstAfter = after.find((b) => b.id === first.id);
const firstBefore = before.find((b) => b.id === first.id);
const historyIntact = firstAfter.tier === firstBefore.tier
  && firstAfter.fit_score === firstBefore.fit_score;
console.log(historyIntact
  ? "✓ 已开的盒未被改动（历史不可篡改）"
  : "✗ 已开的盒被改了 —— 不该发生");

const view = getTripView(itin.user_id, created.tripId);
const opened = view.boxes.filter((b) => b.state === "opened");
console.log(`✓ 已开 ${opened.length} 个，其中带 content 的 ${opened.filter((b) => "content" in b).length} 个`);
console.log(`✓ 未开 ${view.boxes.length - opened.length} 个，带 content 的 ${
  view.boxes.filter((b) => b.state !== "opened" && "content" in b).length} 个（应为 0）`);

process.exit(res.adjustedBoxes > 0 && historyIntact ? 0 : 1);
