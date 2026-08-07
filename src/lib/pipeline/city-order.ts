import { estimateIntercityMinutes, haversine, pickIntercityMode } from "@/lib/geo";
import type { GeoPoint } from "@/lib/types/trip";
import type { PlaceProvider } from "@/lib/providers/place";

/**
 * 规格书 §8.1 城市顺序优化。
 *
 * ★ 这是【固定起终点的开放路径】问题，不是 TSP 回路。
 *   出发城与返程城位置固定，只有中间的目的地可以重排。
 *   按回路实现会得到错误结果。
 */

export interface CityNode {
  name: string;
  location: GeoPoint;
}

export interface OrderSuggestion {
  originalOrder: string[];
  suggestedOrder: string[];
  originalMinutes: number;
  suggestedMinutes: number;
  changed: boolean;
  estimated: boolean;
}

/** 目的地数超过此值时改用直线距离估算矩阵，避免 N² 次真实路线查询（§11.1）。 */
const REAL_MATRIX_MAX_DESTINATIONS = 6;

export async function buildCostMatrix(
  nodes: CityNode[],
  provider: PlaceProvider,
): Promise<{ matrix: number[][]; estimated: boolean }> {
  const n = nodes.length;
  const matrix: number[][] = Array.from({ length: n }, () => Array<number>(n).fill(0));
  const useReal = n - 2 <= REAL_MATRIX_MAX_DESTINATIONS;

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let minutes: number;
      if (useReal) {
        const info = await provider.getIntercityRoute(nodes[i].location, nodes[j].location);
        minutes = info.durationMinutes;
      } else {
        const meters = haversine(nodes[i].location, nodes[j].location);
        minutes = estimateIntercityMinutes(pickIntercityMode(meters), meters);
      }
      matrix[i][j] = minutes;
      matrix[j][i] = minutes;
    }
  }
  return { matrix, estimated: !useReal };
}

function pathCost(order: number[], matrix: number[][]): number {
  let total = 0;
  for (let i = 0; i < order.length - 1; i++) total += matrix[order[i]][order[i + 1]];
  return total;
}

/** 最近邻构造初始解：从 origin 出发依次选最近的未访问目的地，末尾接 returnCity。 */
function nearestNeighbor(matrix: number[][], n: number): number[] {
  const originIdx = 0;
  const returnIdx = n - 1;
  const unvisited = new Set<number>();
  for (let i = 1; i < n - 1; i++) unvisited.add(i);

  const order = [originIdx];
  let current = originIdx;
  while (unvisited.size) {
    let best = -1;
    let bestCost = Infinity;
    for (const candidate of unvisited) {
      if (matrix[current][candidate] < bestCost) {
        bestCost = matrix[current][candidate];
        best = candidate;
      }
    }
    order.push(best);
    unvisited.delete(best);
    current = best;
  }
  order.push(returnIdx);
  return order;
}

/** 2-opt 局部优化。★ 只反转内部区间，端点永不移动。 */
function twoOpt(order: number[], matrix: number[][]): number[] {
  const v = [...order];
  const last = v.length - 1;
  let improved = true;
  let rounds = 0;

  while (improved && rounds < 50) {
    improved = false;
    rounds++;
    for (let i = 1; i < last; i++) {
      for (let j = i + 1; j < last; j++) {
        const before = matrix[v[i - 1]][v[i]] + matrix[v[j]][v[j + 1]];
        const after = matrix[v[i - 1]][v[j]] + matrix[v[i]][v[j + 1]];
        if (after < before - 1e-9) {
          for (let a = i, b = j; a < b; a++, b--) [v[a], v[b]] = [v[b], v[a]];
          improved = true;
        }
      }
    }
  }
  return v;
}

/**
 * @param origin      出发城
 * @param destinations 用户输入顺序的目的地（顺序会被保留用于对比）
 * @param returnCity  返程城
 */
export async function suggestCityOrder(
  origin: CityNode,
  destinations: CityNode[],
  returnCity: CityNode,
  provider: PlaceProvider,
): Promise<OrderSuggestion> {
  const nodes = [origin, ...destinations, returnCity];
  const { matrix, estimated } = await buildCostMatrix(nodes, provider);

  const originalIdx = nodes.map((_, i) => i); // 0,1,...,n-1 即用户原顺序
  const suggestedIdx = twoOpt(nearestNeighbor(matrix, nodes.length), matrix);

  const originalMinutes = pathCost(originalIdx, matrix);
  const suggestedMinutes = pathCost(suggestedIdx, matrix);

  const originalOrder = destinations.map((d) => d.name);
  const suggestedOrder = suggestedIdx.slice(1, -1).map((i) => nodes[i].name);

  return {
    originalOrder,
    suggestedOrder,
    originalMinutes,
    suggestedMinutes,
    changed: originalOrder.join("|") !== suggestedOrder.join("|"),
    estimated,
  };
}

/** 城际总时长 vs 总天数的可行性检查（规则 V-ROUTE-02）。 */
export function isRouteFeasible(totalIntercityMinutes: number, totalDays: number): boolean {
  return totalIntercityMinutes <= totalDays * 8 * 60;
}
