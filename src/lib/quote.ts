import { createHash } from "node:crypto";
import { all, get, nowIso, run, uuid } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { daysBetween, type TripRequest } from "@/lib/types/trip";

/** 规格书 §13.3：键排序、数组保序、去除 undefined。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function requestHash(request: TripRequest, modelPlanId: string): string {
  return createHash("sha256")
    .update(`${canonicalJson(request)}|${modelPlanId}`)
    .digest("hex");
}

export interface ModelPlanRow {
  id: string;
  display_name: string;
  provider: string;
  model_id: string;
  thinking: number;
  base_credits: number;
  enabled: number;
  sort_order: number;
}

export function listEnabledPlans(): ModelPlanRow[] {
  return all<ModelPlanRow>("select * from model_plans where enabled = 1 order by sort_order");
}

export function durationMultiplier(days: number): number {
  const row = get<{ multiplier: number }>(
    "select multiplier from duration_multipliers where ? between min_days and max_days",
    days,
  );
  return row?.multiplier ?? 1;
}

/** quotedCredits = ceil(baseCredits × durationMultiplier)（规格书 §7.2） */
export function quotedCredits(baseCredits: number, days: number): number {
  return Math.ceil(baseCredits * durationMultiplier(days));
}

const QUOTE_TTL_MS = 10 * 60_000;

export interface QuoteRow {
  id: string;
  user_id: string;
  model_plan_id: string;
  trip_days: number;
  quoted_credits: number;
  request_hash: string;
  expires_at: string;
}

export function createQuote(userId: string, request: TripRequest, modelPlanId: string): QuoteRow {
  const plan = get<ModelPlanRow>("select * from model_plans where id = ?", modelPlanId);
  if (!plan || plan.enabled !== 1) throw new AppError("E-QUOTE-003");

  const days = daysBetween(request.startDate, request.endDate);
  if (days < 1 || days > 30) throw new AppError("E-INPUT-002");
  if (request.cities.length > days) throw new AppError("E-INPUT-003");

  const id = uuid();
  const credits = quotedCredits(plan.base_credits, days);
  const hash = requestHash(request, modelPlanId);
  const expires = new Date(Date.now() + QUOTE_TTL_MS).toISOString();

  run(
    `insert into generation_quotes
       (id, user_id, model_plan_id, trip_days, quoted_credits, request_hash, created_at, expires_at)
     values (?,?,?,?,?,?,?,?)`,
    id, userId, modelPlanId, days, credits, hash, nowIso(), expires,
  );

  return {
    id, user_id: userId, model_plan_id: modelPlanId,
    trip_days: days, quoted_credits: credits, request_hash: hash, expires_at: expires,
  };
}

export function consumeQuote(userId: string, quoteId: string, request: TripRequest): QuoteRow {
  const quote = get<QuoteRow>("select * from generation_quotes where id = ? and user_id = ?", quoteId, userId);
  if (!quote) throw new AppError("E-QUOTE-001");
  if (quote.expires_at < nowIso()) throw new AppError("E-QUOTE-001");
  if (quote.request_hash !== requestHash(request, quote.model_plan_id)) {
    throw new AppError("E-QUOTE-002");
  }
  return quote;
}
