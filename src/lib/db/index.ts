import { DatabaseSync } from "node:sqlite";
import { SCHEMA_SQL } from "./schema";

export type Row = Record<string, unknown>;

// M48_DB_PATH 让测试指向临时库；未设置时用项目内的 data/m48.db。
// 不用 node:path —— 见 schema.ts 顶部注释，避免把 node: 内置模块带进 bundle。
const DB_PATH = process.env.M48_DB_PATH || `${process.cwd()}/data/m48.db`;

// Next.js dev 会热重载模块，用 globalThis 保证连接与迁移只做一次。
const g = globalThis as unknown as { __m48db?: DatabaseSync };

function open(): DatabaseSync {
  const db = new DatabaseSync(DB_PATH);
  db.exec(SCHEMA_SQL);
  addMissingColumns(db);
  migrateMysteryTrips(db);
  seedCatalog(db);
  startSweeperOnce();
  return db;
}

/**
 * 给已存在的表补新增的列。
 *
 * ★ `create table if not exists` **加不了列** —— 表已经在了它就整段跳过。
 *   这个坑真实踩过：给 mystery_boxes 加 tier 之后线上直接
 *   「table mystery_boxes has no column named tier」500，
 *   当时只能靠删表重建应付。有了这一段就不用再删数据了。
 *
 * ★ 只做「加列」这一种迁移。改类型、删列、加约束都不在这里 ——
 *   那些需要 SQLite 的重建表流程，不该藏在一个静默的启动钩子里。
 */
const ADDED_COLUMNS: { table: string; column: string; definition: string }[] = [
  // Supabase 只做认证，本地 users 用这一列跟它对上（见 auth/supabase.ts）
  { table: "users", column: "supabase_user_id", definition: "text" },
  /*
   * ★ 失败原因原来只进 console.error，落在服务器 stdout 里。
   *   结果线上报「地图或数据服务暂时不可用」时，没有 SSH 就完全查不出
   *   到底是缺 Key、被限流、还是上游真挂了 —— 一个码盖住了三种完全不同的病。
   *   写进任务行，管理台就能直接看到。★ 写入前必须过 redactDetail：
   *   高德把 key 放在 query string 里，不抹就等于把密钥抄进数据库。
   */
  { table: "generation_jobs", column: "error_detail", definition: "text" },
];

function addMissingColumns(db: DatabaseSync): void {
  for (const { table, column, definition } of ADDED_COLUMNS) {
    let existing: { name: string }[];
    try {
      existing = db.prepare(`pragma table_info(${table})`).all() as { name: string }[];
    } catch {
      continue; // 表还不存在（schema 里被删了）就跳过
    }
    if (!existing.length || existing.some((c) => c.name === column)) continue;
    db.exec(`alter table ${table} add column ${column} ${definition}`);
    console.log(`[m48] 已为 ${table} 补上列 ${column}`);
  }
  // 一个 Supabase 账号只能对应一个本地用户
  db.exec(
    `create unique index if not exists users_supabase_idx
       on users (supabase_user_id) where supabase_user_id is not null`,
  );
}

/**
 * 旧版本允许同一用户同时存在多个 active 盲盒。迁移时保留最新一趟，
 * 将更早的重复记录标记为已放弃，再用部分唯一索引把规则落到数据库层。
 */
function migrateMysteryTrips(db: DatabaseSync): void {
  const ts = new Date().toISOString();
  db.prepare(
    `update mystery_trips
        set status = 'abandoned', updated_at = ?
      where status = 'active'
        and exists (
          select 1 from mystery_trips newer
           where newer.user_id = mystery_trips.user_id
             and newer.status = 'active'
             and (newer.created_at > mystery_trips.created_at
               or (newer.created_at = mystery_trips.created_at and newer.id > mystery_trips.id))
        )`,
  ).run(ts);
  db.exec(
    `create unique index if not exists mystery_trips_one_active
       on mystery_trips (user_id) where status = 'active'`,
  );
}

/**
 * 拉起兜底扫描。
 *
 * ★ 不用 Next 的 instrumentation.ts：那个入口会被同时编译到 edge runtime，
 *   而它经 sweeper → db 依赖 node:sqlite / node:fs，webpack 报
 *   UnhandledSchemeError，结果所有 API 路由 500。
 *   改成在首次打开数据库时启动 —— 那一定发生在 Node runtime 里。
 *   动态 import 同时避免 db ↔ sweeper 的循环依赖。
 */
