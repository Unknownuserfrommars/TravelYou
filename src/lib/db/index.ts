import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import path from "node:path";

export type Row = Record<string, unknown>;

// M48_DB_PATH 让测试指向临时库；未设置时用项目内的 data/m48.db
const DB_PATH = process.env.M48_DB_PATH || path.join(process.cwd(), "data", "m48.db");
const SCHEMA_PATH = path.join(process.cwd(), "src", "lib", "db", "schema.sql");

// Next.js dev 会热重载模块，用 globalThis 保证连接与迁移只做一次。
const g = globalThis as unknown as { __m48db?: DatabaseSync };

function open(): DatabaseSync {
  const db = new DatabaseSync(DB_PATH);
  db.exec(readFileSync(SCHEMA_PATH, "utf8"));
  seedCatalog(db);
  return db;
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
    JSON.stringify({ timeoutMs: 180_000, maxTokens: 16000 }), ts);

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
