// 在 Next.js 之外直接跑一次完整生成管线，用于定位卡点。
// 用法: node --import ./tests/register.mjs scripts/run-pipeline.mjs [quick|premium]
import { readFileSync } from "node:fs";

for (const line of readFileSync(".env.local", "utf8").split("\n")) {
  const i = line.indexOf("=");
  if (i > 0) process.env[line.slice(0, i).trim()] ||= line.slice(i + 1).trim();
}

const { nowIso, run, uuid, get } = await import("@/lib/db");
const { ensureAccount, grantCredits, reserveCredits, getAccount } = await import("@/lib/credits/ledger");
const { runGeneration } = await import("@/lib/pipeline/run");

const planId = process.argv[2] || "quick";
const chinaDate = (offset) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date(Date.now() + offset * 86_400_000));
const clockMinutes = (value) => {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
};

const userId = uuid();
run("insert into users (id, email, role, created_at) values (?,?,?,?)",
  userId, `pipeline-${userId.slice(0, 8)}@local.test`, "user", nowIso());
ensureAccount(userId);
grantCredits(userId, 2000, "pipeline test", uuid());

const request = {
  originCity: "上海", returnCity: "上海",
  startDate: chinaDate(7), endDate: chinaDate(10),
  cities: [{ name: "北京", order: 0 }, { name: "天津", order: 1 }],
  travelers: { count: 2, groupType: "couple" },
  totalBudget: { amountCents: 600000, currency: "CNY" },
  interests: ["历史", "美食"],
  pace: "balanced", budgetMode: "balanced",
  specialRequirements: "想避开人多的地方",
};

const quoteId = uuid();
const jobId = uuid();
const plan = get("select model_id, base_credits from model_plans where id = ?", planId);
const credits = plan.base_credits;

run(`insert into generation_quotes (id, user_id, model_plan_id, trip_days, quoted_credits, request_hash, created_at, expires_at)
     values (?,?,?,?,?,?,?,?)`,
  quoteId, userId, planId, 4, credits, "x", nowIso(),
  new Date(Date.now() + 600000).toISOString());

reserveCredits(userId, jobId, credits);
run(`insert into generation_jobs (id, user_id, quote_id, idempotency_key, status, quoted_credits,
       model_plan_id, model_id, trip_request, created_at)
     values (?,?,?,?, 'queued', ?,?,?,?,?)`,
  jobId, userId, quoteId, uuid(), credits, planId, plan.model_id,
  JSON.stringify(request), nowIso());

console.log(`job ${jobId} (${planId} / ${plan.model_id}), 冻结 ${credits} Credits`);

const started = Date.now();
const ticker = setInterval(() => {
  const j = get("select stage, status from generation_jobs where id = ?", jobId);
  console.log(`  [${((Date.now() - started) / 1000).toFixed(0)}s] ${j.status} / ${j.stage ?? "-"}`);
}, 3000);

await runGeneration(jobId);
clearInterval(ticker);

const job = get("select * from generation_jobs where id = ?", jobId);
const acct = getAccount(userId);
console.log(`\n结果: ${job.status}  用时 ${((Date.now() - started) / 1000).toFixed(1)}s`);
console.log(`错误: ${job.error_code ?? "无"}`);
console.log(`tokens: in=${job.input_tokens} out=${job.output_tokens} reasoning=${job.reasoning_tokens}`);
console.log(`成本: $${(job.provider_cost_usd ?? 0).toFixed(5)}`);
console.log(`账户: available=${acct.available} reserved=${acct.reserved}`);

if (job.itinerary_id) {
  const it = get("select trip_plan from itineraries where id = ?", job.itinerary_id);
  const tp = JSON.parse(it.trip_plan);
  console.log(`\n《${tp.summary.title}》`);
  console.log(`预计 ¥${(tp.summary.estimatedTotalCents / 100).toFixed(0)} / 预算 ¥${(tp.summary.totalBudgetCents / 100).toFixed(0)}`);
  // 火车与飞机的两端耗时不同，时间窗断言必须按实际方式取缓冲
  const ARRIVAL_BUFFER = { rail: 60, flight: 120 };
  const DEPARTURE_BUFFER = { rail: 90, flight: 180 };

  console.log("\n跨城交通:");
  for (const [index, leg] of tp.intercityLegs.entries()) {
    if (!['highspeed_rail', 'train', 'flight'].includes(leg.mode)) {
      throw new Error(`烟雾测试发现意外的交通方式: ${leg.mode}`);
    }
    const kind = leg.mode === 'flight' ? 'flight' : 'rail';
    const option = leg.options[0];
    const vehicle = leg.vehicleMinutes ? `乘坐${leg.vehicleMinutes}分/` : "";
    console.log(
      `  ${leg.fromCity} → ${leg.toCity} [${leg.mode}]: ${option?.providerRef ?? "估算"}`
      + ` ${option?.departTime ?? ""}–${option?.arriveTime ?? ""}`
      + ` (${vehicle}门到门${leg.durationMinutes}分)`,
    );
    if (!option?.providerRef) continue;
    const isReturn = index === tp.intercityLegs.length - 1;
    const day = tp.days.find((candidate) =>
      candidate.date === leg.departDate
      && candidate.cityName === (isReturn ? leg.fromCity : leg.toCity));
    if (!day) continue;
    if (!isReturn && option.arriveTime) {
      const earliest = clockMinutes(option.arriveTime) + ARRIVAL_BUFFER[kind];
      if (day.activities.some((activity) => clockMinutes(activity.startTime) < earliest)) {
        throw new Error(`烟雾测试发现活动早于 ${option.providerRef} 到达时窗（${kind}）`);
      }
    }
    if (isReturn && option.departTime) {
      const latest = clockMinutes(option.departTime) - DEPARTURE_BUFFER[kind];
      if (day.activities.some((activity) => clockMinutes(activity.startTime) + activity.durationMinutes > latest)) {
        throw new Error(`烟雾测试发现活动晚于 ${option.providerRef} 出发时窗（${kind}）`);
      }
    }
  }
  for (const d of tp.days) {
    console.log(`\n第${d.dayIndex}天 ${d.date} ${d.cityName}${d.theme ? ` — ${d.theme}` : ""}`);
    d.activities.forEach((a, i) => {
      console.log(`  ${a.startTime} ${a.name} (${a.durationMinutes}分, ${a.poiId})`);
      const t = d.transits[i];
      if (t) console.log(`         ↓ ${t.mode} ${t.durationMinutes}分 ${(t.distanceMeters / 1000).toFixed(1)}km`);
    });
  }
  console.log("\n警告:");
  for (const w of tp.warnings) console.log(`  [${w.code}] ${w.message}`);
}
process.exit(0);
