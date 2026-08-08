import { all } from "@/lib/db";
import { zExperience, type Experience } from "./types";

/**
 * 心动标注的读取。
 *
 * ★ 这些标注是双分数模型唯一的 ground truth，也是把「发现」接回「排路线」的桥。
 *   写入在 `src/app/api/experiences/route.ts`。
 */

interface ReactionRow {
  experience_id: string;
  reaction: string;
  value_score: number;
  fit_score: number;
  snapshot: string;
  created_at: string;
}

export interface ExcitedExperience {
  experience: Experience;
  valueScore: number;
  fitScore: number;
  at: string;
}

/** 用户点了「想去」的体验，按当时的最终分降序。 */
export function loadExcitedExperiences(userId: string): ExcitedExperience[] {
  const rows = all<ReactionRow>(
    `select * from experience_reactions
      where user_id = ? and reaction = 'excited'
      order by created_at desc`,
    userId,
  );

  const out: ExcitedExperience[] = [];
  for (const row of rows) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(row.snapshot);
    } catch {
      continue; // 快照坏了就跳过，不要让整条链路崩掉
    }
    const parsed = zExperience.safeParse(parsedJson);
    if (!parsed.success) continue;
    out.push({
      experience: parsed.data,
      valueScore: row.value_score,
      fitScore: row.fit_score,
      at: row.created_at,
    });
  }

  return out.sort(
    (a, b) => (b.valueScore * b.fitScore) - (a.valueScore * a.fitScore),
  );
}
