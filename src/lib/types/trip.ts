import { z } from "zod";

/**
 * 规格书 §4 的 TripPlan 契约。
 * 单位约定（§4.1）：金额=分(int)，时长=分钟(int)，距离=米(int)，
 * 日期="YYYY-MM-DD"，时刻="HH:mm"（均为 Asia/Shanghai），
 * 时间戳=ISO8601 UTC，坐标=GCJ-02。
 */

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export const zDate = z.string().regex(DATE_RE, "日期须为 YYYY-MM-DD");
export const zTime = z.string().regex(TIME_RE, "时刻须为 HH:mm");
export const zIso = z.string().datetime();

export const zGroupType = z.enum(["solo", "couple", "friends", "family", "with_elderly"]);

/** 预算填 -1 表示「还没想好」。管线不做超支判断，只给出预计花费。 */
export const UNKNOWN_BUDGET_CENTS = -1;
export const isBudgetUnknown = (cents: number) => cents <= 0;

/**
 * 同行人构成。count 是总人数；adults/children/elderly 是可选的细分，
 * 用于亲子、带老人这类需要区分的场景（老数据没有细分字段，因此可选）。
 */
export const zTravelers = z.object({
  count: z.number().int().min(1).max(20),
  adults: z.number().int().min(0).max(20).optional(),
  children: z.number().int().min(0).max(20).optional(),
  elderly: z.number().int().min(0).max(20).optional(),
  groupType: zGroupType,
});
export const zPace = z.enum(["relaxed", "balanced", "intensive"]);
export const zBudgetMode = z.enum(["budget", "balanced", "comfortable"]);
export const zCityTier = z.enum(["t1", "t1_5", "t2", "t3_plus"]);
// seed = 内置离线数据集。规格书只有 live/test/estimate，
// 本地版新增 seed 以免把离线数据伪装成实时数据（见 README 偏差说明）。
export const zSourceType = z.enum(["live", "test", "estimate", "seed"]);
export const zIntercityMode = z.enum(["flight", "highspeed_rail", "train", "bus", "car"]);
export const zTransitMode = z.enum(["walking", "transit", "driving", "taxi"]);

export const zGeoPoint = z.object({ lng: z.number(), lat: z.number() });

export const zBudgetAmount = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("exact"), cents: z.number().int() }),
  z.object({
    kind: z.literal("range"),
    minCents: z.number().int(),
    maxCents: z.number().int(),
  }),
]);

export const zBudgetItem = z.object({
  label: z.string(),
  amount: zBudgetAmount,
  sourceType: zSourceType,
  provider: z.string(),
  fetchedAt: z.string(),
  refType: z.enum(["day", "leg", "stay", "activity", "global"]),
  refId: z.string(),
});

export const zBudgetCategory = z.object({
  items: z.array(zBudgetItem),
  subtotalCents: z.number().int(),
  subtotalMinCents: z.number().int(),
  subtotalMaxCents: z.number().int(),
});

export const zBudgetBreakdown = z.object({
  currency: z.literal("CNY"),
  totalBudgetCents: z.number().int(),
  categories: z.object({
    intercity: zBudgetCategory,
    accommodation: zBudgetCategory,
    localTransit: zBudgetCategory,
    dining: zBudgetCategory,
    tickets: zBudgetCategory,
    contingency: zBudgetCategory,
  }),
  estimatedTotalCents: z.number().int(),
  estimatedMinCents: z.number().int(),
  estimatedMaxCents: z.number().int(),
  gapCents: z.number().int(),
  cuttableSuggestions: z.array(z.string()),
});

export const zTripSummary = z.object({
  title: z.string().max(60),
  originCity: z.string(),
  returnCity: z.string(),
  startDate: zDate,
  endDate: zDate,
  totalDays: z.number().int().min(1).max(30),
  travelers: zTravelers,
  pace: zPace,
  budgetMode: zBudgetMode,
  // 允许 -1（用户未设预算），见 UNKNOWN_BUDGET_CENTS
  totalBudgetCents: z.number().int(),
  estimatedTotalCents: z.number().int(),
  modelPlanId: z.string(),
  generatedAt: z.string(),
});

