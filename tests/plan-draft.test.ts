import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isQuoteUsable,
  parsePlanDraft,
  serializePlanDraft,
  type PlanDraftData,
} from "@/lib/plan-draft";

const NOW = new Date("2026-08-08T12:00:00.000Z");

function data(): PlanDraftData {
  return {
    form: {
      originCity: "上海",
      returnCity: "杭州",
      originSelection: { cityName: "上海", cityCode: "310000", areaName: "浦东新区", areaCode: "310115" },
      returnSelection: { cityName: "杭州", cityCode: "330100", areaName: "临安区", areaCode: "330112" },
      startDate: "2026-09-01",
      endDate: "2026-09-05",
      cities: [
        { cityName: "苏州", cityCode: "320500", areaName: "姑苏区", areaCode: "320508" },
      ],
      groupType: "family",
      friendsCount: 3,
      adults: 2,
      children: 1,
      elderly: 1,
      budgetKnown: true,
      budgetYuan: 8800,
      interests: ["历史", "美食"],
      pace: "relaxed",
      budgetMode: "comfortable",
      special: "保留午休时间",
      allowNearbyCityExpansion: true,
      planId: "premium",
    },
    runtime: {
      suggestion: {
        suggestedOrder: ["苏州"], savedMinutes: 0, changed: false, estimated: false,
      },
      quote: {
        quoteId: "quote-1",
        quotedCredits: 800,
        tripDays: 5,
        expiresAt: "2026-08-08T12:10:00.000Z",
        available: 5000,
        sufficient: true,
      },
      jobId: "job-1",
      progress: { stageLabel: "正在规划路线", progress: 42 },
    },
  };
}

test("规划草稿往返保留表单、报价和生成任务", () => {
  const restored = parsePlanDraft(serializePlanDraft(data(), NOW));

  assert.ok(restored);
  assert.deepEqual(restored.form, data().form);
  assert.deepEqual(restored.runtime, data().runtime);
  assert.equal(restored.savedAt, NOW.toISOString());
});

test("损坏或版本不兼容的草稿不会灌回页面", () => {
  assert.equal(parsePlanDraft("not-json"), null);
  assert.equal(parsePlanDraft(JSON.stringify({ version: 99 })), null);
});

test("仅恢复尚未过期的报价", () => {
  const quote = data().runtime.quote;
  assert.equal(isQuoteUsable(quote, new Date("2026-08-08T12:09:59.000Z")), true);
  assert.equal(isQuoteUsable(quote, new Date("2026-08-08T12:10:00.000Z")), false);
  assert.equal(isQuoteUsable(null, NOW), false);
});
