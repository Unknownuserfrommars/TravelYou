import { haversine } from "@/lib/geo";
import { finalize, type ExperienceDraft } from "../value";
import type { ExperienceSource, ExperienceSourceContext } from "../types";

/**
 * 跨领域手工样本。
 *
 * ★ 存在的目的**不是覆盖**，而是**证伪 schema**：
 *   如果 `window` / `modality` 表达不了「日出前 40 分钟、特定季节、特定机位」
 *   或者「早市 06:00–10:00，10 点以后就没有了」，现在就该发现，
 *   而不是做第二个源的时候推翻重来。
 *
 * ★ 真正的 food 源将来应该走高德：探针实测 `biz_ext.open_time`
 *   在餐饮/市场类目覆盖率接近 100%（景点/博物馆约 40%），
 *   足以自动生成 `window.daily`。这里只是先把形状定下来。
 *
 * ★ 全部标 `source: "curated"` + 较低 confidence。**不冒充官方数据。**
 *   照 `src/lib/providers/place/seed-data.ts` 的既有做法。
 */

const CURATED_CONFIDENCE = 0.6;

/** 手工样本只填到 draft，稀缺度仍由 value.ts 统一归一化。 */
type SeedEntry = Omit<ExperienceDraft, "trust" | "id"> & { id: string };

const SEED: SeedEntry[] = [
  // ── 美食：核心是「时段」，不是「地点」 ──
  {
    id: "food:beijing-morning-market",
    domain: "food",
    title: "北京大黄庄便民早市：10 点以后就散了",
    modality: "赶在 8 点前到，摊子最全",
    window: { kind: "daily", from: "06:00", to: "10:00", note: "高德实测营业时间" },
    facts: { 城市: "北京", 类型: "早市", 营业: "06:00-10:00" },
    anchors: [{ lng: 116.4874, lat: 39.8863 }],
    valueSignals: { uniqueness: 0.4 },
  },
  {
    id: "food:chaoshan-night-congee",
    domain: "food",
    title: "汕头夜糜：本地人凌晨才开始吃的一顿",
    modality: "21:00 后出门，配杂咸十几碟",
    window: { kind: "daily", from: "21:00", to: "03:00", note: "跨零点营业" },
    facts: { 城市: "汕头", 类型: "夜宵", 营业: "21:00-次日03:00" },
    anchors: [{ lng: 116.6820, lat: 23.3535 }],
    valueSignals: { uniqueness: 0.7 },
  },
  {
    id: "food:quanzhou-mianxianhu",
    domain: "food",
    title: "泉州面线糊：只有清晨那几小时是对的",
    modality: "配油条与醋肉，现浇",
    window: { kind: "daily", from: "05:30", to: "09:00" },
    facts: { 城市: "泉州", 类型: "早餐", 营业: "05:30-09:00" },
    anchors: [{ lng: 118.6759, lat: 24.8741 }],
    valueSignals: { uniqueness: 0.55 },
  },

  // ── 摄影：核心是「季节 + 时刻 + 机位」三者同时成立 ──
  {
    id: "photo:sayram-sunrise",
    domain: "photo",
    title: "赛里木湖：日出前 40 分钟的雪山倒影",
    modality: "东岸机位，日出前 40 分钟，无风时湖面才成镜",
    window: { kind: "seasonal", months: [5, 6, 7, 8, 9], note: "封冻期无倒影" },
    facts: { 地点: "赛里木湖东岸", 时刻: "日出前 40 分钟", 条件: "无风", 海拔米: 2073 },
    anchors: [{ lng: 81.2000, lat: 44.6000 }],
    valueSignals: { uniqueness: 0.9 },
  },
  {
    id: "photo:xiapu-mudflat",
    domain: "photo",
    title: "霞浦滩涂：退潮 + 侧逆光才有那道光",
    modality: "北岐机位，落潮前后两小时，晨昏皆可",
    window: { kind: "seasonal", months: [4, 5, 6, 9, 10], note: "需对潮汐表" },
    facts: { 地点: "霞浦北岐", 条件: "落潮前后 2 小时" },
    anchors: [{ lng: 120.0053, lat: 26.8857 }],
    valueSignals: { uniqueness: 0.85 },
  },
  {
    id: "photo:yuanyang-terraces",
    domain: "photo",
    title: "元阳梯田：只有灌水期才是那面镜子",
    modality: "多依树日出 / 老虎嘴日落",
    window: { kind: "seasonal", months: [12, 1, 2, 3], note: "非灌水期是泥地" },
    facts: { 地点: "元阳多依树", 条件: "灌水期" },
    anchors: [{ lng: 102.7500, lat: 23.1128 }],
    valueSignals: { uniqueness: 0.8 },
  },

  // ── 节庆：核心是「具体日期」，错过就等一年 ──
  {
    id: "festival:xishuangbanna-water",
    domain: "festival",
    title: "西双版纳泼水节：一年就这三天",
    modality: "景洪主会场，泼水日全城参与",
    window: { kind: "dated", dates: ["04-13", "04-14", "04-15"], note: "傣历新年，公历基本固定" },
    facts: { 城市: "景洪", 时长天: 3 },
    anchors: [{ lng: 100.7979, lat: 22.0107 }],
    valueSignals: { uniqueness: 0.9 },
  },
  {
    id: "festival:zigong-lantern",
    domain: "festival",
    title: "自贡灯会：从春节亮到元宵之后",
    modality: "夜场入园，彩灯需暗光观赏",
    window: { kind: "seasonal", months: [1, 2, 3] },
    facts: { 城市: "自贡", 类型: "灯会" },
    anchors: [{ lng: 104.7788, lat: 29.3392 }],
    valueSignals: { uniqueness: 0.7 },
  },
  {
    id: "festival:harbin-ice",
    domain: "festival",
    title: "哈尔滨冰雪大世界：整座城会在开春被拆掉",
    // ★ 这条专门用来跑通 `ending` 分支：它每年确实有个消失日期
    modality: "夜场灯光最盛，白天看结构",
    window: { kind: "ending", endsAt: "02-28", note: "每年开春融化拆除，次年重建" },
    facts: { 城市: "哈尔滨", 类型: "冰雪园区" },
    anchors: [{ lng: 126.5830, lat: 45.7770 }],
    valueSignals: { uniqueness: 0.85, daysUntilEnd: 45 },
  },

  // ── 二次元：核心是「一组取景地按顺序走完」，单个 POI 没有意义 ──
  {
    id: "anime:nanjing-tulou-bigfish",
    domain: "anime",
    title: "南靖土楼《大鱼海棠》取景组合",
    modality: "承启楼 → 云水谣 → 田螺坑，按影片场景顺序走",
    window: { kind: "always" },
    facts: { 地点: "南靖土楼群", 站点数: 3, 建议时长小时: 6 },
    anchors: [{ lng: 117.3611, lat: 24.5147 }],
    valueSignals: { uniqueness: 0.75 },
  },
  {
    id: "anime:chongqing-night-cityscape",
    domain: "anime",
    title: "重庆赛博夜景：动画既视感的一组机位",
    modality: "千厮门大桥 → 洪崖洞 → 长江索道，天黑后 1 小时内光比最好",
    window: { kind: "daily", from: "19:00", to: "22:00", note: "需天黑" },
    facts: { 城市: "重庆", 站点数: 3 },
    anchors: [{ lng: 106.5786, lat: 29.5647 }],
    valueSignals: { uniqueness: 0.6 },
  },

  // ── 户外：一次索道/轮渡本身就是体验，不是交通 ──
  {
    id: "outdoor:chongqing-cableway",
    domain: "outdoor",
    title: "重庆长江索道：横跨江面的通勤缆车",
    modality: "从渝中到南岸，坐一趟单程",
    window: { kind: "daily", from: "07:30", to: "22:00" },
    facts: { 城市: "重庆", 跨越: "长江", 单程分钟: 5 },
    anchors: [{ lng: 106.5850, lat: 29.5601 }],
    valueSignals: { uniqueness: 0.5 },
  },
];

