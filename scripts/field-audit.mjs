/**
 * 只读探针：查清 12306 与高德**实际**返回什么字段。
 *
 * ★ 目的是给 Experience.facts 定字段，所以必须看**原始 payload**，
 *   而不是看我们现有 parser 保留下来的那几个 —— 现有 parser 是为「买票」写的，
 *   为「体验」需要的字段很可能就在被丢掉的那部分里。
 *
 *   node --import ./tests/register.mjs scripts/field-audit.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const i = line.indexOf("=");
  if (i > 0 && !line.trimStart().startsWith("#")) {
    process.env[line.slice(0, i).trim()] ||= line.slice(i + 1).trim();
  }
}

const OUT = "scripts/.audit";
mkdirSync(OUT, { recursive: true });

const date = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date(Date.now() + 5 * 86_400_000));

// ─────────────────────────────────────────────
// 1. 12306 原始行：一行到底有多少个字段，哪些我们没用
// ─────────────────────────────────────────────
console.log("═".repeat(70));
console.log(`12306 原始行审计（${date}）`);
console.log("═".repeat(70));

const { searchDirectTrains } = await import("@/lib/providers/train/12306");

// 先用现有 parser 看看车次种类分布
for (const [a, b] of [["北京", "上海"], ["北京", "乌鲁木齐"]]) {
  const trains = await searchDirectTrains({ date, fromCity: a, toCity: b, limit: 200 });
  const byPrefix = new Map();
  for (const t of trains) {
    // 车次号前缀 = 车型：G/D/C 高铁动车，Z 直达，T 特快，K 快速，纯数字 普快(绿皮)
    const prefix = /^[A-Z]/.test(t.trainNumber) ? t.trainNumber[0] : "数字";
    if (!byPrefix.has(prefix)) byPrefix.set(prefix, []);
    byPrefix.get(prefix).push(t);
  }
  console.log(`\n${a} → ${b}：共 ${trains.length} 趟`);
  for (const [prefix, list] of [...byPrefix].sort()) {
    const sample = list[0];
    const hours = (sample.durationMinutes / 60).toFixed(1);
    const seats = sample.fares.map((f) => f.seatName).join("/");
    console.log(`  ${prefix.padEnd(4)} ×${String(list.length).padStart(3)}`
      + `  例 ${sample.trainNumber.padEnd(7)} ${sample.departTime}-${sample.arriveTime}`
      + ` ${hours.padStart(5)}h  席别: ${seats}`);
  }
}

// ─────────────────────────────────────────────
// 2. 高德 POI extensions=all 的完整 payload
// ─────────────────────────────────────────────
console.log(`\n${"═".repeat(70)}`);
console.log("高德 POI extensions=all 原始字段审计");
console.log("═".repeat(70));

const key = process.env.AMAP_WEB_SERVICE_KEY;
if (!key) {
  console.log("未配置 AMAP_WEB_SERVICE_KEY，跳过");
} else {
  const params = new URLSearchParams({
    key, keywords: "早市", types: "", city: "110000", citylimit: "true",
    offset: "5", page: "1", extensions: "all",
  });
  const res = await fetch(`https://restapi.amap.com/v3/place/text?${params}`);
  const json = await res.json();
  const pois = json.pois ?? [];
  console.log(`返回 ${pois.length} 条`);

  if (pois.length) {
    // 把所有出现过的键收集起来，并标出非空的
    const allKeys = new Map();
    for (const poi of pois) {
      for (const [k, v] of Object.entries(poi)) {
        const empty = v === "" || v === "[]" || v == null
          || (Array.isArray(v) && v.length === 0);
        const cur = allKeys.get(k) ?? { nonEmpty: 0, sample: null };
        if (!empty) { cur.nonEmpty++; cur.sample ??= v; }
        allKeys.set(k, cur);
      }
    }
    console.log("\n字段（★ = 我们当前已用）：");
    const used = new Set(["id", "name", "type", "location", "address", "parent"]);
    for (const [k, { nonEmpty, sample }] of [...allKeys].sort((x, y) => y[1].nonEmpty - x[1].nonEmpty)) {
      const mark = used.has(k) ? "★" : " ";
      const s = sample == null ? "" : JSON.stringify(sample).slice(0, 60);
      console.log(`  ${mark} ${k.padEnd(20)} 非空 ${nonEmpty}/${pois.length}  ${s}`);
    }
    writeFileSync(`${OUT}/amap-poi-raw.json`, JSON.stringify(pois, null, 2), "utf8");
    console.log(`\n完整 payload 已落盘 → ${OUT}/amap-poi-raw.json`);
  }
}

console.log("\n关注点：营业时间(opentime)、评分/热度(biz_ext)、室内、无障碍 —— 有没有？覆盖率多少？");
process.exit(0);
