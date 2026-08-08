import { searchDirectTrains, type DirectTrain } from "@/lib/providers/train/12306";
import { crossesMidnight, formatDuration } from "@/lib/time";
import { haversine } from "@/lib/geo";
import { finalize, type ExperienceDraft } from "../value";
import { nearbyCitiesOf } from "../destinations";
import type { ExperienceSource, ExperienceSourceContext } from "../types";

type Anchor = ExperienceSourceContext["routeAnchors"][number];

/**
 * 铁路体验源 —— 把车次数据**重组**成体验。
 *
 * ★ 这不是「查票」。同一份 12306 数据，换一种读法：
 *     买票视角： `1461 / 北京→上海 / 11:59`
 *     体验视角： 「北京到上海 54 趟车里唯一的绿皮普快，跑 18.8 小时，
 *                 硬卧躺一夜穿过华北平原 —— 对一个铁道迷，这是值得专程安排的体验」
 *
 *   壁垒不在于拿到数据，而在于这层重组 + Traveler DNA + 可解释的归因。
 *   铁路只是**第一个验证领域**，Experience 对象本身是领域无关的。
 */

/** 一次采样看多少趟车。频次稀缺度要基于**全量**才准，不能只看前几趟。 */
const SAMPLE_LIMIT = 200;

/** 同一车型在同一段上最多留几趟 —— 见下方去重处的说明。 */
const MAX_PER_CATEGORY = 2;

/** 「慢」要够长才算体验；见 isNoteworthy。 */
const SLOW_JOURNEY_MIN_MINUTES = 6 * 60;

/** 某车型在这条线上的占比低于此值，本身就算看点。 */
const RARE_CATEGORY_SHARE = 0.12;

/** 目的地周边探几个城市找支线体验。 */
const NEARBY_PROBE_LIMIT = 3;
/** 周边城市的搜索半径 —— 再远就不算「杭州附近」了。 */
const NEARBY_RADIUS_METERS = 180_000;

/**
 * 车次号前缀 → 车型。
 * ★ 这里只做**分类**，不做稀缺度赋值 —— 稀缺度由该类型在这条线路上的
 *   实际频次算出来（见 value.ts）。硬编码「绿皮=最稀缺」在城际线上就会出错。
 */
export function trainCategory(trainNumber: string): string {
  const head = trainNumber[0]?.toUpperCase() ?? "";
  switch (head) {
    case "G": return "高铁";
    case "D": return "动车";
    case "C": return "城际";
    case "Z": return "直达特快";
    case "T": return "特快";
    case "K": return "快速";
    case "Y": return "旅游列车";
    case "S": return "市郊列车";
    case "L": return "临时旅客列车";
    default: return /^\d/.test(trainNumber) ? "普快" : "其他";
  }
}

/** 卧铺席别 —— 有卧铺才谈得上「躺一夜」这种体验。 */
const SLEEPER_SEATS = ["硬卧", "软卧", "高级软卧", "动卧", "一等卧", "二等卧"];

export function sleeperSeats(train: DirectTrain): string[] {
  return train.fares
    .filter((f) => SLEEPER_SEATS.some((s) => f.seatName.includes(s)))
    .map((f) => f.seatName);
}

/** 等效时速（km/h）。明显偏低 = 慢车，本身就是一种体验。 */
function equivalentSpeed(distanceMeters: number, durationMinutes: number): number {
  if (durationMinutes <= 0) return 0;
  return (distanceMeters / 1000) / (durationMinutes / 60);
}

/**
 * 这趟车「有没有故事」。没有故事的就不该进体验库 ——
 * 一趟 4 小时的 G 车不是体验，是交通工具。
 */
function isNoteworthy(
  train: DirectTrain, category: string, speed: number, categoryShare: number,
): boolean {
  if (category === "普快" || category === "旅游列车") return true;         // 绿皮本身就稀有
  if (sleeperSeats(train).length > 0 && crossesMidnight(train.departTime, train.durationMinutes)) {
    return true;                                                           // 夕发朝至躺一夜
  }
  if (train.durationMinutes >= 12 * 60) return true;                       // 超长途
  // ★ 慢必须**同时**够长才算体验。
  //   实测重庆→成都的 K1257 只跑 4 小时、等效时速 66，光看时速会被判成「慢车」——
  //   但 4 小时的车不是体验，只是一个慢一点的选项。
  if (speed > 0 && speed < 70 && train.durationMinutes >= SLOW_JOURNEY_MIN_MINUTES) return true;
  // ★ 短途支线上，「这条线 30 趟车里只有 1 趟不是高铁」本身就是看点。
  //   没有这条，杭州周边的老式车全都会因为跑不满 6 小时而被筛掉，
  //   于是只剩下「怎么从西安到杭州」——正是测试题 1 失败的原因。
  if (categoryShare <= RARE_CATEGORY_SHARE) return true;
  return false;
}

