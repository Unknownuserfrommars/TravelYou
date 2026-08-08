/**
 * 体验发现探针：挖一批体验出来肉眼看合不合理。
 *
 * ★ 同时做一件正事：把每条产出丢回 `zExperience` 校验。
 *   seed 源存在的意义就是**证伪 schema** —— 如果 window/modality
 *   表达不了非铁路领域，这里就应该炸。
 *
 *   node --import ./tests/register.mjs scripts/experience-probe.mjs [城市...]
 */
import { readFileSync } from "node:fs";

for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const i = line.indexOf("=");
  if (i > 0 && !line.trimStart().startsWith("#")) {
    process.env[line.slice(0, i).trim()] ||= line.slice(i + 1).trim();
  }
}

const { discoverExperiences } = await import("@/lib/experience/sources");
const { zExperience } = await import("@/lib/experience/types");
const { getPlaceProvider } = await import("@/lib/providers/place");

const cityNames = process.argv.slice(2).length ? process.argv.slice(2) : ["北京", "上海"];
const date = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date(Date.now() + 5 * 86_400_000));

const provider = getPlaceProvider();
const routeAnchors = [];
for (const name of cityNames) {
  const loc = await provider.geocodeCity(name);
  routeAnchors.push({ name: loc.name, location: loc.location });
}

console.log(`路线锚点：${cityNames.join(" → ")}    日期 ${date}\n`);

const { experiences, ranSources } = await discoverExperiences({
  routeAnchors, date, limit: 40,
});

console.log(`跑了的源：${ranSources.join(", ") || "(无)"}`);
console.log(`产出 ${experiences.length} 条体验\n`);

// ── schema 校验：seed 源的全部意义就在这一步 ──
let invalid = 0;
for (const e of experiences) {
  const parsed = zExperience.safeParse(e);
  if (!parsed.success) {
    invalid++;
    console.log(`✗ schema 不通过 ${e.id}: ${parsed.error.issues[0]?.path.join(".")} — ${parsed.error.issues[0]?.message}`);
  }
}
console.log(invalid === 0
  ? `✓ ${experiences.length} 条全部通过 zExperience 校验`
  : `✗ ${invalid} 条未通过`);

// ── 按领域看看长什么样 ──
const byDomain = new Map();
for (const e of experiences) {
  if (!byDomain.has(e.domain)) byDomain.set(e.domain, []);
  byDomain.get(e.domain).push(e);
}

const win = (w) => {
  switch (w.kind) {
    case "always": return "随时";
    case "daily": return `每天 ${w.from}-${w.to}`;
    case "seasonal": return `${w.months.join("/")}月`;
    case "dated": return `限定 ${w.dates.join(",")}`;
    case "ending": return `★ ${w.endsAt} 后消失`;
  }
};

for (const [domain, list] of byDomain) {
  console.log(`\n${"─".repeat(72)}\n【${domain}】${list.length} 条`);
  for (const e of list.slice(0, 6)) {
    const v = e.value;
    console.log(`\n  ${e.title}`);
    console.log(`    Value ${String(v.score).padStart(3)}  `
      + `稀缺 ${v.rarity.toFixed(2)} 独特 ${v.uniqueness.toFixed(2)} `
      + `季节 ${v.seasonality.toFixed(2)} 时限 ${v.timeScarcity.toFixed(2)}`);
    console.log(`    时间窗：${win(e.window)}`);
    console.log(`    方式：${e.modality}`);
    console.log(`    来源：${e.trust.source}（可信度 ${e.trust.confidence}，`
      + `${e.trust.sponsored ? "★赞助内容" : "非赞助"}）`);
    const facts = Object.entries(e.facts).slice(0, 6)
      .map(([k, val]) => `${k}=${val}`).join("  ");
    if (facts) console.log(`    事实：${facts}`);
  }
}

// ── 披露完整性：计划里定死的门槛之一 ──
const missingDisclosure = experiences.filter(
  (e) => typeof e.trust.sponsored !== "boolean" || !e.trust.source,
);
console.log(`\n${"─".repeat(72)}`);
console.log(missingDisclosure.length === 0
  ? "✓ 披露完整性 100%（sponsored 与 source 全部有值）"
  : `✗ ${missingDisclosure.length} 条缺少披露字段`);

process.exit(invalid === 0 && missingDisclosure.length === 0 ? 0 : 1);
