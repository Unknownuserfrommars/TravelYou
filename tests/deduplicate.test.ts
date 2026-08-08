import assert from "node:assert/strict";
import { test } from "node:test";
import { removeDuplicateActivities, repairDuplicateActivities } from "@/lib/pipeline/deduplicate";
import type { VerifiedPlace } from "@/lib/providers/place";
import type { DayPlan } from "@/lib/types/trip";

function activity(poiId: string, name: string, startTime: string) {
  return {
    order: 1,
    poiId,
    name,
    category: "历史",
    location: { lng: 0, lat: 0 },
    address: "",
    amapUri: "",
    startTime,
    durationMinutes: 120,
    ticketCents: 0,
    suitableFor: [],
    reason: "模型建议",
  };
}

function day(dayIndex: number, activities: DayPlan["activities"]): DayPlan {
  return {
    dayIndex,
    date: `2026-10-0${dayIndex}`,
    cityName: "北京",
    theme: null,
    activities,
    transits: [],
    dailyTotalMinutes: 0,
    dailyCostCents: 0,
    notes: [],
  };
}

const replacement: VerifiedPlace = {
  poiId: "poi-new",
  name: "景山公园",
  category: "自然",
  tags: ["自然", "摄影"],
  location: { lng: 116.396, lat: 39.925 },
  address: "北京市西城区景山西街",
  ticketCents: 200,
  suggestedMinutes: 90,
};

test("重复 POI 会被同城未使用的可靠候选直接替换", () => {
  const days = [
    day(1, [activity("poi-old", "故宫", "09:00")]),
    day(2, [activity("poi-old", "故宫", "10:00")]),
  ];
  const result = repairDuplicateActivities(days, new Map([
    ["北京", [replacement]],
  ]));

  assert.deepEqual(result, { replaced: 1, removed: 0 });
  assert.equal(days[1].activities[0].poiId, "poi-new");
  assert.equal(days[1].activities[0].name, "景山公园");
  assert.equal(days[1].activities[0].startTime, "10:00");
  assert.match(days[1].notes[0], /自动将重复景点/);
});

test("没有可靠候选时校验层直接移除重复项，而不是只报告问题", () => {
  const days = [
    day(1, [activity("poi-old", "故宫", "09:00")]),
    day(2, [activity("poi-old", "故宫", "10:00")]),
  ];
  const removed = removeDuplicateActivities(days);

  assert.equal(removed, 1);
  assert.equal(days[1].activities.length, 0);
  assert.match(days[1].notes[0], /自动移除重复安排/);
});