export const zCitySegment = z.object({
  index: z.number().int().min(0),
  cityName: z.string(),
  /** 用户可选的县级行政区范围；旧行程没有这些字段。 */
  areaName: z.string().optional(),
  areaCode: z.string().optional(),
  adcode: z.string(),
  location: zGeoPoint,
  cityTier: zCityTier,
  arriveDate: zDate,
  departDate: zDate,
  nights: z.number().int().min(0),
  dayIndexes: z.array(z.number().int().min(1)),
});

export const zPricedOption = z.object({
  providerRef: z.string().nullable(),
  departTime: zTime.nullable(),
  arriveTime: zTime.nullable(),
  amount: zBudgetAmount,
  sourceType: zSourceType,
  provider: z.string(),
  fetchedAt: z.string(),
  bookingUrl: z.string().nullable(),
  fromStation: z.string().optional(),
  toStation: z.string().optional(),
  seatName: z.string().optional(),
  availability: z.string().optional(),
});

export const zIntercityLeg = z.object({
  legIndex: z.number().int().min(0),
  fromCity: z.string(),
  toCity: z.string(),
  departDate: zDate,
  mode: zIntercityMode,
  /** 门到门时长：含进出站或机场两端耗时。日程按这个留时间。 */
  durationMinutes: z.number().int().min(0),
  /** 纯乘坐时长（车次/航班本身），不含两端。仅供展示。 */
  vehicleMinutes: z.number().int().min(0).optional(),
  /**
   * 分段明细：邻近机场接驳、中转航班会有多段。
   * 可选字段——旧行程没有这个键，仍要能解析。
   */
  segments: z.array(z.object({
    kind: z.enum(["rail", "flight", "ground"]),
    ref: z.string().nullable(),
    fromName: z.string(),
    toName: z.string(),
    departTime: zTime,
    arriveTime: zTime,
    durationMinutes: z.number().int().min(0),
    seatName: z.string().nullable(),
    note: z.string().nullable(),
  })).optional(),
  distanceMeters: z.number().int().nullable(),
  occupiesDayIndex: z.number().int().nullable(),
  options: z.array(zPricedOption).max(3),
  price: zBudgetItem,
  note: z.string().nullable(),
});

export const zDayActivity = z.object({
  order: z.number().int().min(1),
  poiId: z.string(),
  name: z.string(),
  category: z.string(),
  location: zGeoPoint,
  address: z.string(),
  amapUri: z.string(),
  startTime: zTime,
  durationMinutes: z.number().int().min(15).max(480),
  ticketCents: z.number().int().min(0),
  suitableFor: z.array(z.string()),
  reason: z.string(),
});

export const zTransitSegment = z.object({
  fromOrder: z.number().int(),
  toOrder: z.number().int(),
  mode: zTransitMode,
  durationMinutes: z.number().int().min(0),
  distanceMeters: z.number().int().min(0),
  costCents: z.number().int().min(0),
  sourceType: zSourceType,
  provider: z.string(),
  fetchedAt: z.string(),
});

export const zDayPlan = z.object({
  dayIndex: z.number().int().min(1),
  date: zDate,
  cityName: z.string(),
  theme: z.string().nullable(),
  activities: z.array(zDayActivity),
  transits: z.array(zTransitSegment),
  dailyTotalMinutes: z.number().int().min(0),
  dailyCostCents: z.number().int().min(0),
  notes: z.array(z.string()),
});

export const zHotelCandidate = z.object({
  name: z.string(),
  areaName: z.string(),
  nightlyAmount: zBudgetAmount,
  sourceType: zSourceType,
  provider: z.string(),
  fetchedAt: z.string(),
  bookingUrl: z.string().nullable(),
});

export const zStayRecommendation = z.object({
  cityName: z.string(),
  areaName: z.string(),
  areaReason: z.string(),
  checkInDate: zDate,
  checkOutDate: zDate,
  nights: z.number().int().min(0),
  rooms: z.number().int().min(1),
  nightlyAmount: zBudgetAmount,
  candidates: z.array(zHotelCandidate),
  filters: z.object({
    starRange: z.tuple([z.number(), z.number()]).nullable(),
    keywords: z.array(z.string()),
  }),
});

