// 验证 AmapPlaceProvider 的三个方法：城市解析 / POI 检索 / 市内路线。
// node --import ./tests/register.mjs scripts/probe-amap.mjs
import { readFileSync } from "node:fs";

for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const i = line.indexOf("=");
  if (i > 0) process.env[line.slice(0, i).trim()] ||= line.slice(i + 1).trim();
}

const { getPlaceProvider, isLivePlaceData } = await import("@/lib/providers/place");

console.log("isLivePlaceData:", isLivePlaceData());
const provider = getPlaceProvider();
console.log("provider:", provider.id, "| sourceType:", provider.sourceType);

try {
  const bj = await provider.geocodeCity("北京");
  console.log("\ngeocodeCity(北京):", JSON.stringify(bj));

  const pois = await provider.searchPois(bj, ["历史", "美食"], 12);
  console.log(`\nsearchPois -> ${pois.length} 个候选:`);
  for (const p of pois.slice(0, 8)) {
    console.log(`  ${p.poiId} | ${p.name} | ${p.category.slice(0, 24)} | ${p.address.slice(0, 24)}`);
  }

  if (pois.length >= 2) {
    const route = await provider.getCityRoute(pois[0].location, pois[1].location, "driving");
    console.log(
      `\ngetCityRoute(${pois[0].name} → ${pois[1].name}): ` +
      `${route.durationMinutes} 分钟 / ${(route.distanceMeters / 1000).toFixed(1)} km ` +
      `| ${route.sourceType} | ${route.provider}`,
    );
  }

  const tj = await provider.geocodeCity("天津");
  const inter = await provider.getIntercityRoute(bj.location, tj.location);
  console.log(`\ngetIntercityRoute(北京 → 天津): ${inter.durationMinutes} 分钟 | ${inter.sourceType}`);

  // 第二次调用应命中缓存
  const t0 = Date.now();
  await provider.geocodeCity("北京");
  console.log(`\n缓存命中检查: 第二次 geocodeCity 耗时 ${Date.now() - t0}ms`);

  console.log("\n✅ AmapPlaceProvider 可用");
} catch (err) {
  console.log("\n❌ 失败:", err?.code ?? "", err?.message ?? err);
  console.log("detail:", err?.detail ?? "(无)");
}
process.exit(0);
