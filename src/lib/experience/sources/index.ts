import type {
  Experience, ExperienceSource, ExperienceSourceContext,
} from "../types";
import { railSource } from "./rail";
import { localSource } from "./local";
import { seedSource } from "./seed";

/**
 * 体验源注册表。
 *
 * 结构与 `src/lib/pipeline/intercity/index.ts` 完全一致：
 * 各源各自产候选，最后统一打分；加一个新源 = 加一个文件 + 在这里注册。
 * 不用级联——级联会停在第一个「够用」的源上而错过更好的。
 */
export const SOURCES: ExperienceSource[] = [
  railSource,  // 把 12306 车次数据重组成体验（不是查票，是查「值不值得专程坐」）
  localSource, // 目的地的在地体验：高德可核验营业时段里「错过就没了」的东西
  seedSource,  // 跨领域手工样本：验证 schema 扛得住非铁路领域
];

export interface DiscoveryResult {
  experiences: Experience[];
  /** 哪些源真的跑了，便于排查「为什么没结果」 */
  ranSources: string[];
}

/**
 * 发现候选体验。
 *
 * ★ 只负责「发现」，不负责「对谁合适」—— 那是 fit.ts 的事。
 *   这个分离是双分数模型的直接后果：Value 与用户无关所以可缓存，
 *   Fit 每个用户一份。混在一起就没法缓存了。
 */
export async function discoverExperiences(
  ctx: ExperienceSourceContext,
): Promise<DiscoveryResult> {
  const wanted = ctx.domains?.length ? new Set(ctx.domains) : null;

  // 领域不匹配的源直接跳过——省的是真实的第三方请求
  // （照 RouteStrategy.produces 的做法，声明式而不是每个源自己判断）
  const applicable = SOURCES.filter(
    (s) => (!wanted || s.produces.some((d) => wanted.has(d))) && s.applies(ctx),
  );

  const settled = await Promise.allSettled(applicable.map((s) => s.run(ctx)));

  const experiences: Experience[] = [];
  const ranSources: string[] = [];
  settled.forEach((r, i) => {
    const name = applicable[i].name;
    if (r.status === "fulfilled") {
      experiences.push(...r.value.experiences);
      ranSources.push(name);
    } else {
      // 单个源失败不该拖垮整次发现
      console.warn(`[m48] 体验源 ${name} 失败:`, r.reason?.message ?? r.reason);
    }
  });

  return { experiences, ranSources };
}
