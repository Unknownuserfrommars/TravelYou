import assert from "node:assert/strict";
import { test } from "node:test";
import { zExperience, DOMAIN_LABEL, type Experience } from "@/lib/experience/types";
import { computeValue, finalize, type ExperienceDraft } from "@/lib/experience/value";
import { rankForUser, scoreFit } from "@/lib/experience/fit";
import { emptyDNA, type TravelerDNA } from "@/lib/profile/dna";
import { SOURCES } from "@/lib/experience/sources";
import { resolveRouteDeviations } from "@/lib/experience/route-deviation";

/**
 * Experience Ranker 的不变式。
 *
 * 全部围绕三条：
 *   ① Value 与 Fit 必须**相乘**，任一为零则整体为零
 *   ② 信号缺失不等于零分（否则跨领域排序永远偏向数据多的领域）
 *   ③ 理由必须有出处，披露字段必须有值
 */

const NOW = "2026-08-08T00:00:00.000Z";
const BEIJING = { lng: 116.4, lat: 39.9 };
const SHANGHAI = { lng: 121.47, lat: 31.23 };
const KUNSHAN = { lng: 120.98, lat: 31.38 };

function draft(over: Partial<ExperienceDraft> = {}): ExperienceDraft {
  return {
    id: "test:1",
    domain: "rail",
    title: "测试体验",
    modality: "硬卧",
    window: { kind: "always" },
    facts: {},
    anchors: [BEIJING],
    valueSignals: {},
    trust: { source: "12306", confidence: 1, fetchedAt: NOW, sponsored: false },
    ...over,
  };
}

function dnaWith(over: Partial<TravelerDNA> = {}): TravelerDNA {
  return { ...emptyDNA(NOW), ...over };
}

// ── ① Value × Fit ──

test("★ Value 与 Fit 相乘：任一接近零，最终分就接近零", () => {
  // 极稀缺但完全不对味
  const rare = finalize(draft({
    id: "rare", valueSignals: { frequency: { seen: 1, total: 100 }, uniqueness: 1 },
  }));
  // 前提检查：它本身确实比一个常见的东西值钱得多
  const common = finalize(draft({
    id: "common", valueSignals: { frequency: { seen: 90, total: 100 }, uniqueness: 0.2 },
  }));
  assert.ok(rare.value.score > common.value.score * 2,
    `前提检查：稀缺的应当明显更高，实际 ${rare.value.score} vs ${common.value.score}`);

  // 表达过别的领域偏好，所以 rail 会拿到弱负信号
  const notInterested = dnaWith({ domains: { food: 0.9 } });
  const [ranked] = rankForUser([rare], notInterested, { routeAnchors: [] });

  assert.ok(ranked.finalScore < rare.value.score / 2,
    `稀缺但不对味时最终分必须被拉下来，实际 ${ranked.finalScore} vs Value ${rare.value.score}`);
});

test("★ 只按 Value 排序会翻车 —— 最终顺序必须由乘积决定", () => {
  const superRare = finalize(draft({
    id: "rare", domain: "rail",
    valueSignals: { frequency: { seen: 1, total: 200 }, uniqueness: 1 },
  }));
  const lessRare = finalize(draft({
    id: "food", domain: "food", window: { kind: "daily", from: "06:00", to: "10:00" },
    valueSignals: { uniqueness: 0.4 },
  }));

  assert.ok(superRare.value.score > lessRare.value.score, "前提：稀缺度确实更高");

  // 一个只关心吃的人
  const foodie = dnaWith({ domains: { food: 0.95, rail: 0.02 } });
  const ranked = rankForUser([superRare, lessRare], foodie, { routeAnchors: [] });

  assert.equal(ranked[0].experience.id, "food",
    "对一个吃货，再稀缺的火车也不该排第一 —— 否则就退化成了纯稀缺度排序");
});

// ── ② 信号缺失 ≠ 零分 ──

test("★ 拿不到频次数据的领域不该被系统性地压低", () => {
  // 手工录入的节庆没有频次数据，但一年只有三天
  const festival = computeValue(draft({
    domain: "festival",
    window: { kind: "dated", dates: ["04-13", "04-14", "04-15"] },
    valueSignals: { uniqueness: 0.9 },
  }));
  // 有频次数据、但其实很常见的车
  const commonTrain = computeValue(draft({
    valueSignals: { frequency: { seen: 47, total: 54 }, uniqueness: 0.3 },
  }));

  assert.ok(festival.score > commonTrain.score,
    `一年三天的节庆应当高于常见车次，实际 ${festival.score} vs ${commonTrain.score}`);
});

