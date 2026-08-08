/**
 * 先行指标：同一批体验，两份反差极大的画像，分数必须真的分开。
 *
 * ★ 计划里定死的门槛：同一体验对「铁道迷」与「亲子家庭」的 Personal Fit
 *   差 **> 50 分**。分不开就说明个性化只是说说而已，这个产品不成立。
 *
 *   node --import ./tests/register.mjs scripts/fit-compare.mjs [城市...]
 */
import { readFileSync } from "node:fs";

for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const i = line.indexOf("=");
  if (i > 0 && !line.trimStart().startsWith("#")) {
    process.env[line.slice(0, i).trim()] ||= line.slice(i + 1).trim();
  }
}

const { discoverExperiences } = await import("@/lib/experience/sources");
const { rankForUser } = await import("@/lib/experience/fit");
const { emptyDNA } = await import("@/lib/profile/dna");
const { getPlaceProvider } = await import("@/lib/providers/place");

const now = new Date().toISOString();

/** 铁道迷：为一趟绿皮车愿意绕 400 公里。 */
const railfan = {
  ...emptyDNA(now),
  domains: { rail: 0.95, photo: 0.6 },
  obsession: { rarityPreference: 0.9, intensity: 0.9, maxDetourMeters: 400_000 },
  experienced: [{ ref: "青藏铁路", at: now }],
  evidence: [
    { field: "domains.rail", quote: "我是个铁道迷，为了坐一趟车可以专门安排行程", at: now },
    { field: "obsession.rarityPreference", quote: "越是别人不坐的车我越想坐", at: now },
  ],
  summary: "铁道迷，偏好稀有车型",
};

/** 亲子家庭：不想折腾，绕远超过 50 公里就算了。 */
const family = {
  ...emptyDNA(now),
  domains: { food: 0.7, outdoor: 0.5, rail: 0.05 },
  obsession: { rarityPreference: 0.1, intensity: 0.3, maxDetourMeters: 50_000 },
  experienced: [{ ref: "迪士尼", at: now }],
  evidence: [
    { field: "domains.food", quote: "带孩子出去主要是想吃点当地的东西", at: now },
    { field: "obsession.rarityPreference", quote: "别太折腾就行，热门一点没关系", at: now },
  ],
  summary: "亲子家庭，怕折腾",
};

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

const { experiences } = await discoverExperiences({ routeAnchors, date, limit: 40 });
console.log(`路线 ${cityNames.join(" → ")}    候选 ${experiences.length} 条\n`);

const ctx = { routeAnchors, pool: experiences };
const a = rankForUser(experiences, railfan, ctx);
const b = rankForUser(experiences, family, ctx);
const bById = new Map(b.map((r) => [r.experience.id, r]));

console.log("体验".padEnd(42) + "Value  铁道迷Fit  亲子Fit   差   铁道迷最终  亲子最终");
console.log("─".repeat(100));

let maxSpread = 0;
const spreads = [];
for (const r of a) {
  const other = bById.get(r.experience.id);
  const spread = Math.abs(r.fit.score - other.fit.score);
  spreads.push(spread);
  maxSpread = Math.max(maxSpread, spread);
  const title = r.experience.title.slice(0, 40);
  console.log(
    title.padEnd(42)
    + String(r.experience.value.score).padStart(4)
    + String(r.fit.score).padStart(10)
    + String(other.fit.score).padStart(9)
    + String(spread).padStart(6)
    + String(r.finalScore).padStart(11)
    + String(other.finalScore).padStart(10),
  );
}

console.log(`\n最大分离度 ${maxSpread} 分（门槛 > 50）`);
console.log(maxSpread > 50 ? "✓ 通过" : "✗ 未通过 —— 个性化没有真的起作用");

// ── 各自的 Top 3 与理由：这是要拿给评审看的东西 ──
for (const [name, ranked] of [["铁道迷", a], ["亲子家庭", b]]) {
  console.log(`\n${"═".repeat(70)}\n【${name}】Top 3`);
  for (const r of ranked.slice(0, 3)) {
    const bd = r.fit.breakdown;
    console.log(`\n  ${r.experience.title}`);
    console.log(`    个人匹配：${String(r.fit.score).padStart(3)}      稀缺程度：${String(r.experience.value.score).padStart(3)}`);
    console.log(`    路线偏移：${Math.round(bd.detourMeters / 1000)} km      `
      + `增加时间：${Math.floor(bd.extraMinutes / 60)}h${bd.extraMinutes % 60}m      `
      + `增加成本：¥${Math.round(bd.extraCents / 100)}`);
    console.log(`    你的历史记录：${bd.novelty === 1 ? "未体验" : "已体验过"}`);
    console.log(`    数据来源：${r.experience.trust.source}（${r.experience.trust.sponsored ? "★赞助" : "非赞助"}）`);
    console.log(`    结论：最终 ${r.finalScore} 分`);
    for (const reason of r.fit.reasons) {
      const g = reason.grounding;
      const src = g.kind === "dna" ? `你说过：「${g.quote}」` : `${g.key}=${g.value}`;
      console.log(`      · ${reason.dimension}：${reason.text}  ←  ${src}`);
    }
  }
}

// ── 归因完整性：每条理由都必须有出处 ──
const ungrounded = [...a, ...b].flatMap((r) => r.fit.reasons).filter((x) => !x.grounding);
console.log(`\n${"─".repeat(70)}`);
console.log(ungrounded.length === 0
  ? "✓ 归因完整性 100%（每条理由都指向 DNA 出处或可核验事实）"
  : `✗ ${ungrounded.length} 条理由没有出处`);

process.exit(maxSpread > 50 && ungrounded.length === 0 ? 0 : 1);
