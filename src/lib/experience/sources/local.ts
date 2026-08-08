import { searchTimedPlaces, type TimedPlace } from "@/lib/providers/place/amap";
import { haversine } from "@/lib/geo";
import { finalize, type ExperienceDraft } from "../value";
import type { ExperienceDomain, ExperienceSource, ExperienceSourceContext } from "../types";

/**
 * 在地生活 / 吃的 —— 从高德的**可核验营业时段**里挖体验。
 *
 * ★ 这个源存在的理由，是测试题 3 暴露的问题：
 *   用户说他喜欢「小城市早上去菜市场吃东西」，而我们当时只有铁路源，
 *   于是只能给他「去那个小城的火车」——那是**怎么到**，不是**到了干什么**。
 *
 * ★ 核心筛选：只要有 `open_time` 的地点。
 *   「10 点以后就没有了」是可核验事实，也正是 POI 模型表达不了、
 *   而 Experience 模型必须表达的东西。拿不到时段的一律不收。
 *
 * ★ 反广告：我们不用高德的排序，只用它的可核验字段，再按自己的规则排。
 *   广告能买排名，买不到「几点关门」。
 */

/** 按领域分的搜索词。刻意偏向本地日常，而不是「景点」。 */
const KEYWORDS: Record<string, string[]> = {
  food: ["早市", "菜市场", "农贸市场", "小吃街"],
  local_life: ["老街", "茶馆", "澡堂", "公园早市"],
};

/** 早于这个点开门的，才算「得早起才吃得到」。 */
const EARLY_HOUR = 8;
/** 早市要在这个点之前收摊 —— 「10 点以后就没有了」。 */
const MORNING_END_HOUR = 12;
/** POI 必须落在锚点城市这个半径内，否则说明 citylimit 没生效。 */
export const MAX_LOCAL_RADIUS_METERS = 60_000;

/** 一天开放不超过这么久，才算「错过就没了」。 */
const SHORT_WINDOW_HOURS = 6;

function parseWindow(openTime: string): { from: string; to: string } | null {
  // 形如 "06:00-10:00" 或 "07:00-14:00 18:00-23:00"，取第一段
  const m = openTime.match(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/);
  if (!m) return null;
  const pad = (s: string) => (s.length === 4 ? `0${s}` : s);
  return { from: pad(m[1]), to: pad(m[2]) };
}

function windowHours(from: string, to: string): number {
  const [fh, fm] = from.split(":").map(Number);
  const [th, tm] = to.split(":").map(Number);
  let minutes = (th * 60 + tm) - (fh * 60 + fm);
  if (minutes <= 0) minutes += 24 * 60;
  return minutes / 60;
}

/**
 * 这个地方够不够「体验」。
 * ★ 全天开着的连锁店不是体验；只有清晨那几小时才有的才是。
 */
export function isNoteworthy(from: string, to: string): boolean {
  // ★ 「早开」单独不够。实测抓到过「华阴兴乐坊红刚蔬菜粮油店 07:00–22:00」——
  //   开得早只是营业时间长，不是体验。真正的早市信号是**早开且早收**。
  if (isMorningOnly(from, to)) return true;
  return windowHours(from, to) <= SHORT_WINDOW_HOURS;
}

/**
 * 早开且早收：赶不上就真的没了。
 *
 * ★ 必须排除跨零点的营业时间。实测抓到过「兴平宏达生鲜超市 07:30–00:30」，
 *   只看收摊的小时数会读成 0 点 → 判成「早收」，于是生成
 *   「00:30 之后就散了」这种荒唐标题。跨零点的一律不算早市。
 */
