import { get, nowIso, run, tx, uuid } from "@/lib/db";
import { AppError, WARNINGS, redactDetail } from "@/lib/errors";
import { releaseCredits, settleCredits } from "@/lib/credits/ledger";
import {
  getPlaceProvider, isLivePlaceData,
  type CityLocation, type RouteInfo, type VerifiedPlace,
} from "@/lib/providers/place";
import {
  callJson, estimateCostUsd, type ModelPlanConfig, type ModelUsage,
} from "@/lib/providers/model/deepseek";
import {
  estimateIntercityOption, estimateIntercityPrice, modeLabel, warningCodeFor,
  type IntercityMode,
} from "@/lib/providers/pricing/estimate";
import {
  ARRIVAL_BUFFER_MINUTES, DEPARTURE_BUFFER_MINUTES,
  RAIL_ACCESS_MINUTES, planIntercityLeg, type IntercityDecision,
} from "./intercity";
import { shiftClock } from "@/lib/time";
import {
  estimateCityMinutes, estimateRailMinutes, estimateTransitCostCents, haversine, pickCityMode, pickRailMode,
} from "@/lib/geo";
import {
  addDays, daysBetween, zSkeletonDraft, zDraftDay,
  type CitySegment, type DayPlan, type IntercityLeg, type PlanWarning,
  type StayRecommendation, type TripPlan, type TripRequest, type DataProvenance,
} from "@/lib/types/trip";
import { allocateDays } from "./day-allocation";
import { isRouteFeasible } from "./city-order";
import {
  buildDayPrompt, buildNearbyCityExpansionPrompt, buildSkeletonPrompt,
  SYSTEM_CITY_EXPANSION, SYSTEM_DAYS, SYSTEM_SKELETON,
} from "./prompts";
import { STAY_RATE, computeBudget, roomsFor } from "./rebudget";
import { hasFatal, needsRepair, validateAndFix, type ValidateContext } from "./validate";
import { critiquePlan } from "./critic";
import { checkDayLastBus, lastBusMessage } from "./last-bus";
import { loadDNA } from "@/lib/profile/store";
import { loadExcitedExperiences } from "@/lib/experience/store";
import { findCity, geocodeScope } from "@/lib/cities";
import {
  shouldExpandNearbyCities, verifyNearbyCitySuggestions, zNearbyCityExpansion,
} from "./city-expansion";
import { repairDuplicateActivities } from "./deduplicate";

/**
 * 生成管线（规格书 §7）。
 *
 * 本地版用进程内异步函数代替 Cloudflare Workflow：stage 写库、前端轮询。
 * 步骤划分与规格书一致，便于将来平移到 Workflows。
 *
 * ★ Credits 冻结在本函数【之前】的事务里已完成（见 api/generations）。
 *   本函数只负责生成与终态结算/释放，避免冻结泄漏。
 */

const MAX_POI_PER_CITY = 12;

/**
 * 低于这个直线距离不查航班：高铁的门到门时间基本都赢，查了纯属浪费配额。
 * 800km 附近是国内高铁与航空的分水岭（约 3.5 小时高铁 vs 门到门 4.5 小时航空）。
 */
const FLIGHT_MIN_METERS = 800_000;
/** 单次生成最多查几段航班 —— VariFlight 免费额度只有 100 次。 */
const MAX_FLIGHT_LOOKUPS = 4;
const STAGES = [
  "resolve_cities", "order_cities", "allocate_days", "fetch_pois",
  "gen_skeleton", "gen_days", "enrich", "fetch_transits",
  "validate", "repair", "compute_budget", "persist",
] as const;

function setStage(jobId: string, stage: (typeof STAGES)[number]) {
  const progress = Math.round(((STAGES.indexOf(stage) + 1) / STAGES.length) * 100);
  run("update generation_jobs set stage = ?, progress = ? where id = ?", stage, progress, jobId);
}

interface JobRow {
  id: string;
  user_id: string;
  quoted_credits: number;
  model_plan_id: string;
  model_id: string;
  trip_request: string;
}

interface PlanRow {
  model_id: string;
  thinking: number;
  config: string;
}

const usageAccumulator = (): ModelUsage & { costUsd: number } => ({
  inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedInputTokens: 0, costUsd: 0,
});

function accumulate(acc: ReturnType<typeof usageAccumulator>, usage: ModelUsage, modelId: string) {
  acc.inputTokens += usage.inputTokens;
  acc.outputTokens += usage.outputTokens;
  acc.reasoningTokens = (acc.reasoningTokens ?? 0) + (usage.reasoningTokens ?? 0);
  acc.cachedInputTokens = (acc.cachedInputTokens ?? 0) + (usage.cachedInputTokens ?? 0);
  acc.costUsd += estimateCostUsd(modelId, usage);
}

