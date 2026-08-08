import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MINUTES_PER_DAY, absoluteMinutes, activityWindow, arrivalDayOffset,
  clockMinutes, crossesMidnight, formatClock, formatDuration, shiftClock, windowMinutes,
} from "@/lib/time";

test("formatDuration 按小时和分钟显示时长", () => {
  assert.equal(formatDuration(51), "51分钟");
  assert.equal(formatDuration(60), "1小时0分钟");
  assert.equal(formatDuration(1126), "18小时46分钟");
});

test("clockMinutes / formatClock 往返一致", () => {
  for (const t of ["00:00", "07:05", "12:30", "19:30", "23:59"]) {
    assert.equal(formatClock(clockMinutes(t)), t);
  }
});

test("formatClock 对超出一天与负数都折回", () => {
  assert.equal(formatClock(MINUTES_PER_DAY), "00:00");
  assert.equal(formatClock(MINUTES_PER_DAY + 90), "01:30");
  assert.equal(formatClock(-60), "23:00");
  assert.equal(formatClock(-MINUTES_PER_DAY - 30), "23:30");
});

test("★ 夕发朝至：到达日按真实时长推算，不靠两个时刻相减", () => {
  // K1234 19:30 发车，11 小时 50 分后 07:20 到
  const depart = "19:30";
  const duration = 11 * 60 + 50;
  assert.equal(arrivalDayOffset(depart, duration), 1);
  assert.equal(crossesMidnight(depart, duration), true);
  assert.equal(formatClock(clockMinutes(depart) + duration), "07:20");

  // 若直接拿 "07:20" 减 "19:30" 会得到负数——这正是要避免的写法
  assert.ok(clockMinutes("07:20") < clockMinutes(depart));
});

test("白天车次不跨天", () => {
  assert.equal(arrivalDayOffset("07:00", 277), 0);
  assert.equal(crossesMidnight("07:00", 277), false);
});

test("超过 24 小时的车次跨两天", () => {
  // 10:00 出发 + 40 小时 = 第 2 天 02:00
  assert.equal(arrivalDayOffset("10:00", 40 * 60), 2);
  assert.equal(arrivalDayOffset("10:00", 50 * 60), 2);
  // 10:00 + 20 小时 = 次日 06:00
  assert.equal(arrivalDayOffset("10:00", 20 * 60), 1);
});

test("absoluteMinutes 计入天偏移", () => {
  assert.equal(absoluteMinutes("07:20", 0), 440);
  assert.equal(absoluteMinutes("07:20", 1), 440 + MINUTES_PER_DAY);
});

test("★ shiftClock 不夹断，如实给出跨天", () => {
  // 06:05 起飞减 180 分钟机场缓冲 = 前一天 03:05
  const back = shiftClock("06:05", -180);
  assert.equal(back.time, "03:05");
  assert.equal(back.dayOffset, 0, "06:05 减 3 小时仍在当天");

  const earlier = shiftClock("01:00", -180);
  assert.equal(earlier.time, "22:00");
  assert.equal(earlier.dayOffset, -1, "跨到前一天");

  const later = shiftClock("23:00", 180);
  assert.equal(later.time, "02:00");
  assert.equal(later.dayOffset, 1);
});

test("到达当天的活动窗：到站 + 缓冲之后才能开始", () => {
  const w = activityWindow({ arriveTime: "11:37", arrivalBufferMinutes: 60 });
  assert.equal(w.earliestMinutes, clockMinutes("12:37"));
  assert.equal(w.latestMinutes, MINUTES_PER_DAY);
});

test("返程当天的活动窗：发车 − 缓冲之前必须结束", () => {
  const w = activityWindow({ departTime: "17:15", departureBufferMinutes: 180 });
  assert.equal(w.latestMinutes, clockMinutes("14:15"));
});

test("★ 同一天既到达又出发时两个约束都生效", () => {
  const w = activityWindow({
    arriveTime: "11:35", arrivalBufferMinutes: 60,
    departTime: "16:45", departureBufferMinutes: 90,
  });
  assert.equal(w.earliestMinutes, clockMinutes("12:35"));
  assert.equal(w.latestMinutes, clockMinutes("15:15"));
  assert.equal(windowMinutes(w), 160);
});

test("★ 前一天夜里出发、当天早上到达 → 当天几乎全天可用", () => {
  // 卧铺 07:20 到达，dayOffset = 1，对「到达那天」而言是当天早上
  const w = activityWindow({
    arriveTime: "07:20", arriveDayOffset: 0, arrivalBufferMinutes: 60,
  });
  assert.equal(w.earliestMinutes, clockMinutes("08:20"));
  // 08:20 到 22:00 之间还有 13 小时多
  assert.ok(windowMinutes(w) > 700, `应当剩下大半天，实际 ${windowMinutes(w)}`);
});

test("★ 凌晨的窗口不算可用时间", () => {
  // 06:05 起飞减 180 分钟缓冲 → 窗口 00:00–03:05。
  // 按整天算会得出「还有 185 分钟」，但凌晨三点没人去景点。
  const w = activityWindow({ departTime: "06:05", departureBufferMinutes: 180 });
  assert.equal(w.latestMinutes, clockMinutes("03:05"));
  assert.ok(windowMinutes(w) <= 0, `窗口应为空，实际 ${windowMinutes(w)}`);
});

test("非法时刻直接抛错，不静默变成 NaN", () => {
  assert.throws(() => clockMinutes("abc"));
  assert.throws(() => clockMinutes(""));
});