function startSweeperOnce(): void {
  void import("@/lib/pipeline/sweeper")
    .then(({ sweepStuckJobs, startSweeper }) => {
      sweepStuckJobs(); // 先清掉上次进程遗留的孤儿任务
      startSweeper();
    })
    .catch((err) => console.error("[m48] sweeper failed to start:", err));
}

export function getDb(): DatabaseSync {
  if (!g.__m48db) g.__m48db = open();
  return g.__m48db;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function uuid(): string {
  return crypto.randomUUID();
}

/**
 * 事务包装。node:sqlite 是同步的，且 SQLite 本身串行化写入，
 * 因此 BEGIN IMMEDIATE + 同步函数体即可获得规格书 §5.3 想要的原子性
 * （Postgres 版靠 SELECT ... FOR UPDATE，这里靠 SQLite 的写锁）。
 *
 * ★ 可重入：SQLite 不支持嵌套 BEGIN。内层 tx() 直接并入外层事务，
 *   只有最外层负责 BEGIN/COMMIT/ROLLBACK。这样
 *   `tx(() => { reserveCredits(); insertJob(); })` 才能真正原子。
 */
let txDepth = 0;

export function tx<T>(fn: () => T): T {
  const db = getDb();
  if (txDepth > 0) {
    txDepth++;
    try {
      return fn();
    } finally {
      txDepth--;
    }
  }

  db.exec("begin immediate");
  txDepth = 1;
  try {
    const out = fn();
    db.exec("commit");
    return out;
  } catch (err) {
    try {
      db.exec("rollback");
    } catch {
      /* rollback 失败时保留原始错误 */
    }
    throw err;
  } finally {
    txDepth = 0;
  }
}

export function all<T = Row>(sql: string, ...params: unknown[]): T[] {
  return getDb()
    .prepare(sql)
    .all(...(params as never[])) as T[];
}

export function get<T = Row>(sql: string, ...params: unknown[]): T | undefined {
  return getDb()
    .prepare(sql)
    .get(...(params as never[])) as T | undefined;
}

export function run(sql: string, ...params: unknown[]) {
  return getDb()
    .prepare(sql)
    .run(...(params as never[]));
}

/** 目录数据：模型档位、日期倍率、充值包留位。幂等。 */
function seedCatalog(db: DatabaseSync) {
  const ts = new Date().toISOString();

  const plan = db.prepare(
    `insert into model_plans
       (id, display_name, provider, model_id, thinking, base_credits, enabled, sort_order, config, updated_at)
     values (?,?,?,?,?,?,?,?,?,?)
     on conflict(id) do nothing`,
  );
  // 规格书 §3.1：两档均为 DeepSeek，精品档 = v4-pro + 思考模式
  // 两档统一使用 deepseek-v4-flash（2026-07-31 版），只靠思考模式区分。
  // v4-pro 是 preview，benchmark 不及 flash，已不再使用。
  // maxTokens 需覆盖 reasoning + content：精品档开思考，预算要给足，
  // 否则推理吃光 token 会返回 finish_reason="length" 且 content 为空。
  plan.run("quick", "快速规划", "deepseek", "deepseek-v4-flash", 0, 100, 1, 0,
    JSON.stringify({ timeoutMs: 90_000, maxTokens: 8000 }), ts);
  plan.run("premium", "精品规划", "deepseek", "deepseek-v4-flash", 1, 500, 1, 1,
    JSON.stringify({ timeoutMs: 240_000, maxTokens: 32000 }), ts);

  // 已存在的库需要跟着迁移：模型 ID 与精品档定价都变了
  db.prepare(
    `update model_plans set model_id = 'deepseek-v4-flash', updated_at = ?
      where model_id = 'deepseek-v4-pro'`,
  ).run(ts);

  const mult = db.prepare(
    `insert into duration_multipliers (min_days, max_days, multiplier)
     values (?,?,?) on conflict(min_days) do nothing`,
  );
  mult.run(1, 7, 1.0);
  mult.run(8, 14, 1.5);
  mult.run(15, 30, 2.0);

  // 充值包：首轮全部 enabled=0，仅在 /pricing 展示「即将开放」
  const pkg = db.prepare(
    `insert into credit_packages (id, name, credits, amount_minor, currency, enabled, sort_order)
     values (?,?,?,?,?,?,?) on conflict(id) do nothing`,
  );
  pkg.run("starter", "入门包", 1000, 990, "cny", 0, 0);
  pkg.run("regular", "常用包", 3300, 2990, "cny", 0, 1);
  pkg.run("deep", "深度包", 8000, 6990, "cny", 0, 2);
}