test("频次稀缺度是算出来的，不是硬编码的车型等级", () => {
  const oneOf54 = computeValue(draft({ valueSignals: { frequency: { seen: 1, total: 54 } } }));
  const fortySevenOf54 = computeValue(draft({ valueSignals: { frequency: { seen: 47, total: 54 } } }));
  assert.ok(oneOf54.rarity > 0.95);
  assert.ok(fortySevenOf54.rarity < 0.2);
});

test("窗口越窄季节性越高；随时可去的为 0", () => {
  const always = computeValue(draft({ window: { kind: "always" } }));
  const morning = computeValue(draft({ window: { kind: "daily", from: "06:00", to: "10:00" } }));
  assert.equal(always.seasonality, 0);
  assert.ok(morning.seasonality > 0.8, "4 小时的窗口应当明显稀缺");
});

test("即将消失的东西时间稀缺度更高", () => {
  const soon = computeValue(draft({
    window: { kind: "ending", endsAt: "02-28" }, valueSignals: { daysUntilEnd: 10 },
  }));
  const later = computeValue(draft({
    window: { kind: "ending", endsAt: "02-28" }, valueSignals: { daysUntilEnd: 300 },
  }));
  assert.ok(soon.timeScarcity > later.timeScarcity);
});

// ── 人群分离度：整个产品成立与否的核心指标 ──

test("★ 同一体验对反差人群的 Fit 必须分开（计划门槛 > 50 分）", () => {
  const sleeper = finalize(draft({
    id: "rail:1461", domain: "rail", anchors: [BEIJING, SHANGHAI],
    facts: { 历时分钟: 1128 },
    valueSignals: { frequency: { seen: 1, total: 54 }, uniqueness: 0.87 },
  }));

  const railfan = dnaWith({
    domains: { rail: 0.95 },
    obsession: { rarityPreference: 0.9, maxDetourMeters: 400_000 },
  });
  const family = dnaWith({
    domains: { food: 0.7, rail: 0.05 },
    obsession: { rarityPreference: 0.1, maxDetourMeters: 50_000 },
  });

  const ctx = { routeAnchors: [{ name: "北京", location: BEIJING }] };
  const a = scoreFit(sleeper, railfan, ctx);
  const b = scoreFit(sleeper, family, ctx);

  assert.ok(a.score - b.score > 50,
    `个性化必须真的把人分开，实际 ${a.score} vs ${b.score}`);
});

test("冷启动：画像全空时用中性先验，而不是把所有东西判死", () => {
  const exp = finalize(draft({ valueSignals: { uniqueness: 0.5 } }));
  const fit = scoreFit(exp, emptyDNA(NOW), { routeAnchors: [] });
  assert.ok(fit.breakdown.interestMatch > 0,
    "新用户什么都没说过时不能把兴趣判为 0，否则什么都推不出来");
});

test("表达过别的领域偏好后，未提及的领域才变成弱负信号", () => {
  const exp = finalize(draft({ domain: "rail" }));
  const blank = scoreFit(exp, emptyDNA(NOW), { routeAnchors: [] });
  const hasOthers = scoreFit(exp, dnaWith({ domains: { food: 0.8 } }), { routeAnchors: [] });
  assert.ok(hasOthers.breakdown.interestMatch < blank.breakdown.interestMatch);
});

// ── 路线偏移：真实路径，而不是共享锚点造成的假 0 ──

test("★ 多锚点体验与原路线共享起点时，偏移取新增终点的真实路径", async () => {
  const experience = finalize(draft({
    id: "rail:shanghai-kunshan",
    anchors: [SHANGHAI, KUNSHAN],
  }));
  let calls = 0;
  const provider = {
    async getCityRoute() {
      calls++;
      return {
        distanceMeters: 58_400,
        durationMinutes: 55,
        sourceType: "live" as const,
        provider: "amap",
        fetchedAt: NOW,
      };
    },
  };

  const routeAnchors = [{ name: "上海", location: SHANGHAI }];
  const deviations = await resolveRouteDeviations([experience], routeAnchors, provider);
  const deviation = deviations.get(experience.id);

  assert.equal(calls, 1, "共享的上海锚点不该触发查询，但昆山必须查询");
  assert.equal(deviation?.distanceMeters, 58_400);
  assert.equal(deviation?.source, "live");

  const fit = scoreFit(experience, emptyDNA(NOW), { routeAnchors, routeDeviations: deviations });
  assert.equal(fit.breakdown.detourMeters, 58_400, "排序和卡片必须使用路径距离，而非最短直线距离");
});

