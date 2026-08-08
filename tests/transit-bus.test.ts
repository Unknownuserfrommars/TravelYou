import assert from "node:assert/strict";
import { test } from "node:test";
import { parseBusClock, parseTimedesc } from "@/lib/providers/transit/amap-bus";

/**
 * 公交/地铁时刻的解析。
 *
 * 这一层唯一不能犯的错是：**把「不知道」说成「没问题」**。
 * 末班车信息拿不到时必须如实返回 null，让上层报 unknown ——
 * 而不是默默当成「赶得上」，那会把人扔在末班车之后。
 */

/** 高德真实返回的形状（杭州地铁 2 号线，已 URL 编码）。 */
const METRO_TIMEDESC = encodeURIComponent(JSON.stringify({
  rule_group: [
    {
      date: { day_type: ["weekend"], day_week: ["6", "7"] },
      time_group: [
        { start_time: "06:04:00", end_time: "07:00:00", interval_time: "00:06:00" },
        { start_time: "07:00:00", end_time: "22:00:00", interval_time: "00:05:00" },
        { start_time: "22:00:00", end_time: "23:02:00", interval_time: "00:06:00" },
      ],
    },
    {
      date: { day_type: ["weekday"] },
      time_group: [
        { start_time: "06:00:00", end_time: "23:30:00", interval_time: "00:04:00" },
      ],
    },
  ],
}));

// 2026-09-05 是周六，2026-09-07 是周一
const SATURDAY = "2026-09-05";
const MONDAY = "2026-09-07";

test("公交的 start_time/end_time 是 HHMM 四位数", () => {
  assert.equal(parseBusClock("0500"), "05:00");
  assert.equal(parseBusClock("2150"), "21:50");
});

test("★ 格式不对就返回 null，绝不猜一个时间出来", () => {
  assert.equal(parseBusClock(""), null);
  assert.equal(parseBusClock("500"), null);
  assert.equal(parseBusClock("2560"), null, "25 点 60 分是脏数据");
  assert.equal(parseBusClock(undefined), null);
});

test("★ 地铁只给 timedesc —— 解出末班车才算覆盖了地铁城市", () => {
  const weekend = parseTimedesc(METRO_TIMEDESC, SATURDAY);
  assert.equal(weekend.first, "06:04");
  assert.equal(weekend.last, "23:02");
  assert.equal(weekend.headway, 6, "取覆盖到最晚的那一档间隔");
});

test("★ 工作日和周末的末班车不一样，必须按日期挑对那一组", () => {
  const weekday = parseTimedesc(METRO_TIMEDESC, MONDAY);
  assert.equal(weekday.last, "23:30");
  assert.notEqual(weekday.last, parseTimedesc(METRO_TIMEDESC, SATURDAY).last,
    "挑错组会让人按周末时刻去赶工作日的末班车");
});

test("timedesc 解不开时返回全 null，而不是抛错或瞎猜", () => {
  for (const bad of ["", "not-json", "%7Bbroken", undefined, null]) {
    const r = parseTimedesc(bad, MONDAY);
    assert.deepEqual(r, { first: null, last: null, headway: null });
  }
});

test("timedesc 里没有匹配的 day_type 时退回第一组，而不是放弃", () => {
  const onlyWeekend = encodeURIComponent(JSON.stringify({
    rule_group: [{
      date: { day_type: ["weekend"] },
      time_group: [{ start_time: "07:00:00", end_time: "21:00:00", interval_time: "00:10:00" }],
    }],
  }));
  assert.equal(parseTimedesc(onlyWeekend, MONDAY).last, "21:00");
});

test("地铁写 24:30 表示次日凌晨，要能收下；但 30 点以上算脏数据", () => {
  const past = (end: string) => encodeURIComponent(JSON.stringify({
    rule_group: [{
      date: { day_type: ["weekday"] },
      time_group: [{ start_time: "06:00:00", end_time: end, interval_time: "00:05:00" }],
    }],
  }));
  assert.equal(parseTimedesc(past("24:30:00"), MONDAY).last, "24:30");
  assert.equal(parseTimedesc(past("99:00:00"), MONDAY).last, null);
});

// ── 末班车进 teaser ──

test("★ 末班车属于 Minimum Necessary Reveal —— 不透露去哪，却决定人会不会被扔在路上", async () => {
  const { renderTeaser, findLeak } = await import("@/lib/mystery/teaser");
  const teaser = renderTeaser({
    leaveBy: "19:00", durationMinutes: 150, walkingMeters: 800,
    outdoor: true, costCents: 0, emptyStomach: false,
    transitInvolved: true, intensity: "low", revealsDayBefore: false,
    lastBusAt: "22:15",
  });
  assert.ok(teaser.includes("末班车 22:15"));
  assert.equal(findLeak(teaser, { name: "某个古镇", address: "某某路" }), null);
});

test("★ 查不到末班车时那一行整个不出现 —— 不能让人以为「没写就是没问题」", async () => {
  const { renderTeaser } = await import("@/lib/mystery/teaser");
  for (const lastBusAt of [null, undefined]) {
    const teaser = renderTeaser({
      leaveBy: "19:00", durationMinutes: 150, walkingMeters: null,
      outdoor: null, costCents: 0, emptyStomach: false,
      transitInvolved: true, intensity: "low", revealsDayBefore: false,
      lastBusAt,
    });
    assert.equal(teaser.includes("末班车"), false);
  }
});

// ── 只在有风险的日子上花配额 ──

test("★ 白天就结束的行程不查末班车 —— 高德有 QPS 限制，别浪费", async () => {
  const { hasLastBusRisk, dayEndsAt } = await import("@/lib/pipeline/last-bus");
  assert.equal(hasLastBusRisk("15:30"), false);
  assert.equal(hasLastBusRisk("19:59"), false);
  assert.equal(hasLastBusRisk("20:00"), true);
  assert.equal(hasLastBusRisk("22:40"), true);
  assert.equal(hasLastBusRisk(null), false);

  const day = {
    dayIndex: 1, date: "2026-09-01", cityName: "杭州", theme: null,
    activities: [
      { order: 1, startTime: "09:00", durationMinutes: 60 },
      { order: 2, startTime: "20:30", durationMinutes: 130 },
    ],
    transits: [], dailyTotalMinutes: 0,
  } as never;
  assert.equal(dayEndsAt(day), "22:40", "结束时刻 = 最后一项开始 + 时长");
});

test("★ 「不知道」和「赶不上」必须说成两句不同的话", async () => {
  const { lastBusMessage } = await import("@/lib/pipeline/last-bus");
  const unknown = lastBusMessage({
    dayIndex: 2, endsAt: "22:40",
    check: { earliestLastTime: null, lineName: null, missed: false, unknown: true },
  });
  const missed = lastBusMessage({
    dayIndex: 2, endsAt: "22:40",
    check: { earliestLastTime: "22:15", lineName: "88路", missed: true, unknown: false },
  });
  const fine = lastBusMessage({
    dayIndex: 2, endsAt: "20:10",
    check: { earliestLastTime: "23:00", lineName: "地铁1号线", missed: false, unknown: false },
  });

  assert.ok(unknown?.includes("没查到"), "不知道就说不知道");
  assert.ok(missed?.includes("22:15") && missed.includes("打车"));
  assert.equal(fine, null, "赶得上就别打扰用户");
});
