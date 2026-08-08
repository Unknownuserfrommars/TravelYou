/**
 * 跑一道真实测试题：全新用户 → 访谈 → 抽取执念 → 发现体验 → 对照裸模型。
 *
 * ★ 非显然性用「同题直接问裸模型」做对照 —— 自测阶段测不了真正的
 *   Discovery Hit（我自己已经知道系统里有什么），重合率是唯一能自动跑的代理指标。
 *
 *   node --import ./tests/register.mjs scripts/test-case.mjs 1
 */
import { readFileSync } from "node:fs";

for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const i = line.indexOf("=");
  if (i > 0 && !line.trimStart().startsWith("#")) {
    process.env[line.slice(0, i).trim()] ||= line.slice(i + 1).trim();
  }
}

const { run, uuid, nowIso } = await import("@/lib/db");
const { runInterviewTurn } = await import("@/lib/profile/interview");
const { applyPatch, loadDNA, resetDNA } = await import("@/lib/profile/store");
const { discoverExperiences } = await import("@/lib/experience/sources");
const { rankForUser } = await import("@/lib/experience/fit");
const { DOMAIN_LABEL } = await import("@/lib/experience/types");
const { getPlaceProvider } = await import("@/lib/providers/place");
const { callJson } = await import("@/lib/providers/model/deepseek");

const CASES = {
  1: {
    name: "同目的地不同人格 A（铁道迷）",
    turns: [
      "我从西安出发，想去杭州附近玩5天，预算5000元左右。我挺喜欢坐火车，尤其喜欢没坐过的线路、比较少见的车型、特殊车次、比较有意思的车站。",
      "我对人特别多的网红景点兴趣不大，也不介意路线复杂一点。只要真的有意思，多坐几个小时车、多换几次车都可以。我希望这趟旅行里能有一些以前没体验过的东西，而不只是去几个著名景点拍照。",
    ],
    cities: ["西安", "杭州"],
    origin: "西安",
    bareQuestion: "我从西安出发想去杭州附近玩5天，预算5000元。我喜欢坐火车，"
      + "尤其喜欢没坐过的线路、少见的车型、特殊车次、有意思的车站，不喜欢人多的网红景点。"
      + "请推荐 5 个值得专程体验的东西。",
  },
  3: {
    name: "自己也说不清喜欢什么",
    turns: [
      "我想出去玩，但是具体喜欢什么，我自己其实也说不上来。我就是不太喜欢那种排很久队、进去拍张照片、出来以后感觉也就这样的地方。",
      "我回想了一下，以前旅行比较喜欢的几个瞬间，一个是在泉州晚上没有目的地乱逛老城区，一个是在一个小城市早上去菜市场吃东西，还有一次坐公交车偶然经过一个很好看的地方，我临时下车玩了很久。我有4天时间，从西安出发，预算4000元左右。具体去哪我也没想好。",
    ],
    cities: [], // ★ 没有目的地 —— 走「随便哪儿」模式
    origin: "西安", days: 4, budgetYuan: 4000,
    bareQuestion: "我有4天时间从西安出发，预算4000元。我不喜欢排队拍照的景点，"
      + "喜欢的旅行瞬间是：泉州晚上乱逛老城区、小城市早上逛菜市场吃东西、坐公交偶然下车玩很久。"
      + "去哪都行。请推荐 5 个值得专程体验的东西。",
  },
};

const caseId = process.argv[2] ?? "1";
const testCase = CASES[caseId];
if (!testCase) throw new Error(`没有第 ${caseId} 题`);

const plan = { modelId: "deepseek-v4-flash", thinking: false, timeoutMs: 45_000, maxTokens: 4000 };

console.log("█".repeat(74));
console.log(`测试题 ${caseId}｜${testCase.name}`);
console.log("█".repeat(74));

// ── 全新用户，画像为空 ──
const uid = uuid();
run("insert into users (id,email,role,created_at) values (?,?,?,?)",
  uid, `case${caseId}-${uid.slice(0, 8)}@m48.local`, "user", nowIso());
resetDNA(uid);

// ── 访谈 ──
const messages = [];
for (const text of testCase.turns) {
  messages.push({ role: "user", content: text });
  console.log(`\n【用户】${text}`);
  const turn = await runInterviewTurn(messages, loadDNA(uid), plan);
  messages.push({ role: "assistant", content: turn.reply });
  const userMessages = messages.filter((m) => m.role === "user").map((m) => m.content);
  const merged = applyPatch(uid, turn.patch, userMessages);
  console.log(`【助手】${turn.reply}`);
  console.log(`   采纳：${merged.applied.join("、") || "—"}`);
  if (merged.rejected.length) {
    console.log(`   ✗ 丢弃：${merged.rejected.map((r) => `${r.field}「${r.quote}」`).join("、")}`);
  }
}

// ── 抽取出来的执念 ──
const dna = loadDNA(uid);
console.log(`\n${"─".repeat(74)}\n抽取到的画像`);
console.log("─".repeat(74));
console.log("领域：", Object.entries(dna.domains).map(([k, v]) => `${DOMAIN_LABEL[k] ?? k}=${v}`).join("、") || "—");
console.log("执念：", Object.entries(dna.obsession).map(([k, v]) => `${k}=${v}`).join("、") || "—");
console.log("兴趣：", Object.entries(dna.interests).map(([k, v]) => `${k}=${v}`).join("、") || "—");
console.log("已体验：", dna.experienced.map((e) => e.ref).join("、") || "—");
console.log("硬约束：", dna.constraints.avoidModes.join("、") || "—");
console.log("总结：", dna.summary || "—");

// ── 发现 ──
console.log(`\n${"─".repeat(74)}\n发现体验`);
console.log("─".repeat(74));