test("同一支线的多个体验只请求一次路径，避免浪费地图 API 配额", async () => {
  const experiences = ["G123", "G456"].map((train) => finalize(draft({
    id: `rail:${train}`,
    anchors: [SHANGHAI, KUNSHAN],
  })));
  let calls = 0;
  const provider = {
    async getCityRoute() {
      calls++;
      return {
        distanceMeters: 58_400,
        durationMinutes: 55,
        sourceType: "live" as const,
        provider: "amap",
        fetchedAt: NOW,
      };
    },
  };

  const deviations = await resolveRouteDeviations(
    experiences,
    [{ name: "上海", location: SHANGHAI }],
    provider,
  );

  assert.equal(calls, 1);
  assert.equal(deviations.get("rail:G123")?.distanceMeters, 58_400);
  assert.equal(deviations.get("rail:G456")?.distanceMeters, 58_400);
});

test("确实位于原路线的体验明确标记为在原路线上，不请求路径 API", async () => {
  const experience = finalize(draft({ anchors: [SHANGHAI] }));
  let calls = 0;
  const provider = {
    async getCityRoute() {
      calls++;
      throw new Error("不应调用");
    },
  };

  const deviations = await resolveRouteDeviations(
    [experience],
    [{ name: "上海", location: SHANGHAI }],
    provider,
  );

  assert.equal(calls, 0);
  assert.equal(deviations.get(experience.id)?.source, "on_route");
  assert.equal(deviations.get(experience.id)?.distanceMeters, 0);
});

test("路径服务失败时使用有标识的非零估算，不把缺失数据伪装成 0", async () => {
  const experience = finalize(draft({ anchors: [SHANGHAI, KUNSHAN] }));
  const provider = {
    async getCityRoute() {
      throw new Error("地图服务暂时不可用");
    },
  };

  const deviations = await resolveRouteDeviations(
    [experience],
    [{ name: "上海", location: SHANGHAI }],
    provider,
  );
  const deviation = deviations.get(experience.id);

  assert.equal(deviation?.source, "estimate");
  assert.equal(deviation?.provider, "haversine-fallback");
  assert.ok((deviation?.distanceMeters ?? 0) > 0);
});

// ── 新鲜度 ──

test("★ 已经体验过的东西新鲜度归零", () => {
  const exp = finalize(draft({ id: "rail:qinghai", title: "青藏铁路 西宁→拉萨" }));
  const dna = dnaWith({ experienced: [{ ref: "青藏铁路", at: NOW }] });
  const fit = scoreFit(exp, dna, { routeAnchors: [] });
  assert.equal(fit.breakdown.novelty, 0, "自由文本的已体验记录要能匹配上标题");
});

test("已体验清单为空时，不该说「你从未体验过」", () => {
  const exp = finalize(draft());
  const fit = scoreFit(exp, emptyDNA(NOW), { routeAnchors: [] });
  // 他从没告诉过我们去过什么，这句话就是空话
  assert.equal(fit.reasons.some((r) => r.dimension === "个人新鲜度"), false);
});

// ── ③ 归因与披露 ──

test("★ 每条理由都必须带出处", () => {
  const exp = finalize(draft({
    anchors: [BEIJING], valueSignals: { frequency: { seen: 1, total: 54 } },
  }));
  const dna = dnaWith({
    domains: { rail: 0.9 },
    obsession: { rarityPreference: 0.9 },
    experienced: [{ ref: "别的车", at: NOW }],
    evidence: [
      { field: "domains.rail", quote: "我是个铁道迷", at: NOW },
      { field: "obsession.rarityPreference", quote: "越冷门我越想坐", at: NOW },
    ],
  });
  const fit = scoreFit(exp, dna, { routeAnchors: [{ name: "北京", location: BEIJING }] });

  assert.ok(fit.reasons.length > 0);
  for (const r of fit.reasons) {
    assert.ok(r.grounding, `理由「${r.text}」没有出处`);
    if (r.grounding.kind === "dna") assert.ok(r.grounding.quote.length > 0);
    else assert.notEqual(r.grounding.value, undefined);
  }
});

