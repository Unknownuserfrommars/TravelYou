import type { VerifiedPlace } from "@/lib/providers/place";
import type { DayPlan } from "@/lib/types/trip";

export interface DuplicateRepairResult {
  replaced: number;
  removed: number;
}

function addRepairNote(day: DayPlan, note: string) {
  day.notes = [note, ...day.notes].slice(0, 3);
}

/**
 * 用同城、已由地点数据源核验且全程尚未使用的 POI 替换重复项。
 * 这一步发生在 enrich / 路线查询之前，所以替换后坐标、交通和预算都会重新计算。
 */
export function repairDuplicateActivities(
  days: DayPlan[],
  poiByCity: Map<string, VerifiedPlace[]>,
): DuplicateRepairResult {
  const used = new Set<string>();
  let replaced = 0;
  let removed = 0;

  for (const day of [...days].sort((a, b) => a.dayIndex - b.dayIndex)) {
    const idsAlreadyOnDay = new Set(day.activities.map((activity) => activity.poiId));
    const nextActivities: DayPlan["activities"] = [];

    for (const activity of day.activities) {
      if (!used.has(activity.poiId)) {
        used.add(activity.poiId);
        nextActivities.push(activity);
        continue;
      }

      const candidates = (poiByCity.get(day.cityName) ?? []).filter(
        (candidate) => !used.has(candidate.poiId) && !idsAlreadyOnDay.has(candidate.poiId),
      );
      const replacement = candidates.find((candidate) => candidate.category !== activity.category)
        ?? candidates[0];

      if (!replacement) {
        removed += 1;
        addRepairNote(day, `已自动移除重复景点「${activity.name}」（没有未使用的可靠候选可替换）。`);
        continue;
      }

      used.add(replacement.poiId);
      idsAlreadyOnDay.add(replacement.poiId);
      replaced += 1;
      nextActivities.push({
        ...activity,
        poiId: replacement.poiId,
        name: replacement.name,
        category: replacement.category,
        location: replacement.location,
        address: replacement.address,
        amapUri: `https://uri.amap.com/marker?position=${replacement.location.lng},${replacement.location.lat}&name=${encodeURIComponent(replacement.name)}`,
        durationMinutes: Math.max(15, Math.min(480, replacement.suggestedMinutes)),
        ticketCents: replacement.ticketCents,
        suitableFor: replacement.tags,
        reason: `自动替换重复安排；${replacement.name}是同城且已核验的未使用候选。`,
      });
      addRepairNote(day, `已自动将重复景点「${activity.name}」替换为「${replacement.name}」。`);
    }

    day.activities = nextActivities;
    day.activities.forEach((activity, index) => (activity.order = index + 1));
  }

  return { replaced, removed };
}

/**
 * 校验层兜底：如果上游没有候选池可供替换，也必须直接删掉重复项，不能只给警告。
 */
export function removeDuplicateActivities(days: DayPlan[]): number {
  const used = new Set<string>();
  let removed = 0;

  for (const day of [...days].sort((a, b) => a.dayIndex - b.dayIndex)) {
    const duplicateNames: string[] = [];
    day.activities = day.activities.filter((activity) => {
      if (used.has(activity.poiId)) {
        duplicateNames.push(activity.name);
        removed += 1;
        return false;
      }
      used.add(activity.poiId);
      return true;
    });
    if (duplicateNames.length) {
      addRepairNote(day, `已自动移除重复安排：${duplicateNames.join("、")}。`);
    }
  }

  return removed;
}