export const railSource: ExperienceSource = {
  name: "rail",
  description: "把 12306 车次重组成「值得专程坐一次」的铁路体验",
  produces: ["rail"],

  // 至少要有两个锚点才谈得上「坐一段」
  applies: (ctx) => ctx.routeAnchors.length >= 2,

  async run(ctx: ExperienceSourceContext) {
    const drafts: ExperienceDraft[] = [];

    // ── 要探哪些段 ──
    type Leg = { from: Anchor; to: Anchor };
    const legs: Leg[] = [];

    // ① 干线：相邻锚点两两成段 —— 这是「怎么到」
    for (let i = 0; i < ctx.routeAnchors.length - 1; i++) {
      legs.push({ from: ctx.routeAnchors[i], to: ctx.routeAnchors[i + 1] });
    }

    // ② 目的地周边 —— 这是「到了之后有什么铁道可玩」
    //
    // ★ 测试题 1 就败在缺这一步：铁道迷问「杭州**附近**」，
    //   我们只给了西安→杭州的长途车（怎么到），而他要的是
    //   千岛湖支线、老站、市郊线这些周边的东西。
    //   支线体验按定义就不在用户的干线上，不主动去探就永远看不见。
    const destination = ctx.routeAnchors[ctx.routeAnchors.length - 1];
    if (destination) {
      const nearby = await nearbyCitiesOf(destination.name, {
        radiusMeters: NEARBY_RADIUS_METERS, limit: NEARBY_PROBE_LIMIT,
      });
      for (const n of nearby) legs.push({ from: destination, to: n });
    }

    // 并发跑，单段失败不影响其余
    const settled = await Promise.allSettled(legs.map(async (leg) => ({
      leg,
      trains: await searchDirectTrains({
        date: ctx.date, fromCity: leg.from.name, toCity: leg.to.name, limit: SAMPLE_LIMIT,
      }),
    })));

    for (const result of settled) {
      if (result.status !== "fulfilled") continue;
      const { leg: { from, to }, trains } = result.value;
      if (trains.length < 2) continue; // 样本太小算不出频次稀缺度

      const distanceMeters = haversine(from.location, to.location);

      // ★ 频次稀缺度：先统计这条线上各车型各有多少趟
      const countByCategory = new Map<string, number>();
      for (const t of trains) {
        const c = trainCategory(t.trainNumber);
        countByCategory.set(c, (countByCategory.get(c) ?? 0) + 1);
      }

      for (const train of trains) {
        const category = trainCategory(train.trainNumber);
        const speed = equivalentSpeed(distanceMeters, train.durationMinutes);
        const categoryShare = (countByCategory.get(category) ?? 1) / trains.length;
        if (!isNoteworthy(train, category, speed, categoryShare)) continue;

        const sleepers = sleeperSeats(train);
        const overnight = crossesMidnight(train.departTime, train.durationMinutes);
        const hours = train.durationMinutes / 60;
        const cheapest = train.fares.filter((f) => f.bookable)
          .sort((a, b) => a.priceCents - b.priceCents)[0];

        drafts.push({
          id: `rail:${train.trainNumber}:${from.name}-${to.name}`,
          domain: "rail",
          title: `${train.trainNumber} ${from.name}→${to.name}`
            + `：${category}，${formatDuration(train.durationMinutes)}`
            + (overnight && sleepers.length ? "，夕发朝至" : ""),
          modality: sleepers.length ? sleepers.join(" / ") : "坐席",
          // 车次每天都开，没有季节窗口。★ 拿不到就是 always，不编。
          window: { kind: "always" },
          facts: {
            车次: train.trainNumber,
            车型: category,
            出发: train.departTime,
            到达: train.arriveTime,
            历时分钟: train.durationMinutes,
            直线里程公里: Math.round(distanceMeters / 1000),
            等效时速: Math.round(speed),
            ...(sleepers.length ? { 卧铺席别: sleepers.join("/") } : {}),
            ...(overnight ? { 跨夜: "是" } : {}),
            ...(cheapest ? { 最低票价元: Math.round(cheapest.priceCents / 100) } : {}),
            [`本线${category}趟数`]: countByCategory.get(category) ?? 0,
            本线总趟数: trains.length,
          },
          anchors: [from.location, to.location],
          valueSignals: {
            // 越少见越稀缺，自校准，不需要维护车型等级表
            frequency: { seen: countByCategory.get(category) ?? 1, total: trains.length },
            // 独特性：这段路本身的不可替代性 —— 长途 + 慢 = 别处复制不了
            uniqueness: Math.min(1, (hours / 24) * 0.6 + (speed > 0 && speed < 70 ? 0.4 : 0)),
            // ★ 「即将停运」需要跨期时刻表快照才能判定，v0 拿不到，
            //   所以这里**留空**而不是猜一个值。宁可少算稀缺度，不可编造。
          },
          trust: {
            source: "12306",
            confidence: 1,      // 官方售票系统，最高可信度
            fetchedAt: train.fetchedAt,
            sponsored: false,   // ★ 12306 不接广告；必填字段，不允许省略
          },
        });
      }
    }

    // 同一车次可能在多段里重复出现，按 id 去重
    const byId = new Map(drafts.map((d) => [d.id, d]));
    const scored = [...byId.values()].map(finalize)
      .sort((a, b) => b.value.score - a.value.score);

    // ★ 同一车型在同一段上只留少数代表。
    //   探针实测北京→上海有 5 趟动卧，频次稀缺度完全相同（0.91），
    //   全放出来就是 5 张几乎一样的卡片 —— 用户要选的是「坐不坐动卧」，
    //   不是「坐 D5 还是 D7」。留 2 趟给他挑发车时间就够了。
    const perCategory = new Map<string, number>();
    const experiences: typeof scored = [];
    for (const e of scored) {
      const key = `${e.facts.车型}:${e.anchors.map((a) => `${a.lng},${a.lat}`).join("-")}`;
      const seen = perCategory.get(key) ?? 0;
      if (seen >= MAX_PER_CATEGORY) continue;
      perCategory.set(key, seen + 1);
      experiences.push(e);
      if (experiences.length >= ctx.limit) break;
    }

    return { experiences };
  },
};