export const zPlanWarning = z.object({
  code: z.string(),
  severity: z.enum(["info", "warn", "blocker"]),
  message: z.string(),
  refType: z.string().nullable(),
  refId: z.string().nullable(),
});

export const zDataProvenance = z.object({
  domain: z.enum(["place", "route", "flight", "hotel", "rail", "model"]),
  provider: z.string(),
  sourceType: zSourceType,
  fetchedAt: z.string(),
  coverage: z.string(),
});

export const zTripPlan = z.object({
  schemaVersion: z.literal("2.0"),
  summary: zTripSummary,
  citySegments: z.array(zCitySegment),
  intercityLegs: z.array(zIntercityLeg),
  days: z.array(zDayPlan),
  stays: z.array(zStayRecommendation),
  budget: zBudgetBreakdown,
  warnings: z.array(zPlanWarning),
  provenance: z.array(zDataProvenance),
});

// ── 模型输出（TripPlanDraft，规格书 §4.9）───────────────────────────────────
// 模型不产出坐标、路线时长、金额汇总——那些一律服务端计算。这是安全边界。

export const zDraftActivity = z.object({
  order: z.number().int().min(1),
  poiId: z.string(),
  name: z.string(),
  category: z.string().default(""),
  startTime: zTime,
  durationMinutes: z.number().int().min(15).max(480),
  ticketCents: z.number().int().min(0),
  suitableFor: z.array(z.string()).default([]),
  reason: z.string().default(""),
});

export const zDraftDay = z.object({
  dayIndex: z.number().int().min(1),
  date: zDate,
  cityName: z.string(),
  theme: z.string().nullable().default(null),
  // 允许为空：返程当天可能真的排不下活动（火车/航班时间窗压缩后）。
  // 用 .min(1) 会让这一天解析失败被丢弃，进而触发 V-COVER-01「第 N 天缺失」硬失败。
  activities: z.array(zDraftActivity),
  notes: z.array(z.string()).default([]),
});

export const zSkeletonDraft = z.object({
  title: z.string(),
  citySegments: z.array(
    z.object({
      index: z.number().int().min(0),
      cityName: z.string(),
      arriveDate: zDate,
      departDate: zDate,
      nights: z.number().int().min(0),
      dayIndexes: z.array(z.number().int().min(1)),
    }),
  ),
  intercityLegs: z.array(
    z.object({
      legIndex: z.number().int().min(0),
      fromCity: z.string(),
      toCity: z.string(),
      departDate: zDate,
      mode: zIntercityMode,
      note: z.string().nullable().default(null),
    }),
  ),
  dayThemes: z.array(z.object({ dayIndex: z.number().int().min(1), theme: z.string() })),
  stays: z.array(
    z.object({
      cityName: z.string(),
      areaName: z.string(),
      areaReason: z.string(),
    }),
  ),
});

// ── TripRequest（规格书 §13.1）──────────────────────────────────────────────

const zRequestedCity = z.object({
  name: z.string().min(1).max(30),
  order: z.number().int().min(0),
  cityCode: z.string().min(2).max(24).optional(),
  areaName: z.string().min(1).max(30).optional(),
  areaCode: z.string().min(2).max(24).optional(),
}).refine((city) => Boolean(city.areaName) === Boolean(city.areaCode), {
  message: "区县名称与代码必须同时提供",
  path: ["areaName"],
});

