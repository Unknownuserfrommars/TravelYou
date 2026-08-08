/** 公交数据探针：末班车 + 换乘方案。 */
import { readFileSync } from "node:fs";
for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const i = line.indexOf("=");
  if (i > 0 && !line.trimStart().startsWith("#")) {
    process.env[line.slice(0, i).trim()] ||= line.slice(i + 1).trim();
  }
}
const { planTransit, checkLastBus, searchBusLines } = await import("@/lib/providers/transit/amap-bus");

const plan = await planTransit(
  { lng: 120.155, lat: 30.274 }, { lng: 120.212, lat: 30.259 }, "杭州",
);
console.log("=== 公交换乘方案 ===");
console.log(plan ? JSON.stringify(plan, null, 1) : "(无)");

if (plan?.lineNames.length) {
  console.log("\n=== 末班车检查 ===");
  for (const arrive of ["18:30", "21:40", "23:10"]) {
    const r = await checkLastBus(plan.lineNames, arrive, "杭州");
    console.log(`  到站 ${arrive} → ${
      r.unknown ? "⚠️ 末班车未知（不当成没问题）"
        : r.missed ? `✗ 赶不上，${r.lineName} 末班 ${r.earliestLastTime}`
        : `✓ 赶得上（最早收班 ${r.earliestLastTime}）`}`);
  }
}

console.log("\n=== 拿不到线路时必须报「未知」而不是「安全」 ===");
const none = await checkLastBus([], "23:00", "杭州");
console.log(`  unknown=${none.unknown}  missed=${none.missed}`);

console.log("\n=== 一条线路的原始数据 ===");
console.log(JSON.stringify((await searchBusLines("杭州", "1路"))[0], null, 1));
process.exit(0);