function clockMinutes(value: string): number {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function shiftedClock(value: string, deltaMinutes: number): string {
  const total = Math.max(0, Math.min(23 * 60 + 59, clockMinutes(value) + deltaMinutes));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}


interface RailDayConstraint {
  arriveTrainNumber?: string;
  departTrainNumber?: string;
  arriveTime?: string;
  departTime?: string;
  earliestActivityTime?: string;
  latestActivityEndTime?: string;
}

/** specialRequirements 的长度上限，避免体验清单把提示词撑爆。 */
const EXPERIENCE_REQUIREMENT_MAX_CHARS = 400;

/**
 * 把「想去」的体验并进 specialRequirements。
 *
 * ★ 地点类体验（吃的/摄影/节庆/二次元/户外）可以直接变成当日必排项。
 * ★ 铁路类体验是**交通**，锁定具体车次要改交通层——本轮明确不做。
 *   所以这里如实告诉用户「已记下，但这一轮不会锁定车次」，
 *   而不是假装安排上了。宁可少承诺，也不能让行程和承诺对不上。
 */
function buildRequestWithExperiences(
  request: TripRequest,
  excited: { experience: { domain: string; title: string; modality: string } }[],
  warnings: PlanWarning[],
): TripRequest {
  if (!excited.length) return request;

  const places = excited.filter((e) => e.experience.domain !== "rail");
  const rails = excited.filter((e) => e.experience.domain === "rail");

  if (rails.length) {
    warnings.push({
      code: "W-QUALITY", severity: "info",
      message: `你选的 ${rails.length} 个铁路体验（${rails.map((r) => r.experience.title).join("、")}）`
        + "已记录，但本次仍按门到门综合成本选车次，不会锁定指定车次。",
      refType: "global", refId: "experiences",
    });
  }

  if (!places.length) return request;

  const lines = places
    .map((p) => `必须安排：${p.experience.title}（${p.experience.modality}）`)
    .join("；");
  const merged = [request.specialRequirements?.trim(), lines]
    .filter(Boolean).join("；").slice(0, EXPERIENCE_REQUIREMENT_MAX_CHARS);

  warnings.push({
    code: "W-QUALITY", severity: "info",
    message: `已按你选的 ${places.length} 个体验安排行程：`
      + places.map((p) => p.experience.title).join("、"),
    refType: "global", refId: "experiences",
  });

  return { ...request, specialRequirements: merged };
}

/** 入口。由 POST /api/generations 以 fire-and-forget 方式调用。 */
export async function runGeneration(jobId: string): Promise<void> {
  const job = get<JobRow>("select * from generation_jobs where id = ?", jobId);
  if (!job) return;

  run(
    "update generation_jobs set status = 'running', started_at = ? where id = ? and status = 'queued'",
    nowIso(), jobId,
  );

  const usage = usageAccumulator();
  try {
    const request = JSON.parse(job.trip_request) as TripRequest;
    const planRow = get<PlanRow>("select model_id, thinking, config from model_plans where id = ?", job.model_plan_id);
    if (!planRow) throw new AppError("E-QUOTE-003");

    const cfg = JSON.parse(planRow.config) as { timeoutMs?: number; maxTokens?: number };
    const modelPlan: ModelPlanConfig = {
      modelId: planRow.model_id,
      thinking: planRow.thinking === 1,
      timeoutMs: cfg.timeoutMs ?? 120_000,
      maxTokens: cfg.maxTokens ?? 8000,
    };

    const plan = await buildPlan(jobId, job.user_id, request, modelPlan, job.model_plan_id, usage);

    // 终态：写行程 + 结算 Credits + 更新任务，必须是一个原子块
    // （否则会出现"有行程但没扣费"或反之）
    const itineraryId = uuid();
    const ts = nowIso();
    tx(() => {
      run(
        `insert into itineraries
           (id, user_id, generation_job_id, trip_request, trip_plan, budget_mode, created_at, updated_at)
         values (?,?,?,?,?,?,?,?)`,
        itineraryId, job.user_id, jobId, job.trip_request,
        JSON.stringify(plan), plan.summary.budgetMode, ts, ts,
      );
      settleCredits(job.user_id, jobId, job.quoted_credits);
      run(
        `update generation_jobs
            set status='succeeded', stage='persist', progress=100, itinerary_id=?, finished_at=?,
                input_tokens=?, output_tokens=?, reasoning_tokens=?, cached_input_tokens=?, provider_cost_usd=?
          where id = ?`,
        itineraryId, ts, usage.inputTokens, usage.outputTokens,
        usage.reasoningTokens, usage.cachedInputTokens, usage.costUsd, jobId,
      );
    });
  } catch (err) {
    const code = err instanceof AppError ? err.code : "E-INTERNAL-001";
    // ★ 落库的原因必须先抹密钥：高德把 key 放在 query string 里，
    //   带 URL 的报错不处理就会把它抄进数据库。
    const detail = redactDetail(
      err instanceof AppError ? err.detail : err instanceof Error ? err.message : String(err),
    );
    console.error(`[m48] generation ${jobId} failed: ${code}`, detail ?? "");

    // 失败即释放冻结（规格书 §7.2）。释放是幂等的。
    // 任何失败原因都退回——错误码表里的 refund 标记只用于向用户展示文案。
    releaseCredits(job.user_id, jobId, job.quoted_credits);
    run(
      `update generation_jobs
          set status='failed', error_code=?, error_detail=?, finished_at=?,
              input_tokens=?, output_tokens=?, reasoning_tokens=?, cached_input_tokens=?, provider_cost_usd=?
        where id = ?`,
      code, detail, nowIso(), usage.inputTokens, usage.outputTokens,
      usage.reasoningTokens, usage.cachedInputTokens, usage.costUsd, jobId,
    );
  }
}

async function buildPlan(
  jobId: string,
  userId: string,
  rawRequest: TripRequest,
  modelPlan: ModelPlanConfig,
  modelPlanId: string,
  usage: ReturnType<typeof usageAccumulator>,
): Promise<TripPlan> {
  const provider = getPlaceProvider();
  const warnings: PlanWarning[] = [];

  // ── 旅行基因（Traveler DNA）──
  // ★ 只取 P1 硬需求。兴趣权重、节奏这类偏好由前端预填进表单，
  //   用户能看见也能改；在这里偷偷叠加会让「表单显示什么就生成什么」不再成立。
  const dna = loadDNA(userId);
  const avoidModes = dna.constraints.avoidModes;

  // ── 用户点过「想去」的体验 ──
  //
  // ★ 这是整条产品线的收口：路线不是核心数据，
  //   路线是**若干他真正心动的体验被交通网络连接后的结果**。
  //   所以这些体验在这里变成硬性要求，而不是可选装饰。
  //
  // ★ 只在这里改写 specialRequirements，让它自然流经骨架与分日两轮提示词，
  //   **完全不碰 `intercity/`** —— 交通层已经建好了，本轮只做「接上」。
  const excited = loadExcitedExperiences(userId);
  const request = buildRequestWithExperiences(rawRequest, excited, warnings);
  const totalDays = daysBetween(request.startDate, request.endDate);

  // ── Step 1: resolve_cities ──
  setStage(jobId, "resolve_cities");
  let ordered = [...request.cities].sort((a, b) => a.order - b.order);
  const preResolved = new Map<string, CityLocation>();

  // 只有用户显式勾选后才让模型建议周边城市。模型的输出不是事实：正式加入前还要
  // 通过全国行政区划城市库、地点数据源地理编码和 350km 距离三重校验。
  if (shouldExpandNearbyCities(request, totalDays)) {
    const baseRequested = ordered[0];
    const baseOfficial = findCity(baseRequested.name);
    const baseLocation = await provider.geocodeCity(baseOfficial?.name ?? baseRequested.name);
    preResolved.set(baseRequested.name, baseLocation);
    const maxCities = totalDays >= 8 ? 2 : 1;

    try {
      const expansionRes = await callJson(
        modelPlan,
        SYSTEM_CITY_EXPANSION,
        buildNearbyCityExpansionPrompt({
          baseCity: baseOfficial?.name ?? baseRequested.name,
          originCity: request.originCity,
          returnCity: request.returnCity,
          totalDays,
          maxCities,
          interests: request.interests,
          specialRequirements: request.specialRequirements,
        }),
      );
      accumulate(usage, expansionRes.usage, modelPlan.modelId);
      const proposed = zNearbyCityExpansion.safeParse(expansionRes.data);
      const excludedCodes = new Set(
        [...ordered.map((city) => city.name), request.originCity, request.returnCity]
          .map((name) => findCity(name)?.code)
          .filter((code): code is string => Boolean(code)),
      );
      const expanded = proposed.success
        ? await verifyNearbyCitySuggestions({
            baseLocation,
            suggestions: proposed.data.cities,
            excludedCodes,
            maxCities,
            geocode: (name) => provider.geocodeCity(name),
          })
        : [];

      if (expanded.length) {
        ordered = [
          ...ordered,
          ...expanded.map(({ city }, index) => ({
            name: city.name,
            cityCode: city.code,
            order: ordered.length + index,
          })),
        ];
        for (const item of expanded) preResolved.set(item.city.name, item.location);
        warnings.push({
          code: "W-CITY-EXPANDED",
          severity: "info",
          message: `已按你的授权将旅游范围扩展到${expanded.map((item) => `「${item.city.name}」`).join("、")}；候选均通过官方城市库、地理编码与 350km 距离核验。`,
          refType: null,
          refId: null,
        });
      } else {
        warnings.push({
          code: "W-CITY-EXPANSION-SKIPPED",
          severity: "info",
          message: "未找到同时通过官方城市库、地理编码与 350km 距离核验的周边城市，保留原单城行程。",
          refType: null,
          refId: null,
        });
      }
    } catch (error) {
      console.warn("[m48] nearby-city expansion skipped", error instanceof Error ? error.message : error);
      warnings.push({
        code: "W-CITY-EXPANSION-SKIPPED",
        severity: "info",
        message: "周边城市建议暂时无法完成可靠核验，已安全保留原单城行程。",
        refType: null,
        refId: null,
      });
    }
  }

  const originLoc = await provider.geocodeCity(request.originCity);
  const returnLoc = await provider.geocodeCity(request.returnCity);
  const cityLocs: CityLocation[] = [];
  const areaByCity = new Map<string, { areaName: string; areaCode: string }>();
  for (const requestedCity of ordered) {
    const base = preResolved.get(requestedCity.name)
      ?? await provider.geocodeCity(requestedCity.name);
    if (!requestedCity.areaName || !requestedCity.areaCode) {
      cityLocs.push(base);
      continue;
    }

    let scoped = base;
    try {
      scoped = await provider.geocodeCity(
        geocodeScope(requestedCity.cityCode, requestedCity.areaName),
      );
    } catch (error) {
      // 离线 seed 只认识少量城市；允许它继续用城市中心，随后会按地址做区县过滤。
      if (provider.sourceType === "live") throw error;
    }
    const areaAdcode = /^\d{6}$/u.test(requestedCity.areaCode)
      ? requestedCity.areaCode
      : scoped.adcode;
    const location = scoped === base ? base.location : scoped.location;
    const resolved = { ...base, adcode: areaAdcode, location };
    cityLocs.push(resolved);
    areaByCity.set(resolved.name, {
      areaName: requestedCity.areaName,
      areaCode: requestedCity.areaCode,
    });
  }

  // ── Step 2: order_cities（用户顺序为准，此处只算段时长）──
  setStage(jobId, "order_cities");
  const chain = [originLoc, ...cityLocs, returnLoc];
  const legInfos: RouteInfo[] = [];
  for (let i = 0; i < chain.length - 1; i++) {
    legInfos.push(await provider.getIntercityRoute(chain[i].location, chain[i + 1].location));
  }
  const totalIntercityMinutes = legInfos.reduce((s, l) => s + l.durationMinutes, 0);
  if (!isRouteFeasible(totalIntercityMinutes, totalDays)) {
    warnings.push({
      code: "W-ROUTE-INFEASIBLE", severity: "warn",
      message: WARNINGS["W-ROUTE-INFEASIBLE"], refType: null, refId: null,
    });
  }

  // ── Step 4: fetch_pois（先取 POI，天数分配需要 POI 数量）──
  setStage(jobId, "fetch_pois");
  const poiByCity = new Map<string, VerifiedPlace[]>();
  for (const loc of cityLocs) {
    let pois = await provider.searchPois(loc, request.interests, MAX_POI_PER_CITY);
    const selectedArea = areaByCity.get(loc.name);
    if (selectedArea && provider.sourceType === "seed") {
      // seed 没有区县 API：只保留地址明确落在所选区县的条目，绝不把全市 POI
      // 伪装成精确区县结果。
      pois = pois.filter((poi) => poi.address.includes(selectedArea.areaName));
    }
    if (pois.length < 2) throw new AppError("E-PLACE-002", loc.name);
    poiByCity.set(loc.name, pois);
  }

  // ── Step 3: allocate_days ──
  setStage(jobId, "allocate_days");
  const wanted = new Set(request.interests);
  const alloc = allocateDays(
    cityLocs.map((loc) => {
      const pois = poiByCity.get(loc.name)!;
      const matched = pois.filter((p) => p.tags.some((t) => wanted.has(t))).length;
      return {
        cityName: loc.name,
        tier: loc.tier,
        poiCount: pois.length,
        interestMatchRatio: pois.length ? matched / pois.length : 0,
      };
    }),
    totalDays,
    legInfos.map((l) => l.durationMinutes),
  );

  // 逐城分配具体日期
  let cursor = 1;
  const citySegments: CitySegment[] = cityLocs.map((loc, i) => {
    const count = alloc.dayCounts[i];
    const dayIndexes = Array.from({ length: count }, (_, k) => cursor + k);
    cursor += count;
    const arriveDate = addDays(request.startDate, dayIndexes[0] - 1);
    const departDate = addDays(request.startDate, dayIndexes[dayIndexes.length - 1] - 1);
    return {
      index: i,
      cityName: loc.name,
      ...areaByCity.get(loc.name),
      adcode: loc.adcode,
      location: loc.location,
      cityTier: loc.tier,
      arriveDate,
      departDate,
      nights: i === cityLocs.length - 1 ? Math.max(0, count - 1) : count,
      dayIndexes,
    };
  });

  // 每段城际交通落在哪一天：leg 0 在第 1 天出发，中间段在目的城的首日出发，
  // 末段在最后一天返程。这些日期要少排活动（见 buildDayPrompt / V-DAY-03）。
  const legDayIndex: number[] = chain.slice(0, -1).map((_, i) => {
    if (i === 0) return 1;
    if (i === chain.length - 2) return totalDays;
    return citySegments[i]?.dayIndexes[0] ?? 1;
  });
  const travelMinutesByDay = new Map<number, number>();

  // ── 逐段规划跨城交通 ──
  //
  // ★ 交给策略注册表：每个「技能」各自产候选（直达车次、夕发朝至卧铺、
  //   直飞、邻近机场、中转航班），最后按广义成本统一排序。
  //   用级联会停在第一个可接受的方案上而错过更好的；打分则让
  //   穷游/舒适只是一组权重差异，加新技能也不用改比较逻辑。
  const decisions: (IntercityDecision | null)[] = [];
  let flightQuotaLeft = MAX_FLIGHT_LOOKUPS;
  for (let i = 0; i < chain.length - 1; i++) {
    const isReturnLeg = i === chain.length - 2;
    // 夕发朝至省下的是【目的城】那一晚的住宿
    const destTier = citySegments.find((s) => s.cityName === chain[i + 1].name)?.cityTier ?? "t2";
    const hotelNightCents = STAY_RATE[destTier][request.budgetMode]
      * roomsFor(request.travelers.count);

    const decision = await planIntercityLeg({
      from: chain[i],
      to: chain[i + 1],
      date: addDays(request.startDate, legDayIndex[i] - 1),
      travelers: request.travelers.count,
      budgetMode: request.budgetMode,
      distanceMeters: legInfos[i].distanceMeters,
      isReturnLeg,
      hotelNightCents,
      flightQuotaLeft,
      avoidModes,
    });
    decisions.push(decision);
    flightQuotaLeft -= decision?.flightLookupsUsed ?? 0;
  }

  // 当天的活动时间窗：多段候选要取【第一段出发】与【最后一段到达】
  const railConstraintsByDay = new Map<number, RailDayConstraint>();
  decisions.forEach((decision, i) => {
    if (!decision?.winner) return;
    const w = decision.winner;
    const dayIndex = legDayIndex[i];
    const current = railConstraintsByDay.get(dayIndex) ?? {};
    const ref = w.segments.map((s) => s.ref).filter(Boolean).join(" + ") || w.mode;

    if (i === chain.length - 2) {
      const latest = shiftClock(w.departTime, -DEPARTURE_BUFFER_MINUTES[w.kind]);
      railConstraintsByDay.set(dayIndex, {
        ...current,
        departTrainNumber: ref,
        departTime: w.departTime,
        // 缓冲后落到前一天，说明当天根本排不下活动
        latestActivityEndTime: latest.dayOffset < 0 ? "00:00" : latest.time,
      });
    } else if (w.arriveDayOffset > 0) {
      // ★ 夕发朝至：出发当天整天都还没到目的城，那天不能安排目的城的行程。
      //   把到达约束挪到【真正到达的那一天】，否则会出现
      //   「21:15 从上海发车」却在同一天 10:30 逛故宫这种不可能的安排。
      railConstraintsByDay.set(dayIndex, {
        ...current,
        departTrainNumber: ref,
        departTime: w.departTime,
        latestActivityEndTime: "00:00", // 当天在路上，目的城无行程
      });
      const arrivalDay = dayIndex + w.arriveDayOffset;
      const arrivalCurrent = railConstraintsByDay.get(arrivalDay) ?? {};
      const earliest = shiftClock(w.arriveTime, ARRIVAL_BUFFER_MINUTES[w.kind]);
      railConstraintsByDay.set(arrivalDay, {
        ...arrivalCurrent,
        arriveTrainNumber: ref,
        arriveTime: w.arriveTime,
        earliestActivityTime: earliest.time,
      });
    } else {
      const earliest = shiftClock(w.arriveTime, ARRIVAL_BUFFER_MINUTES[w.kind]);
      railConstraintsByDay.set(dayIndex, {
        ...current,
        arriveTrainNumber: ref,
        arriveTime: w.arriveTime,
        earliestActivityTime: earliest.time,
      });
    }
  });

  // 每段占用当天多少时间：门到门时长（含进出站/机场两端与地面接驳）。
  // ★ 不能回落到 legInfos[i].durationMinutes —— 那是按 pickIntercityMode 算的，
  //   长距离会当成航班（600km/h），给一段「高铁」配上飞机时长。
  const legMinutes: number[] = legDayIndex.map((_, i) =>
    decisions[i]?.winner?.doorToDoorMinutes
    ?? estimateRailMinutes(legInfos[i].distanceMeters) + RAIL_ACCESS_MINUTES,
  );

  legDayIndex.forEach((dayIdx, i) => {
    if (legMinutes[i] >= 120) {
      travelMinutesByDay.set(dayIdx, (travelMinutesByDay.get(dayIdx) ?? 0) + legMinutes[i]);
    }
  });

  // ── Step 5: gen_skeleton ──
  setStage(jobId, "gen_skeleton");
  const stayHints = cityLocs.map((loc) => ({
    cityName: loc.name,
    areaName: areaByCity.get(loc.name)?.areaName,
    areas: areaByCity.has(loc.name)
      ? [areaByCity.get(loc.name)!.areaName]
      : provider.stayAreas(loc).map((a) => a.name),
  }));
  const skeletonPrompt = buildSkeletonPrompt({
    request,
    totalDays,
    orderedCities: citySegments.map((s) => ({
      cityName: s.cityName,
      areaName: s.areaName,
      dayCount: s.dayIndexes.length,
      nights: s.nights,
      poiHighlights: (poiByCity.get(s.cityName) ?? []).slice(0, 5).map((p) => p.name),
    })),
    legs: chain.slice(0, -1).map((from, i) => ({
      fromCity: from.name,
      toCity: chain[i + 1].name,
      durationMinutes: legMinutes[i],
      suggestedMode: (() => {
        const w = decisions[i]?.winner;
        if (!w) return "火车（铁路估算）";
        const refs = w.segments.map((s) => s.ref).filter(Boolean).join(" + ");
        const label = w.kind === "flight" ? "飞机" : w.kind === "mixed" ? "地面接驳 + 飞机" : "火车";
        return `${label} ${refs}（门到门 ${w.doorToDoorMinutes} 分钟`
          + `${w.savesHotelNight ? "，夕发朝至省一晚住宿" : ""}）`;
      })(),
    })),
    stayAreaHints: stayHints,
  });

  const skeletonRes = await callJson(modelPlan, SYSTEM_SKELETON, skeletonPrompt);
  accumulate(usage, skeletonRes.usage, modelPlan.modelId);
  const skeleton = zSkeletonDraft.safeParse(skeletonRes.data);
  const themes = new Map<number, string>();
  const stayAreas = new Map<string, { areaName: string; areaReason: string }>();
  if (skeleton.success) {
    for (const t of skeleton.data.dayThemes) themes.set(t.dayIndex, t.theme);
    for (const s of skeleton.data.stays) {
      stayAreas.set(s.cityName, { areaName: s.areaName, areaReason: s.areaReason });
    }
  }
  // 用户指定区县是硬范围，优先级高于模型给出的住宿商圈建议。
  for (const segment of citySegments) {
    if (!segment.areaName) continue;
    stayAreas.set(segment.cityName, {
      areaName: segment.areaName,
      areaReason: `按你指定的 ${segment.areaName} 范围安排，减少跨区往返`,
    });
  }
  const title = skeleton.success
    ? skeleton.data.title
    : `${citySegments.map((s) => s.cityName).join("—")} ${totalDays} 日行程`;

  // ── Step 6: gen_days（按城市分批）──
  setStage(jobId, "gen_days");
  const days: DayPlan[] = [];
  for (const seg of citySegments) {
    const candidates = poiByCity.get(seg.cityName)!;
    // 距市中心的距离让模型能把同一天的景点聚在一起，避免出现
    // "八达岭长城 + 颐和园" 这类单程两小时的组合
    const distanceFromCenterKm = new Map(
      candidates.map((c) => [c.poiId, haversine(seg.location, c.location) / 1000]),
    );
    const dayPrompt = buildDayPrompt({
      request,
      cityName: seg.cityName,
      areaName: seg.areaName,
      distanceFromCenterKm,
      dayEntries: seg.dayIndexes.map((di) => ({
        dayIndex: di,
        date: addDays(request.startDate, di - 1),
        theme: themes.get(di) ?? null,
        travelMinutes: travelMinutesByDay.get(di) ?? 0,
        ...railConstraintsByDay.get(di),
      })),
      candidates,
    });
    const res = await callJson(modelPlan, SYSTEM_DAYS, dayPrompt);
    accumulate(usage, res.usage, modelPlan.modelId);

    const raw = (res.data as { days?: unknown[] }).days ?? [];
    for (const entry of raw) {
      const parsed = zDraftDay.safeParse(entry);
      if (!parsed.success) continue;
      const d = parsed.data;
      if (!seg.dayIndexes.includes(d.dayIndex)) continue;
      days.push({
        dayIndex: d.dayIndex,
        date: addDays(request.startDate, d.dayIndex - 1),
        cityName: seg.cityName,
        theme: d.theme,
        activities: d.activities.map((a) => ({
          ...a,
          location: { lng: 0, lat: 0 }, // enrich 阶段回填
          address: "",
          amapUri: "",
        })),
        transits: [],
        dailyTotalMinutes: 0,
        dailyCostCents: 0,
        notes: d.notes.slice(0, 3),
      });
    }
  }
  if (!days.length) throw new AppError("E-MODEL-003", "no days produced");

  // ★ 补齐模型漏掉的日期。
  //   模型偶尔会少给一天（尤其是交通时间窗把当天压得排不下活动时），
  //   而 V-COVER-01 对缺失日期是硬失败 —— 整次生成作废、Credits 退回、用户白等。
  //   一天没有活动是合理输出（当天在赶路），缺一天则不是。这里按城市归属补空日，
  //   把「模型少写了一天」降级成「这天没安排」，而不是让整个行程失败。
  const producedDays = new Set(days.map((d) => d.dayIndex));
  for (const seg of citySegments) {
    for (const dayIndex of seg.dayIndexes) {
      if (producedDays.has(dayIndex)) continue;
      days.push({
        dayIndex,
        date: addDays(request.startDate, dayIndex - 1),
        cityName: seg.cityName,
        theme: null,
        activities: [],
        transits: [],
        dailyTotalMinutes: 0,
        dailyCostCents: 0,
        notes: ["当天主要用于城际交通，未安排景点。"],
      });
    }
  }

  // 模型只能建议；12306 时刻是硬约束。确定性移除赶不上火车或尚未到站的活动。
  for (const day of days) {
    const rail = railConstraintsByDay.get(day.dayIndex);
    if (!rail) continue;
    if (rail.earliestActivityTime) {
      const earliest = clockMinutes(rail.earliestActivityTime);
      day.activities = day.activities.filter((activity) => clockMinutes(activity.startTime) >= earliest);
      day.notes.unshift(`${rail.arriveTrainNumber} ${rail.arriveTime} 到站，活动从 ${rail.earliestActivityTime} 后开始。`);
    }
    if (rail.latestActivityEndTime) {
      const latest = clockMinutes(rail.latestActivityEndTime);
      day.activities = day.activities.filter(
        (activity) => clockMinutes(activity.startTime) + activity.durationMinutes <= latest,
      );
      day.notes.unshift(`${rail.departTrainNumber} ${rail.departTime} 发车，活动须在 ${rail.latestActivityEndTime} 前结束。`);
    }
    day.notes = day.notes.slice(0, 3);
  }

  // 模型一旦重复安排 POI，立刻用同城未使用且已核验的候选替换；没有候选才删除。
  // 放在 enrich 和 fetch_transits 之前，确保替换项的详情、路线与预算全部重新计算。
  repairDuplicateActivities(days, poiByCity);

  // ── Step 7: enrich（服务端回填坐标/地址/链接，覆盖模型给的任何值）──
  setStage(jobId, "enrich");
  const poiIndex = new Map<string, VerifiedPlace>();
  for (const list of poiByCity.values()) for (const p of list) poiIndex.set(p.poiId, p);

  for (const day of days) {
    day.activities = day.activities.filter((a) => poiIndex.has(a.poiId));
    for (const a of day.activities) {
      const poi = poiIndex.get(a.poiId)!;
      a.name = poi.name;
      a.category = poi.category || a.category;
      a.location = poi.location;
      a.address = poi.address;
      a.amapUri = `https://uri.amap.com/marker?position=${poi.location.lng},${poi.location.lat}&name=${encodeURIComponent(poi.name)}`;
      if (poi.ticketCents > 0) a.ticketCents = poi.ticketCents;
    }
  }

  // ── Step 8: fetch_transits ──
  setStage(jobId, "fetch_transits");
  for (const day of days) {
    day.transits = [];
    for (let i = 0; i < day.activities.length - 1; i++) {
      const from = day.activities[i].location;
      const to = day.activities[i + 1].location;
      const meters = haversine(from, to);
      const mode = pickCityMode(meters, request.budgetMode);
      let durationMinutes: number;
      let distanceMeters = meters;
      let sourceType: "live" | "estimate" = "estimate";
      let routeProvider = "estimate";
      let fetchedAt = nowIso();
      try {
        const info = await provider.getCityRoute(from, to, mode);
        durationMinutes = info.durationMinutes;
        distanceMeters = info.distanceMeters;
        sourceType = info.sourceType === "live" ? "live" : "estimate";
        routeProvider = info.provider;
        fetchedAt = info.fetchedAt;
      } catch {
        durationMinutes = estimateCityMinutes(mode, meters);
      }
      day.transits.push({
        fromOrder: day.activities[i].order,
        toOrder: day.activities[i + 1].order,
        mode,
        durationMinutes,
        distanceMeters,
        costCents: estimateTransitCostCents(mode, distanceMeters, request.travelers.count),
        sourceType,
        provider: routeProvider,
        fetchedAt,
      });
    }
  }

  // ── 末班车检查 ──
  //
  // ★ 「确定性负责安全」里最实在的一条：活动 22:40 结束、末班车 22:15 收班，
  //   用户到了现场才发现就晚了。只查**收得晚**的那几天，白天结束的没有风险，
  //   为它花配额纯属浪费（高德对个人开发者有 QPS 限制）。
  for (const day of days) {
    try {
      const segment = citySegments.find((s) => s.cityName === day.cityName);
      const result = await checkDayLastBus(day, segment);
      if (!result) continue;
      const message = lastBusMessage(result);
      if (!message) continue;
      warnings.push({
        code: "W-LASTBUS",
        // 查不到只是提醒，确定赶不上才是警告 —— 两者不能混为一谈
        severity: result.check.unknown ? "info" : "warn",
        message,
        refType: "day",
        refId: String(day.dayIndex),
      });
    } catch {
      // 末班车查不到不该让整次生成失败
    }
  }

  // ── 跨城交通条目 ──
  const intercityLegs: IntercityLeg[] = chain.slice(0, -1).map((from, i) => {
    const to = chain[i + 1];
    const info = legInfos[i];
    const departDate = addDays(request.startDate, legDayIndex[i] - 1);
    const decision = decisions[i];

    if (decision?.winner) {
      const w = decision.winner;
      const primaryOption = w.options[0];
      return {
        legIndex: i,
        fromCity: from.name,
        toCity: to.name,
        departDate,
        mode: w.mode,
        // 门到门时长：含进出站或机场两端耗时，日程据此留出时间
        durationMinutes: w.doorToDoorMinutes,
        distanceMeters: info.distanceMeters,
        occupiesDayIndex: w.doorToDoorMinutes >= 120 ? legDayIndex[i] : null,
        options: w.options.slice(0, 3),
        price: {
          label: `${from.name} → ${to.name}（${primaryOption.providerRef ?? w.mode}`
            + `${primaryOption.seatName ? ` ${primaryOption.seatName}` : ""}，${request.travelers.count} 人）`,
          amount: primaryOption.amount,
          sourceType: primaryOption.sourceType,
          provider: w.provider,
          fetchedAt: w.fetchedAt,
          refType: "leg",
          refId: String(i),
        },
        note: `${w.note} 选它的理由：${decision.reason}。`,
        // 纯乘坐时长（不含两端），供 UI 展示
        vehicleMinutes: w.vehicleMinutes,
        // 多段路线（邻近机场接驳、中转）在此展开，单段路线也保留便于统一渲染
        segments: w.segments.map((s) => ({
          kind: s.kind,
          ref: s.ref,
          fromName: s.fromName,
          toName: s.toName,
          departTime: s.departTime,
          arriveTime: s.arriveTime,
          durationMinutes: s.durationMinutes,
          seatName: s.seatName,
          note: s.note,
        })),
      } satisfies IntercityLeg;
    }

    const mode: IntercityMode = pickRailMode(info.distanceMeters);
    // ★ 用铁路系数估时长，不能沿用 info.durationMinutes ——
    //   那是 pickIntercityMode 算的，长距离会按航班速度给出时长（见 geo.ts 注释）
    const railMinutes = legMinutes[i];
    const amount = estimateIntercityPrice(mode, info.distanceMeters, request.travelers.count);

    // 被 P1 硬需求挡掉，和「查不到车次」是两回事，得分开告诉用户：
    // 前者是我们尊重了他的要求，后者是数据源没给结果。
    if (decision?.blockedByConstraint) {
      warnings.push({
        code: "W-CONSTRAINT-UNMET", severity: "warn",
        message: `${from.name} → ${to.name}：${decision.reason}。`
          + (avoidModes.includes(mode)
            // 连兜底方式本身都被排除了——绝不假装这是合规方案
            ? `下面的 ${modeLabel(mode)} 估算不符合你的要求，请自行安排这一段。`
            : `已改用 ${modeLabel(mode)} 估算。`),
        refType: "leg", refId: String(i),
      });
    } else {
      const code = warningCodeFor(mode);
      warnings.push({
        code, severity: "info",
        message: `${from.name} → ${to.name}：${WARNINGS[code as keyof typeof WARNINGS] ?? "价格为估算值"}`,
        refType: "leg", refId: String(i),
      });
    }
    return {
      legIndex: i,
      fromCity: from.name,
      toCity: to.name,
      departDate,
      mode,
      durationMinutes: railMinutes,
      distanceMeters: info.distanceMeters,
      occupiesDayIndex: railMinutes >= 120 ? legDayIndex[i] : null,
      options: [
        estimateIntercityOption(mode, info.distanceMeters, request.travelers.count,
          from.name, to.name, departDate),
      ],
      price: {
        label: `${from.name} → ${to.name}（${modeLabel(mode)}，${request.travelers.count} 人）`,
        amount,
        sourceType: "estimate",
        provider: "estimate",
        fetchedAt: nowIso(),
        refType: "leg",
        refId: String(i),
      },
      note: decision?.blockedByConstraint
        ? `${decision.reason}；下面只是距离估算，不代表可售班次。`
        : "本次未取得可售直达车次；仅保留铁路估算，不会改荐飞机或汽车。",
    };
  });

  // ── 住宿建议 ──
  const stays: StayRecommendation[] = citySegments
    .filter((s) => s.nights > 0)
    .map((s) => {
      const hint = stayAreas.get(s.cityName);
      const fallback = provider.stayAreas({ name: s.cityName, adcode: s.adcode, tier: s.cityTier, location: s.location })[0];
      return {
        cityName: s.cityName,
        areaName: s.areaName ?? hint?.areaName ?? fallback?.name ?? `${s.cityName}市中心`,
        areaReason: hint?.areaReason ?? fallback?.reason ?? "交通便利，便于往返各景点",
        checkInDate: s.arriveDate,
        checkOutDate: addDays(s.departDate, 1),
        nights: s.nights,
        rooms: roomsFor(request.travelers.count),
        nightlyAmount: { kind: "range" as const, minCents: 0, maxCents: 0 }, // computeBudget 覆盖
        candidates: [],
        filters: { starRange: null, keywords: [] },
      };
    });

  // ── 组装 ──
  let plan: TripPlan = {
    schemaVersion: "2.0",
    summary: {
      title: title.slice(0, 60),
      originCity: request.originCity,
      returnCity: request.returnCity,
      startDate: request.startDate,
      endDate: request.endDate,
      totalDays,
      travelers: request.travelers,
      pace: request.pace,
      budgetMode: request.budgetMode,
      totalBudgetCents: request.totalBudget.amountCents,
      estimatedTotalCents: 0,
      modelPlanId,
      generatedAt: nowIso(),
    },
    citySegments,
    intercityLegs,
    days: days.sort((a, b) => a.dayIndex - b.dayIndex),
    stays,
    budget: emptyBudget(request.totalBudget.amountCents),
    warnings,
    provenance: [],
  };
  // 预算在 compute_budget 阶段统一由服务端求和，这里先放空壳占位
  plan.budget = computeBudget(plan, request.budgetMode);

  // ── Step 9/10: validate + repair ──
  setStage(jobId, "validate");
  const ctx: ValidateContext = {
    candidateIds: new Set(poiIndex.keys()),
    pace: request.pace,
    totalDays,
    startDate: request.startDate,
    cityNames: citySegments.map((s) => s.cityName),
    travelDayIndexes: new Set(travelMinutesByDay.keys()),
    // 把车次/航班的硬时间窗交给校验层，避免 V-DAY-05 为凑 22:00
    // 把活动挪到人还没到达的时刻
    dayWindows: new Map(
      [...railConstraintsByDay.entries()].map(([dayIndex, rail]) => [dayIndex, {
        earliestMinutes: rail.earliestActivityTime ? clockMinutes(rail.earliestActivityTime) : 0,
        latestMinutes: rail.latestActivityEndTime
          ? clockMinutes(rail.latestActivityEndTime) : 24 * 60,
      }]),
    ),
  };
  let result = validateAndFix(plan, ctx);
  plan = result.plan;

  if (hasFatal(result.violations)) {
    throw new AppError("E-VALIDATE-001", result.violations.filter((v) => v.action === "fail")[0]?.message);
  }
  if (needsRepair(result.violations)) {
    setStage(jobId, "repair");
    // 修复配额：最多 2 次。本地版采用确定性收敛策略——按违规提示裁剪超时安排，
    // 不再回灌模型，避免重复付费；仍不通过则失败退款。
    for (let attempt = 0; attempt < 2 && needsRepair(result.violations); attempt++) {
      trimOverlongDays(plan, result.violations);
      result = validateAndFix(plan, ctx);
      plan = result.plan;
      if (hasFatal(result.violations)) {
        throw new AppError("E-VALIDATE-001", "repair produced fatal violation");
      }
    }
    if (needsRepair(result.violations)) {
      const remaining = result.violations.filter((v) => v.action === "model_repair");
      // POI 不合法属于硬失败；其余仅降级为警告
      if (remaining.some((v) => v.rule === "V-POI-01")) {
        throw new AppError("E-VALIDATE-001", remaining[0].message);
      }
      for (const v of remaining.slice(0, 3)) {
        plan.warnings.push({
          code: "W-PACE-HEAVY", severity: "warn", message: v.message,
          refType: v.dayIndex ? "day" : null, refId: v.dayIndex ? String(v.dayIndex) : null,
        });
      }
    }
  }

  // ── Step 11: compute_budget（服务端权威求和）──
  setStage(jobId, "compute_budget");
  plan.budget = computeBudget(plan, request.budgetMode);
  plan.summary.estimatedTotalCents = plan.budget.estimatedTotalCents;
  for (const day of plan.days) {
    day.dailyCostCents =
      day.transits.reduce((s, t) => s + t.costCents, 0) +
      day.activities.reduce((s, a) => s + a.ticketCents * request.travelers.count, 0);
  }
  for (const stay of plan.stays) {
    const item = plan.budget.categories.accommodation.items.find((i) => i.refId === stay.cityName);
    if (item && item.amount.kind === "range" && stay.nights > 0) {
      const rooms = stay.rooms * stay.nights;
      stay.nightlyAmount = {
        kind: "range",
        minCents: Math.round(item.amount.minCents / rooms),
        maxCents: Math.round(item.amount.maxCents / rooms),
      };
    }
  }
  if (plan.budget.gapCents < 0 && !plan.warnings.some((w) => w.code === "W-BUDGET-OVER")) {
    plan.warnings.push({
      code: "W-BUDGET-OVER", severity: "warn",
      message: `预计花费超出预算 ¥${Math.round(-plan.budget.gapCents / 100)}`,
      refType: null, refId: null,
    });
  }

  // ── provenance ──
  const poiTotal = [...poiByCity.values()].reduce((s, l) => s + l.length, 0);
  const provenance: DataProvenance[] = [
    {
      domain: "place",
      provider: provider.id,
      sourceType: isLivePlaceData() ? "live" : "seed",
      fetchedAt: nowIso(),
      coverage: `${citySegments.length} 座城市的 ${poiTotal} 个 POI`,
    },
    {
      domain: "model", provider: "deepseek", sourceType: "live",
      fetchedAt: nowIso(), coverage: `${modelPlan.modelId}${modelPlan.thinking ? "（思考模式）" : ""}`,
    },
  ];
  const liveRailLegs = intercityLegs.filter(
    (leg) => leg.price.sourceType === "live" && leg.price.provider === "12306-mcp",
  ).length;
  const liveFlightLegs = intercityLegs.filter(
    (leg) => leg.price.sourceType === "live" && leg.price.provider === "variflight",
  ).length;
  const estimatedLegs = intercityLegs.length - liveRailLegs - liveFlightLegs;
  if (liveRailLegs > 0) {
    provenance.push({
      domain: "rail", provider: "12306-mcp", sourceType: "live",
      fetchedAt: nowIso(), coverage: `${liveRailLegs} 段实时直达车次与余票`,
    });
  }
  if (liveFlightLegs > 0) {
    provenance.push({
      domain: "flight", provider: "variflight", sourceType: "live",
      fetchedAt: nowIso(), coverage: `${liveFlightLegs} 段实时直飞航班与舱位价格`,
    });
  }
  if (estimatedLegs > 0) {
    provenance.push({
      domain: "rail", provider: "estimate", sourceType: "estimate",
      fetchedAt: nowIso(), coverage: `${estimatedLegs} 段铁路兜底估算`,
    });
  }
  if (!isLivePlaceData()) {
    plan.warnings.unshift({
      code: "W-POI-SEED", severity: "info",
      message: WARNINGS["W-POI-SEED"], refType: null, refId: null,
    });
  }
  plan.provenance = provenance;

  // ── 第二层：主观质量评审 ──
  // 只在精品档跑；只出建议不改行程；失败也不影响已生成的结果。
  // 客观错误已由 validate.ts 的确定性规则全部拦住，这里不重复检查。
  if (modelPlan.thinking) {
    const critique = await critiquePlan(plan, request, modelPlan);
    if (critique.usage) accumulate(usage, critique.usage, modelPlan.modelId);
    if (critique.warnings.length) plan.warnings.push(...critique.warnings);
    if (critique.score !== null) {
      plan.provenance.push({
        domain: "model", provider: "deepseek", sourceType: "live",
        fetchedAt: nowIso(), coverage: `质量评审评分 ${critique.score}/5`,
      });
    }
  }

  setStage(jobId, "persist");
  return plan;
}

/** 空预算壳子，供组装期占位；真实数值由 computeBudget 填充。 */
function emptyBudget(totalBudgetCents: number): TripPlan["budget"] {
  const empty = { items: [], subtotalCents: 0, subtotalMinCents: 0, subtotalMaxCents: 0 };
  return {
    currency: "CNY",
    totalBudgetCents,
    categories: {
      intercity: { ...empty }, accommodation: { ...empty }, localTransit: { ...empty },
      dining: { ...empty }, tickets: { ...empty }, contingency: { ...empty },
    },
    estimatedTotalCents: 0,
    estimatedMinCents: 0,
    estimatedMaxCents: 0,
    gapCents: totalBudgetCents,
    cuttableSuggestions: [],
  };
}

/** 确定性修复：按违规提示削减超长日的最后一个活动。 */
function trimOverlongDays(plan: TripPlan, violations: { rule: string; dayIndex?: number }[]) {
  const targets = new Set(
    violations
      .filter((v) => (v.rule === "V-DAY-01" || v.rule === "V-DAY-02") && v.dayIndex)
      .map((v) => v.dayIndex!),
  );
  for (const day of plan.days) {
    if (!targets.has(day.dayIndex)) continue;
    if (day.activities.length > 2) {
      day.activities.pop();
      day.activities.forEach((a, i) => (a.order = i + 1));
      day.transits = day.transits.slice(0, Math.max(0, day.activities.length - 1));
    }
  }
}