test("★ 没有出处的偏好不会变成理由", () => {
  const exp = finalize(draft({ valueSignals: { frequency: { seen: 1, total: 54 } } }));
  // 权重在，但 evidence 里没有对应原话
  const dna = dnaWith({ domains: { rail: 0.9 }, obsession: { rarityPreference: 0.9 } });
  const fit = scoreFit(exp, dna, { routeAnchors: [] });

  assert.equal(fit.reasons.some((r) => r.dimension === "兴趣匹配"), false,
    "分数可以照算，但没有原话就不许对用户讲这个理由");
  assert.equal(fit.reasons.some((r) => r.dimension === "稀缺偏好"), false);
});

test("★ sponsored 缺失时 schema 校验必须失败", () => {
  const ok = finalize(draft());
  assert.equal(zExperience.safeParse(ok).success, true);

  const withoutDisclosure = {
    ...ok,
    trust: { source: "ugc", confidence: 0.5, fetchedAt: NOW },
  };
  assert.equal(zExperience.safeParse(withoutDisclosure).success, false,
    "商业关系必须强制披露，不允许省略");
});

test("赞助内容可以存在，但必须显式标注", () => {
  const sponsored = finalize(draft({
    trust: { source: "ugc", confidence: 0.4, fetchedAt: NOW, sponsored: true },
  }));
  const parsed = zExperience.safeParse(sponsored);
  assert.equal(parsed.success, true);
  assert.equal(parsed.success && parsed.data.trust.sponsored, true);
});

// ── 注册表 ──

test("每个体验源都声明了 produces，否则领域过滤会漏", () => {
  for (const s of SOURCES) {
    assert.ok(Array.isArray(s.produces) && s.produces.length > 0, `源 ${s.name} 未声明 produces`);
  }
});

test("每个领域都有中文展示名，不该把 rail 直接印给用户", () => {
  for (const s of SOURCES) {
    for (const d of s.produces) {
      assert.ok(DOMAIN_LABEL[d], `领域 ${d} 缺少展示名`);
    }
  }
});

test("Experience 必须能表达「什么时候」——这是它区别于 POI 的地方", () => {
  const cases: Experience["window"][] = [
    { kind: "always" },
    { kind: "daily", from: "06:00", to: "10:00" },
    { kind: "seasonal", months: [5, 6, 7] },
    { kind: "dated", dates: ["04-13"] },
    { kind: "ending", endsAt: "02-28" },
  ];
  for (const window of cases) {
    assert.equal(zExperience.safeParse(finalize(draft({ window }))).success, true,
      `窗口类型 ${window.kind} 应当被 schema 接受`);
  }
});

// ── 在地体验源：三个真实跑出来的 bug，各自钉一颗钉子 ──

test("★ 开得早但关得晚的店不是早市（抓到过 07:00–22:00 的粮油店）", async () => {
  const { isNoteworthy, isMorningOnly } = await import("@/lib/experience/sources/local");
  assert.equal(isMorningOnly("07:00", "10:00"), true, "早开早收才是早市");
  assert.equal(isMorningOnly("07:00", "22:00"), false, "开得早不等于是体验");
  assert.equal(isNoteworthy("07:00", "22:00"), false);
});

test("★ 跨零点的营业时间不能被读成「早收」（抓到过「00:30 之后就散了」）", async () => {
  const { isMorningOnly } = await import("@/lib/experience/sources/local");
  // 07:30–次日 00:30 是开了 17 小时，不是早市；只看小时数会把 0 点当成早
  assert.equal(isMorningOnly("07:30", "00:30"), false);
  assert.equal(isMorningOnly("06:00", "11:00"), true);
});

test("★ 连锁超市不算在地体验", async () => {
  const { EXCLUDED_CATEGORY } = await import("@/lib/experience/sources/local");
  assert.equal(EXCLUDED_CATEGORY.test("兴平宏达生鲜超市"), true);
  assert.equal(EXCLUDED_CATEGORY.test("某某便利店"), true);
  assert.equal(EXCLUDED_CATEGORY.test("彬州石桥子早市"), false);
});

test("★ 有半径上限用于复核 POI 真在这座城市（citylimit 会静默失效）", async () => {
  const { MAX_LOCAL_RADIUS_METERS } = await import("@/lib/experience/sources/local");
  // 青岛的「海泊河早市」曾被贴上「彬州」标签，偏移 1310 公里
  assert.ok(MAX_LOCAL_RADIUS_METERS > 0 && MAX_LOCAL_RADIUS_METERS <= 100_000,
    "半径要足够小，才能挡住跨省的错配");
});