/** 超过这个距离就不推 —— 为一个体验横跨半个中国是荒谬的。 */
const MAX_DETOUR_METERS = 400_000;

export const seedSource: ExperienceSource = {
  name: "seed",
  description: "跨领域手工样本，用于验证 Experience schema 的领域无关性",
  produces: ["food", "photo", "festival", "anime", "outdoor"],
  applies: (ctx) => ctx.routeAnchors.length > 0,

  async run(ctx: ExperienceSourceContext) {
    const wanted = ctx.domains?.length ? new Set(ctx.domains) : null;

    const drafts: ExperienceDraft[] = SEED
      .filter((e) => !wanted || wanted.has(e.domain))
      // 离既有路线太远的直接排除，不留给下游去纠结
      .filter((e) => e.anchors.some((a) => ctx.routeAnchors.some(
        (r) => haversine(r.location, a) <= MAX_DETOUR_METERS,
      )))
      .map((e) => ({
        ...e,
        trust: {
          source: "curated" as const,
          confidence: CURATED_CONFIDENCE,
          fetchedAt: new Date().toISOString(),
          sponsored: false, // ★ 必填；手工录入同样要表态
        },
      }));

    const experiences = drafts
      .map(finalize)
      .sort((a, b) => b.value.score - a.value.score)
      .slice(0, ctx.limit);

    return { experiences };
  },
};
