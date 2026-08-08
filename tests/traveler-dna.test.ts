import assert from "node:assert/strict";
import { test } from "node:test";
import { nowIso } from "@/lib/db";
import {
  emptyDNA, interestsToTags, isDNAEmpty, zDNAPatch, type DNAPatch,
} from "@/lib/profile/dna";
import { evidenceIsGrounded, mergeDNA } from "@/lib/profile/store";

/**
 * 画像更新的核心不变式：**画像里的每个字段都指得回用户真的说过的一句话**。
 * 这些测试全部针对这条，而不是针对模型「应该」抽出什么——
 * 后者是提示词质量问题，测不了也不该在这里测。
 */

const NOW = "2026-08-08T00:00:00.000Z";

function patch(over: Partial<DNAPatch>): DNAPatch {
  return zDNAPatch.parse({ evidence: [], ...over });
}

// ── 出处校验 ──

test("原话必须真的出现在用户说过的内容里", () => {
  const said = ["我不坐飞机，恐高", "喜欢逛博物馆"];
  assert.equal(evidenceIsGrounded("我不坐飞机", said), true);
  assert.equal(evidenceIsGrounded("喜欢逛博物馆", said), true);
  // 模型脑补的：语义上也许没错，但用户没说过
  assert.equal(evidenceIsGrounded("我讨厌人多的地方", said), false);
});

test("标点与空白差异不影响比对", () => {
  const said = ["我不坐飞机，恐高。"];
  assert.equal(evidenceIsGrounded("我不坐飞机 恐高", said), true);
  assert.equal(evidenceIsGrounded("我不坐飞机,恐高!", said), true);
});

test("过短的原话一律不认", () => {
  // 单字几乎必然能在任意文本里命中，等于没有校验
  assert.equal(evidenceIsGrounded("我", ["我不坐飞机"]), false);
  assert.equal(evidenceIsGrounded("", ["我不坐飞机"]), false);
});

test("只在用户消息里找，不在模型自己的回复里找", () => {
  // 调用方只传 role==="user" 的内容；这里断言的是「助手说过」不构成出处
  const userOnly = ["随便安排就行"];
  assert.equal(evidenceIsGrounded("那我给你安排慢节奏", userOnly), false);
});

// ── 合并 ──

test("有出处的字段被采纳，无出处的被拒绝且不写入", () => {
  const said = ["我特别喜欢历史古迹"];
  const result = mergeDNA(emptyDNA(NOW), patch({
    interests: { 历史: 0.9, 夜生活: 0.8 },
    evidence: [
      { field: "interests.历史", quote: "我特别喜欢历史古迹" },
      { field: "interests.夜生活", quote: "我很爱泡吧" }, // 没说过
    ],
  }), said);

  assert.deepEqual(result.applied, ["interests.历史"]);
  assert.equal(result.dna.interests["历史"], 0.9);
  // ★ 关键：被拒绝的字段绝不能留在画像里
  assert.equal(result.dna.interests["夜生活"], undefined);
  assert.equal(result.rejected[0].field, "interests.夜生活");
});

test("完全没有出处时画像一字不改", () => {
  const before = emptyDNA(NOW);
  const result = mergeDNA(before, patch({
    interests: { 美食: 1 },
    behavior: { crowdAvoidance: 0.9 },
    defaults: { pace: "relaxed" },
    summary: "热爱美食、讨厌人挤人的慢节奏旅行者",
    evidence: [{ field: "interests.美食", quote: "我是个吃货" }],
  }), ["帮我规划一下"]);

  assert.equal(result.applied.length, 0);
  assert.deepEqual(result.dna.interests, {});
  assert.deepEqual(result.dna.behavior, {});
  assert.equal(result.dna.defaults.pace, undefined);
  // summary 是对已采纳内容的复述，一条都没采纳就不该出现
  assert.equal(result.dna.summary, "");
});

test("硬约束按并集合并，不覆盖此前说过的", () => {
  const first = mergeDNA(emptyDNA(NOW), patch({
    constraints: { avoidModes: ["flight"] },
    evidence: [{ field: "constraints.avoidModes", quote: "我不坐飞机" }],
  }), ["我不坐飞机"]);
  assert.deepEqual(first.dna.constraints.avoidModes, ["flight"]);

  const second = mergeDNA(first.dna, patch({
    constraints: { avoidModes: ["bus"] },
    evidence: [{ field: "constraints.avoidModes", quote: "长途大巴也受不了" }],
  }), ["长途大巴也受不了"]);
  // 第二轮只说了大巴，不代表可以坐飞机了
  assert.deepEqual(second.dna.constraints.avoidModes, ["flight", "bus"]);
});