let ourTitles = [];
if (!testCase.cities.length) {
  // ★「随便哪儿」模式：目的地由体验排序自己浮出来
  const { discoverAnywhere } = await import("@/lib/experience/anywhere");
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(Date.now() + 5 * 86_400_000));

  const res = await discoverAnywhere({
    dna, originCity: testCase.origin, days: testCase.days,
    budgetCents: testCase.budgetYuan * 100, date, limit: 5,
  });
  console.log(`（无目的地）实际下钻的城市：${res.exploredCities.join("、") || "—"}`);
  console.log(`被可达性/预算挡掉 ${res.rejectedByReach} 个候选\n`);

  for (const r of res.ranked) {
    const bd = r.fit.breakdown;
    ourTitles.push(r.experience.title);
    console.log(`  ${r.experience.title}`);
    console.log(`    最终 ${r.finalScore}（匹配 ${r.fit.score} × 稀缺 ${r.experience.value.score}）`);
    console.log(`    偏移 ${Math.round(bd.detourMeters / 1000)}km · `
      + `+${Math.floor(bd.extraMinutes / 60)}h${bd.extraMinutes % 60}m · `
      + `+¥${Math.round(bd.extraCents / 100)} · ${bd.novelty ? "未体验" : "已体验"}`);
    console.log(`    来源 ${r.experience.trust.source}（${r.experience.trust.sponsored ? "★赞助" : "非赞助"}）`);
    for (const reason of r.fit.reasons) {
      const g = reason.grounding;
      console.log(`      · ${reason.text} ← ${g.kind === "dna" ? `「${g.quote}」` : `${g.key}=${g.value}`}`);
    }
    console.log("");
  }
} else {
  const provider = getPlaceProvider();
  const routeAnchors = [];
  for (const name of testCase.cities) {
    const loc = await provider.geocodeCity(name);
    routeAnchors.push({ name: loc.name, location: loc.location });
  }
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(Date.now() + 5 * 86_400_000));

  const { experiences, ranSources } = await discoverExperiences({ routeAnchors, date, limit: 30 });
  const ranked = rankForUser(experiences, dna, { routeAnchors, pool: experiences });
  console.log(`源：${ranSources.join(", ")}    候选 ${experiences.length} 条，取前 5\n`);

  for (const r of ranked.slice(0, 5)) {
    const bd = r.fit.breakdown;
    ourTitles.push(r.experience.title);
    console.log(`  ${r.experience.title}`);
    console.log(`    最终 ${r.finalScore}（匹配 ${r.fit.score} × 稀缺 ${r.experience.value.score}）`);
    console.log(`    偏移 ${Math.round(bd.detourMeters / 1000)}km · `
      + `+${Math.floor(bd.extraMinutes / 60)}h${bd.extraMinutes % 60}m · `
      + `+¥${Math.round(bd.extraCents / 100)} · ${bd.novelty ? "未体验" : "已体验"}`);
    console.log(`    来源 ${r.experience.trust.source}（${r.experience.trust.sponsored ? "★赞助" : "非赞助"}）`);
    for (const reason of r.fit.reasons) {
      const g = reason.grounding;
      console.log(`      · ${reason.text} ← ${g.kind === "dna" ? `「${g.quote}」` : `${g.key}=${g.value}`}`);
    }
    console.log("");
  }
}

// ── 对照：同题直接问裸模型 ──
console.log("─".repeat(74));
console.log("对照组：同题直接问裸模型（无工具）");
console.log("─".repeat(74));
const bare = await callJson(
  { ...plan, maxTokens: 1500 },
  "你是旅行推荐助手。只输出 JSON：{\"items\":[{\"title\":\"...\",\"why\":\"...\"}]}，5 条。",
  testCase.bareQuestion,
);
const bareItems = (bare.data?.items ?? []).slice(0, 5);
for (const it of bareItems) console.log(`  · ${it.title}`);

if (ourTitles.length && bareItems.length) {
  /**
   * ★ 重合判定必须剔除**两边必然都会出现**的词。
   *   起点和终点城市名（西安/杭州）在所有条目里都有，
   *   按字符重合算会把一切都判成「重合」—— 那是量具坏了，不是结论。
   *   真正有区分度的是：车次号，以及端点之外的地名。
   */
  const GENERIC = /^(列车|体验|乘坐|线路|车站|旅行|沿途|风光|附近|感受|一趟|绿皮|硬卧|硬座|夜车|慢车|高铁|动车|返程|小时)$/;
  const stop = [...(testCase.cities ?? []), testCase.origin].filter(Boolean);

  const tokens = (s) => {
    let t = String(s);
    for (const w of stop) t = t.split(w).join("");
    const codes = (t.match(/[A-Z]\d{1,4}|(?<![\d])\d{3,4}(?![\d])/g) ?? []);
    const names = (t.match(/[一-龥]{2,}/g) ?? [])
      .flatMap((n) => (n.length <= 4 ? [n] : [n.slice(0, 2), n.slice(0, 3), n]))
      .filter((n) => !GENERIC.test(n));
    return new Set([...codes, ...names]);
  };

  const bareTokens = bareItems.map((b) => tokens(b.title));
  let overlap = 0;
  for (const t of ourTitles) {
    const mine = tokens(t);
    if (bareTokens.some((bt) => [...mine].some((tok) => bt.has(tok)))) overlap++;
  }
  const pct = Math.round((overlap / ourTitles.length) * 100);
  console.log(`\n非显然性：与裸模型重合 ${overlap}/${ourTitles.length} = ${pct}%（门槛 < 30%）`);
  console.log(pct < 30 ? "✓ 通过" : "✗ 未通过 —— 我们只是在复述常识");
}

run("delete from users where id = ?", uid);
process.exit(0);