export const zTripRequest = z
  .object({
    originCity: z.string().min(1).max(30),
    returnCity: z.string().min(1).max(30),
    startDate: zDate,
    endDate: zDate,
    cities: z
      .array(zRequestedCity)
      .min(1)
      .max(30),
    travelers: zTravelers,
    totalBudget: z.object({
      // 正数 = 具体预算；UNKNOWN_BUDGET_CENTS(-1) = 用户未设预算
      amountCents: z.number().int()
        .refine((v) => v === UNKNOWN_BUDGET_CENTS || v > 0, "预算须为正数，或 -1 表示未设定"),
      currency: z.literal("CNY"),
    }),
    interests: z.array(z.string()).max(10).default([]),
    pace: zPace,
    budgetMode: zBudgetMode,
    /** 单一目的地且行程较长时，允许 AI 提议经服务端核验的周边城市。 */
    allowNearbyCityExpansion: z.boolean().default(false),
    specialRequirements: z.string().max(200).optional(),
  })
  .refine((r) => r.endDate >= r.startDate, {
    message: "结束日期不能早于开始日期",
    path: ["endDate"],
  })
  // 细分人数必须与总人数一致，否则预算与排程会按错误的人数计算
  .refine((r) => {
    const { count, adults, children, elderly } = r.travelers;
    if (adults === undefined && children === undefined && elderly === undefined) return true;
    return (adults ?? 0) + (children ?? 0) + (elderly ?? 0) === count;
  }, { message: "成人 + 儿童 + 老人之和必须等于总人数", path: ["travelers", "count"] })
  .refine((r) => r.travelers.groupType !== "solo" || r.travelers.count === 1,
    { message: "「独自」只能是 1 人", path: ["travelers", "groupType"] })
  .refine((r) => r.travelers.groupType !== "couple" || r.travelers.count === 2,
    { message: "「情侣」只能是 2 人", path: ["travelers", "groupType"] })
  .refine((r) => r.travelers.groupType !== "family" || (r.travelers.children ?? 0) > 0,
    { message: "「亲子」需要至少 1 名儿童", path: ["travelers", "children"] })
  .refine((r) => r.travelers.groupType !== "with_elderly" || (r.travelers.elderly ?? 0) > 0,
    { message: "「带老人」需要至少 1 位老人", path: ["travelers", "elderly"] });

export type GeoPoint = z.infer<typeof zGeoPoint>;
export type BudgetAmount = z.infer<typeof zBudgetAmount>;
export type BudgetItem = z.infer<typeof zBudgetItem>;
export type BudgetCategory = z.infer<typeof zBudgetCategory>;
export type BudgetBreakdown = z.infer<typeof zBudgetBreakdown>;
export type TripSummary = z.infer<typeof zTripSummary>;
export type CitySegment = z.infer<typeof zCitySegment>;
export type IntercityLeg = z.infer<typeof zIntercityLeg>;
export type PricedOption = z.infer<typeof zPricedOption>;
export type DayActivity = z.infer<typeof zDayActivity>;
export type TransitSegment = z.infer<typeof zTransitSegment>;
export type DayPlan = z.infer<typeof zDayPlan>;
export type StayRecommendation = z.infer<typeof zStayRecommendation>;
export type HotelCandidate = z.infer<typeof zHotelCandidate>;
export type PlanWarning = z.infer<typeof zPlanWarning>;
export type DataProvenance = z.infer<typeof zDataProvenance>;
export type TripPlan = z.infer<typeof zTripPlan>;
export type TripRequest = z.infer<typeof zTripRequest>;
export type SkeletonDraft = z.infer<typeof zSkeletonDraft>;
export type DraftDay = z.infer<typeof zDraftDay>;
export type DraftActivity = z.infer<typeof zDraftActivity>;
export type SourceType = z.infer<typeof zSourceType>;
export type IntercityMode = z.infer<typeof zIntercityMode>;
export type TransitMode = z.infer<typeof zTransitMode>;
export type CityTier = z.infer<typeof zCityTier>;
export type Pace = z.infer<typeof zPace>;
export type BudgetModeT = z.infer<typeof zBudgetMode>;
export type GroupType = z.infer<typeof zGroupType>;

// ── 日期工具（行程时区固定 Asia/Shanghai，日期按纯日期算，无 DST）──────────

export function daysBetween(start: string, end: string): number {
  const a = Date.parse(`${start}T00:00:00Z`);
  const b = Date.parse(`${end}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000) + 1;
}

export function addDays(date: string, n: number): string {
  const t = Date.parse(`${date}T00:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}