test("同一字段再次提到时以最新一次为准，出处一并更新", () => {
  const first = mergeDNA(emptyDNA(NOW), patch({
    interests: { 自然: 0.4 },
    evidence: [{ field: "interests.自然", quote: "自然风光还行吧" }],
  }), ["自然风光还行吧"]);

  const second = mergeDNA(first.dna, patch({
    interests: { 自然: 0.95 },
    evidence: [{ field: "interests.自然", quote: "其实我最想看的是雪山" }],
  }), ["其实我最想看的是雪山"]);

  assert.equal(second.dna.interests["自然"], 0.95);
  const ev = second.dna.evidence.filter((e) => e.field === "interests.自然");
  assert.equal(ev.length, 1, "同一字段只保留一条出处");
  assert.equal(ev[0].quote, "其实我最想看的是雪山");
});

test("对话中的本次行程信息会成为表单预填，且每项都需要原话出处", () => {
  const said = ["我从上海出发，国庆去杭州临安，一家三口，预算六千"];
  const result = mergeDNA(emptyDNA(NOW), patch({
    defaults: { groupType: "family" },
    tripDraft: {
      originCity: "上海",
      destinations: ["临安区"],
      startDate: "2026-10-01",
      budgetYuan: 6000,
      travelers: { count: 3, adults: 2, children: 1, elderly: 0 },
      returnCity: "北京",
    },
    evidence: [
      { field: "defaults.groupType", quote: "一家三口" },
      { field: "tripDraft.originCity", quote: "从上海出发" },
      { field: "tripDraft.destinations", quote: "去杭州临安" },
      { field: "tripDraft.startDate", quote: "国庆" },
      { field: "tripDraft.budgetYuan", quote: "预算六千" },
      { field: "tripDraft.travelers", quote: "一家三口" },
      { field: "tripDraft.returnCity", quote: "从北京返回" },
    ],
  }), said);

  assert.equal(result.dna.defaults.groupType, "family");
  assert.equal(result.dna.tripDraft.originCity, "上海");
  assert.deepEqual(result.dna.tripDraft.destinations, ["临安区"]);
  assert.equal(result.dna.tripDraft.startDate, "2026-10-01");
  assert.equal(result.dna.tripDraft.budgetYuan, 6000);
  assert.deepEqual(result.dna.tripDraft.travelers, {
    count: 3, adults: 2, children: 1, elderly: 0,
  });
  assert.equal(result.dna.tripDraft.returnCity, undefined, "没有原话的信息不能自动填入");
});

test("出处列表有上限，不会随对话无限膨胀", () => {
  let dna = emptyDNA(NOW);
  for (let i = 0; i < 60; i++) {
    const quote = `第${i}次说我喜欢城市${i}`;
    dna = mergeDNA(dna, patch({
      constraints: { mustVisit: [`城市${i}`] },
      evidence: [{ field: "constraints.mustVisit", quote }],
    }), [quote]).dna;
  }
  assert.ok(dna.evidence.length <= 40, `出处应被截断，实际 ${dna.evidence.length}`);
  assert.ok(dna.constraints.mustVisit.length <= 10, "必去清单也要有上限");
});

test("patch 里的权重必须落在 0–1，越界直接被 schema 拒绝", () => {
  assert.throws(() => zDNAPatch.parse({ interests: { 历史: 1.5 }, evidence: [] }));
  assert.throws(() => zDNAPatch.parse({ behavior: { comfortNeed: -1 }, evidence: [] }));
});

// ── 派生 ──

test("interestsToTags 按权重降序，且过滤掉低于阈值的", () => {
  const tags = interestsToTags({ 历史: 0.9, 美食: 0.6, 购物: 0.2, 未知标签: 1 });
  assert.deepEqual(tags, ["历史", "美食"]);
  // 表单里没有的标签不该冒出来
  assert.equal(tags.includes("未知标签"), false);
});

test("isDNAEmpty 只在真的什么都没有时为真", () => {
  assert.equal(isDNAEmpty(emptyDNA(NOW)), true);
  const withConstraint = mergeDNA(emptyDNA(NOW), patch({
    constraints: { avoidModes: ["flight"] },
    evidence: [{ field: "constraints.avoidModes", quote: "我不坐飞机" }],
  }), ["我不坐飞机"]).dna;
  assert.equal(isDNAEmpty(withConstraint), false);
  const withTripDraft = mergeDNA(emptyDNA(NOW), patch({
    tripDraft: { destinations: ["杭州"] },
    evidence: [{ field: "tripDraft.destinations", quote: "这次去杭州" }],
  }), ["这次去杭州"]).dna;
  assert.equal(isDNAEmpty(withTripDraft), false);
});

test("updatedAt 随合并推进", () => {
  const before = emptyDNA("2020-01-01T00:00:00.000Z");
  const after = mergeDNA(before, patch({
    interests: { 美食: 0.8 },
    evidence: [{ field: "interests.美食", quote: "我是个吃货" }],
  }), ["我是个吃货"]).dna;
  assert.ok(after.updatedAt > before.updatedAt);
  assert.ok(after.updatedAt <= nowIso());
});
