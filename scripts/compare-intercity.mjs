// 对照工具：打印某一航段在三档预算下各自的候选排序与选择理由。
// node --import ./tests/register.mjs scripts/compare-intercity.mjs [出发] [到达] [+天数] [排除的方式,逗号分隔]
import { readFileSync } from "node:fs";
for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const i = line.indexOf("="); if (i > 0) process.env[line.slice(0, i).trim()] ||= line.slice(i + 1).trim();
}

const { planIntercityLeg } = await import("@/lib/pipeline/intercity");
const { getPlaceProvider } = await import("@/lib/providers/place");
const { haversine } = await import("@/lib/geo");
const { STAY_RATE, roomsFor } = await import("@/lib/pipeline/rebudget");

const fromName = process.argv[2] || "上海";
const toName = process.argv[3] || "北京";
const offset = Number(process.argv[4] ?? 7);
const travelers = 2;
// P1 硬需求：例如 flight —— 用来肉眼确认「说了不坐飞机就真的不飞」
const avoidModes = (process.argv[5] || "").split(",").map((s) => s.trim()).filter(Boolean);

const date = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date(Date.now() + offset * 86_400_000));

const provider = getPlaceProvider();
const from = await provider.geocodeCity(fromName);
const to = await provider.geocodeCity(toName);
const distanceMeters = haversine(from.location, to.location);

console.log(`${fromName} → ${toName}  ${date}  直线 ${(distanceMeters / 1000).toFixed(0)}km  ${travelers} 人\n`);

const yuan = (c) => `¥${Math.round(c / 100)}`;

for (const budgetMode of ["budget", "balanced", "comfortable"]) {
  const hotelNightCents = STAY_RATE[to.tier][budgetMode] * roomsFor(travelers);
  const decision = await planIntercityLeg({
    from, to, date, travelers, budgetMode, distanceMeters,
    isReturnLeg: false, hotelNightCents, flightQuotaLeft: 4, avoidModes,
  });
  const label = { budget: "穷游", balanced: "均衡", comfortable: "舒适" }[budgetMode];
  if (!decision) { console.log(`【${label}】无候选（数据源查不到）
`); continue; }
  if (!decision.winner) { console.log(`【${label}】${decision.reason}
`); continue; }

  console.log(`【${label}】选中：${decision.winner.strategy}  ${decision.reason}`);
  for (const { candidate: c, cost } of decision.ranked.slice(0, 5)) {
    const refs = c.segments.map((s) => s.ref).filter(Boolean).join("+") || "-";
    console.log(
      `   ${c === decision.winner ? "→" : " "} ${c.strategy.padEnd(16)} ${refs.padEnd(14)}`
      + ` ${c.departTime}-${c.arriveTime}${c.arriveDayOffset ? `+${c.arriveDayOffset}d` : "  "}`
      + ` 门到门${String(c.doorToDoorMinutes).padStart(4)}分`
      + ` 票${yuan(cost.ticketCents).padStart(7)}`
      + ` 时间${yuan(cost.timeCents).padStart(7)}`
      + ` 时段${yuan(cost.scheduleCents).padStart(7)}`
      + ` 省宿${yuan(cost.hotelSavingCents).padStart(6)}`
      + ` = ${yuan(cost.generalizedCents).padStart(8)}`,
    );
  }
  console.log("");
}
process.exit(0);
