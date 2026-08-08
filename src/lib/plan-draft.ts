import { PLAN_DRAFT_STORAGE_KEY } from "@/lib/dashboard-session";

/**
 * 规划页会在 dashboard 的不同功能间切换时被卸载。
 * 这里定义一份有版本、可校验的会话草稿，避免把任意或过期 JSON 直接灌回表单。
 * 校验刻意不用 Zod，避免仅为草稿功能把完整校验库带进规划页的客户端包。
 */

export { PLAN_DRAFT_STORAGE_KEY };

export interface PlanDestinationChoice {
  cityName: string;
  cityCode?: string;
  areaName?: string;
  areaCode?: string;
}

export type PlanGroupType = "solo" | "couple" | "friends" | "family" | "with_elderly";

export interface PlanSuggestion {
  suggestedOrder: string[];
  savedMinutes: number;
  changed: boolean;
  estimated: boolean;
}

export interface PlanQuote {
  quoteId: string;
  quotedCredits: number;
  tripDays: number;
  expiresAt: string;
  available: number;
  sufficient: boolean;
}

export interface PlanProgress {
  stageLabel: string | null;
  progress: number;
}

interface PlanDraftForm {
  originCity: string;
  returnCity: string;
  /** 新版两级行政区选择；旧草稿没有时由上面的字符串恢复。 */
  originSelection?: PlanDestinationChoice;
  returnSelection?: PlanDestinationChoice;
  startDate: string;
  endDate: string;
  cities: PlanDestinationChoice[];
  groupType: PlanGroupType;
  friendsCount: number;
  adults: number;
  children: number;
  elderly: number;
  budgetKnown: boolean;
  budgetYuan: number;
  interests: string[];
  pace: string;
  budgetMode: string;
  special: string;
  allowNearbyCityExpansion: boolean;
  planId: string;
}

interface PlanDraftRuntime {
  suggestion: PlanSuggestion | null;
  quote: PlanQuote | null;
  jobId: string | null;
  progress: PlanProgress | null;
}

export interface PlanDraftData {
  form: PlanDraftForm;
  runtime: PlanDraftRuntime;
}

export interface PlanDraft extends PlanDraftData {
  version: 1;
  savedAt: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringWithin(value: unknown, max: number, allowEmpty = true): value is string {
  return typeof value === "string" && value.length <= max && (allowEmpty || value.length > 0);
}

function integerWithin(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function optionalString(value: unknown, max: number): value is string | undefined {
  return value === undefined || stringWithin(value, max);
}

function isDestination(value: unknown): value is PlanDestinationChoice {
  return record(value)
    && stringWithin(value.cityName, 80)
    && optionalString(value.cityCode, 20)
    && optionalString(value.areaName, 80)
    && optionalString(value.areaCode, 20);
}

function isSuggestion(value: unknown): value is PlanSuggestion {
  return record(value)
    && Array.isArray(value.suggestedOrder)
    && value.suggestedOrder.length <= 12
    && value.suggestedOrder.every((item) => stringWithin(item, 80))
    && typeof value.savedMinutes === "number" && Number.isFinite(value.savedMinutes)
    && typeof value.changed === "boolean"
    && typeof value.estimated === "boolean";
}

function isQuote(value: unknown): value is PlanQuote {
  return record(value)
    && stringWithin(value.quoteId, 200, false)
    && integerWithin(value.quotedCredits, 0, Number.MAX_SAFE_INTEGER)
    && integerWithin(value.tripDays, 1, 366)
    && typeof value.expiresAt === "string" && Number.isFinite(Date.parse(value.expiresAt))
    && integerWithin(value.available, 0, Number.MAX_SAFE_INTEGER)
    && typeof value.sufficient === "boolean";
}

function isProgress(value: unknown): value is PlanProgress {
  return record(value)
    && (value.stageLabel === null || stringWithin(value.stageLabel, 200))
    && typeof value.progress === "number"
    && Number.isFinite(value.progress)
    && value.progress >= 0
    && value.progress <= 100;
}

function isForm(value: unknown): value is PlanDraftForm {
  if (!record(value)) return false;
  const groups: PlanGroupType[] = ["solo", "couple", "friends", "family", "with_elderly"];
  return stringWithin(value.originCity, 80)
    && stringWithin(value.returnCity, 80)
    && (value.originSelection === undefined || isDestination(value.originSelection))
    && (value.returnSelection === undefined || isDestination(value.returnSelection))
    && stringWithin(value.startDate, 20)
    && stringWithin(value.endDate, 20)
    && Array.isArray(value.cities) && value.cities.length >= 1 && value.cities.length <= 12
    && value.cities.every(isDestination)
    && typeof value.groupType === "string" && groups.includes(value.groupType as PlanGroupType)
    && integerWithin(value.friendsCount, 1, 20)
    && integerWithin(value.adults, 1, 20)
    && integerWithin(value.children, 1, 20)
    && integerWithin(value.elderly, 1, 20)
    && typeof value.budgetKnown === "boolean"
    && typeof value.budgetYuan === "number" && Number.isFinite(value.budgetYuan) && value.budgetYuan > 0
    && Array.isArray(value.interests) && value.interests.length <= 30
    && value.interests.every((item) => stringWithin(item, 40))
    && stringWithin(value.pace, 30)
    && stringWithin(value.budgetMode, 30)
    && stringWithin(value.special, 200)
    && typeof value.allowNearbyCityExpansion === "boolean"
    && stringWithin(value.planId, 80);
}

function isRuntime(value: unknown): value is PlanDraftRuntime {
  return record(value)
    && (value.suggestion === null || isSuggestion(value.suggestion))
    && (value.quote === null || isQuote(value.quote))
    && (value.jobId === null || stringWithin(value.jobId, 200, false))
    && (value.progress === null || isProgress(value.progress));
}

function isPlanDraft(value: unknown): value is PlanDraft {
  return record(value)
    && value.version === 1
    && typeof value.savedAt === "string" && Number.isFinite(Date.parse(value.savedAt))
    && isForm(value.form)
    && isRuntime(value.runtime);
}

export function parsePlanDraft(raw: string | null): PlanDraft | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlanDraft(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function serializePlanDraft(data: PlanDraftData, now = new Date()): string {
  const draft: PlanDraft = { version: 1, savedAt: now.toISOString(), ...data };
  if (!isPlanDraft(draft)) throw new Error("规划草稿数据不合法");
  return JSON.stringify(draft);
}

export function isQuoteUsable(quote: PlanQuote | null, now = new Date()): quote is PlanQuote {
  return Boolean(quote && Date.parse(quote.expiresAt) > now.getTime());
}
