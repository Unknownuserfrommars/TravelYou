import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalJson } from "@/lib/quote";
import { addDays, daysBetween } from "@/lib/types/trip";

test("canonicalJson：键序不同的等价对象产生相同结果", () => {
  const a = { b: 1, a: { d: [3, 1], c: "x" } };
  const b = { a: { c: "x", d: [3, 1] }, b: 1 };
  assert.equal(canonicalJson(a), canonicalJson(b));
});

test("canonicalJson：数组保序，顺序不同即不同", () => {
  assert.notEqual(canonicalJson({ x: [1, 2] }), canonicalJson({ x: [2, 1] }));
});

test("canonicalJson：undefined 字段被忽略", () => {
  assert.equal(canonicalJson({ a: 1, b: undefined }), canonicalJson({ a: 1 }));
});

test("daysBetween 含首尾两端", () => {
  assert.equal(daysBetween("2026-10-01", "2026-10-01"), 1);
  assert.equal(daysBetween("2026-10-01", "2026-10-03"), 3);
  assert.equal(daysBetween("2026-10-01", "2026-10-30"), 30);
});

test("addDays 跨月正确", () => {
  assert.equal(addDays("2026-10-30", 3), "2026-11-02");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});