export function isMorningOnly(from: string, to: string): boolean {
  const fromMin = toMinutes(from);
  const toMin = toMinutes(to);
  if (toMin <= fromMin) return false; // 跨零点
  return fromMin < EARLY_HOUR * 60 && toMin <= MORNING_END_HOUR * 60;
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

/**
 * 类目黑名单。
 * ★ 搜「菜市场」高德会一并返回超市和便利店 —— 它们营业时间也许没错，
 *   但连锁超市不构成体验。宁可少给。
 */
export const EXCLUDED_CATEGORY = /超市|便利店|购物中心|商场|专卖店|药店|批发/;

function toDraft(
  place: TimedPlace, domain: ExperienceDomain, now: string, cityName: string,
): ExperienceDraft | null {
  if (EXCLUDED_CATEGORY.test(`${place.name}${place.keytag}${place.category}`)) return null;

  const win = parseWindow(place.openTime);
  if (!win || !isNoteworthy(win.from, win.to)) return null;

  const hours = windowHours(win.from, win.to);
  const opensEarly = isMorningOnly(win.from, win.to);

  return {
    id: `local:${place.poiId}`,
    domain,
    title: `${cityName}${place.name}`
      + (opensEarly ? `：${win.to} 之后就散了` : `：只在 ${win.from}–${win.to}`),
    modality: opensEarly ? "赶早去，摊子最全" : `在 ${win.from}–${win.to} 之间去`,
    window: {
      kind: "daily", from: win.from, to: win.to,
      note: place.openTimeWeek ?? "高德实测营业时间",
    },
    facts: {
      城市: cityName,
      类型: place.keytag || place.category,
      营业: place.openTimeWeek || place.openTime,
      ...(place.address ? { 地址: place.address } : {}),
      ...(place.rating != null ? { 高德评分: place.rating } : {}),
    },
    anchors: [place.location],
    valueSignals: {
      // ★ 没有频次数据 —— 留空而不是填 0，让 value.ts 重新归一化
      //   （否则整个领域会被系统性压低，见 value.ts 的说明）
      uniqueness: Math.min(1, (opensEarly ? 0.5 : 0.3) + Math.max(0, (8 - hours) / 16)),
    },
    trust: {
      source: "amap",
      // ⚠️ 不给满分：高德 POI 排序可能含商业因素。我们只信它的可核验字段
      confidence: 0.85,
      fetchedAt: now,
      sponsored: false,
    },
  };
}

export const localSource: ExperienceSource = {
  name: "local",
  description: "从高德可核验营业时段里挖「错过就没了」的在地体验",
  produces: ["food", "local_life"],

  applies: (ctx) => ctx.routeAnchors.length > 0 && Boolean(process.env.AMAP_WEB_SERVICE_KEY),

  async run(ctx: ExperienceSourceContext) {
    const now = new Date().toISOString();
    const wanted = ctx.domains?.length ? new Set(ctx.domains) : null;
    const drafts: ExperienceDraft[] = [];

    // ★ 只在**目的地**找，不在出发地找 —— 第一个锚点是家，不是体验
    const targets = ctx.routeAnchors.slice(1);
    if (!targets.length) return { experiences: [] };

    for (const anchor of targets) {
      for (const [domain, keywords] of Object.entries(KEYWORDS)) {
        if (wanted && !wanted.has(domain as ExperienceDomain)) continue;
        const places = await searchTimedPlaces(anchor.name, keywords, 4);
        for (const p of places) {
          // ★ 必须按坐标复核 POI 真的在这座城市附近。
          //   实测：高德认不出「彬州」这类县级市名时，citylimit 会**静默失效**，
          //   返回全国匹配 —— 于是青岛的「海泊河早市」被贴上「彬州」的标签，
          //   偏移算出 1310 公里。这属于把假事实讲给用户，比少给结果严重得多。
          if (haversine(anchor.location, p.location) > MAX_LOCAL_RADIUS_METERS) continue;
          const d = toDraft(p, domain as ExperienceDomain, now, anchor.name);
          if (d) drafts.push(d);
        }
      }
    }

    const byId = new Map(drafts.map((d) => [d.id, d]));
    const experiences = [...byId.values()]
      .map(finalize)
      .sort((a, b) => b.value.score - a.value.score)
      .slice(0, ctx.limit);

    return { experiences };
  },
};
