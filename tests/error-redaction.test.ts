import assert from "node:assert/strict";
import { test } from "node:test";
import { ERRORS, redactDetail } from "@/lib/errors";

/**
 * 失败原因要落库，落库就等于给密钥开了一条新的泄漏通道。
 *
 * ★ 这一组断言守的是一个双向要求，两边都不能塌：
 *   抹不干净 → 密钥被抄进数据库、再经管理台接口发出去；
 *   抹过头   → 只剩 `amap: ***`，等于没记，白加一列。
 */

const AMAP = "3e9ecafakekey0000000000000000abc";
const DEEPSEEK = "sk-faketestkey000000000000000000000";

test("★★ 高德把 key 放在 query string 里 —— 带 URL 的报错必须抹掉它", () => {
  process.env.AMAP_WEB_SERVICE_KEY = AMAP;
  const raw = `fetch failed: https://restapi.amap.com/v3/place/text?keywords=x&key=${AMAP}`;
  const out = redactDetail(raw)!;
  assert.ok(!out.includes(AMAP), "原始 key 不能出现在落库文本里");
});

test("★★ 即使参数名没匹配上，真实的密钥值本身也要被抹掉", () => {
  process.env.DEEPSEEK_API_KEY = DEEPSEEK;
  // SDK 的报错不一定长成 key=xxx 的样子，兜底必须靠比对真实值
  const out = redactDetail(`Incorrect API key provided: ${DEEPSEEK}. Check your key.`)!;
  assert.ok(!out.includes(DEEPSEEK));
  assert.ok(out.includes("«DEEPSEEK_API_KEY»"), "要留下「这里原本是哪个变量」的线索");
});

test("★ 不能抹过头：最关键的诊断串必须原样保留", () => {
  process.env.AMAP_WEB_SERVICE_KEY = AMAP;
  // 28 个字符，按「长串即密钥」的启发式会被误伤 —— 而它正是限流的证据
  assert.equal(redactDetail("amap: CUQPS_HAS_EXCEEDED_THE_LIMIT"), "amap: CUQPS_HAS_EXCEEDED_THE_LIMIT");
  assert.equal(redactDetail("amap: INVALID_USER_IP"), "amap: INVALID_USER_IP");
  assert.equal(redactDetail("DEEPSEEK_API_KEY missing"), "DEEPSEEK_API_KEY missing");
});

test("空值返回 null，长文本截断", () => {
  assert.equal(redactDetail(undefined), null);
  assert.equal(redactDetail(""), null);
  assert.equal(redactDetail("x".repeat(500))!.length, 200);
});

test("★ 缺配置和上游抖动必须是两个码 —— 只有能自愈的才配说「稍后重试」", () => {
  assert.ok(ERRORS["E-PROVIDER-001"].message.includes("稍后重试"));
  assert.ok(!ERRORS["E-PROVIDER-002"].message.includes("稍后重试"),
    "缺 Key 时让用户重试是假话，重试一百次也不会好");
  // 两者都要退费：用户没拿到东西
  assert.equal(ERRORS["E-PROVIDER-001"].refund, true);
  assert.equal(ERRORS["E-PROVIDER-002"].refund, true);
});
