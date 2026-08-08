import { all, get, nowIso, run } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { AppError, errorResponse } from "@/lib/errors";
import { discoverExperiences } from "@/lib/experience/sources";
import { rankForUser } from "@/lib/experience/fit";
import { DOMAIN_LABEL, zExperience } from "@/lib/experience/types";
import { loadDNA, markExperienced } from "@/lib/profile/store";
import { getPlaceProvider } from "@/lib/providers/place";
import { resolveRouteDeviations } from "@/lib/experience/route-deviation";

/**
 * 体验发现。
 *
 * ★ 发现不扣 Credits：它是「帮你看看有什么」，不是产出行程。
 *   真正扣费的是把心动的体验串成路线那一步。
 */

const MAX_CITIES = 6;
const DISCOVER_LIMIT = 24;

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = (await req.json()) as { cities?: string[]; date?: string };
    const cities = (body.cities ?? []).map((c) => String(c).trim()).filter(Boolean);

    if (!cities.length) throw new AppError("E-INPUT-006", "至少要有一个城市");
    if (cities.length > MAX_CITIES) throw new AppError("E-INPUT-005", "城市过多");

    const date = body.date && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
      ? body.date
      : new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
      }).format(new Date(Date.now() + 5 * 86_400_000));

    const provider = getPlaceProvider();
    const routeAnchors = [];
    for (const name of cities.slice(0, MAX_CITIES)) {
      const loc = await provider.geocodeCity(name);
      routeAnchors.push({ name: loc.name, location: loc.location });
    }

    const { experiences, ranSources } = await discoverExperiences({
      routeAnchors, date, limit: DISCOVER_LIMIT,
    });

    const dna = loadDNA(user.id);
    const routeDeviations = await resolveRouteDeviations(experiences, routeAnchors, provider);
    const ranked = rankForUser(experiences, dna, {
      routeAnchors, routeDeviations, pool: experiences,
    });

    // 已经表过态的不再重复推
    const reacted = new Set(
      all<{ experience_id: string }>(
        "select experience_id from experience_reactions where user_id = ?", user.id,
      ).map((r) => r.experience_id),
    );

    return Response.json({
      date,
      sources: ranSources,
      // ★ 画像里没有领域/执念时，卡片只能给出「偏移多少公里」这种无聊理由。
      //   要如实告诉用户是画像不够，而不是让个性化看起来坏掉了。
      personalization: {
        hasDomains: Object.keys(dna.domains).length > 0,
        hasObsession: Object.keys(dna.obsession).length > 0,
        experiencedCount: dna.experienced.length,
      },
      items: ranked
        .filter((r) => !reacted.has(r.experience.id))
        .map((r) => ({
          id: r.experience.id,
          title: r.experience.title,
          domain: r.experience.domain,
          domainLabel: DOMAIN_LABEL[r.experience.domain],
          modality: r.experience.modality,
          window: r.experience.window,
          facts: r.experience.facts,
          trust: r.experience.trust,
          valueScore: r.experience.value.score,
          fitScore: r.fit.score,
          finalScore: r.finalScore,
          // ★ 代价必须和推荐同屏展示，否则点「心动」零成本，标注会通胀作废
          cost: {
            detourKm: routeDeviations.get(r.experience.id)?.distanceMeters == null
              ? null
              : Math.round(r.fit.breakdown.detourMeters / 100) / 10,
            extraMinutes: r.fit.breakdown.extraMinutes,
            extraYuan: Math.round(r.fit.breakdown.extraCents / 100),
            routeData: routeDeviations.get(r.experience.id) ?? null,
          },
          experienced: r.fit.breakdown.novelty === 0,
          reasons: r.fit.reasons,
        })),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/** 心动标注。 */
export async function PATCH(req: Request) {
  try {
    const user = await requireUser();
    const body = (await req.json()) as {
      experienceId?: string;
      reaction?: "excited" | "meh" | "been";
      snapshot?: unknown;
      fitScore?: number;
    };

    const { experienceId, reaction } = body;
    if (!experienceId || !reaction || !["excited", "meh", "been"].includes(reaction)) {
      throw new AppError("E-INPUT-006", "缺少 experienceId 或 reaction");
    }

    // 快照必须是我们自己产出的形状，避免前端塞进任意内容
    const parsed = zExperience.safeParse(body.snapshot);
    if (!parsed.success) throw new AppError("E-INPUT-006", "体验快照不合法");
    const exp = parsed.data;

    const existing = get<{ experience_id: string }>(
      "select experience_id from experience_reactions where user_id = ? and experience_id = ?",
      user.id, experienceId,
    );

    run(
      `insert into experience_reactions
         (user_id, experience_id, reaction, value_score, fit_score, snapshot, created_at)
       values (?,?,?,?,?,?,?)
       on conflict(user_id, experience_id) do update set
         reaction = excluded.reaction, created_at = excluded.created_at`,
      user.id, experienceId, reaction,
      exp.value.score, Math.round(Number(body.fitScore) || 0),
      JSON.stringify(exp), nowIso(),
    );

    // 「已经去过」直接回填负面清单 —— 用户亲手点的，不需要出处校验
    if (reaction === "been") markExperienced(user.id, experienceId);

    return Response.json({ ok: true, updated: Boolean(existing) });
  } catch (err) {
    return errorResponse(err);
  }
}
