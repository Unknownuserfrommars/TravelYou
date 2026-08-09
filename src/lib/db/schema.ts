/**
 * M48 本地 MVP schema（SQLite）。对应规格书 §5。
 *
 * ★ 以 TS 字符串而非 .sql 文件保存：db/index.ts 若用 readFileSync 读盘，
 *   就会把 node:fs 带进 bundle，而 instrumentation 会被编译到 edge runtime，
 *   webpack 报 UnhandledSchemeError 并让所有 API 路由 500。
 *   内联后该模块与打包器无关，也不再依赖进程工作目录。
 */
export const SCHEMA_SQL = `
-- M48 本地 MVP schema (SQLite)
-- 对应规格书 §5。本地版与 Postgres 版的差异见 README「与规格书的偏差」。
--   uuid        -> text（应用侧 crypto.randomUUID()）
--   timestamptz -> text（ISO8601 UTC，形如 2026-08-08T03:04:05.000Z）
--   jsonb       -> text（JSON 字符串）
--   enum        -> text + CHECK
--   RLS         -> 无。单进程服务端，归属校验在查询层强制（见 lib/db/guards.ts）

pragma journal_mode = WAL;
pragma foreign_keys = on;

-- ── 用户与会话 ──────────────────────────────────────────────────────────────

create table if not exists users (
  id          text primary key,
  email       text not null unique,
  role        text not null default 'user' check (role in ('user','admin')),
  created_at  text not null
);

create table if not exists otp_codes (
  email       text not null,
  code        text not null,
  expires_at  text not null,
  consumed    integer not null default 0,
  attempts    integer not null default 0,
  created_at  text not null
);
create index if not exists otp_codes_email_idx on otp_codes (email, created_at desc);

create table if not exists sessions (
  id          text primary key,
  user_id     text not null references users(id) on delete cascade,
  created_at  text not null,
  expires_at  text not null
);
create index if not exists sessions_user_idx on sessions (user_id);

-- ── Credits ────────────────────────────────────────────────────────────────

create table if not exists credit_accounts (
  user_id     text primary key references users(id) on delete cascade,
  available   integer not null default 0,          -- 允许为负（拒付场景）
  reserved    integer not null default 0,
  version     integer not null default 0,
  updated_at  text not null,
  check (reserved >= 0)
);

create table if not exists credit_ledger (
  id               text primary key,
  user_id          text not null references users(id) on delete cascade,
  type             text not null check (type in
                     ('grant','redeem','purchase','reserve','settle','release','refund','chargeback')),
  available_delta  integer not null,
  reserved_delta   integer not null,
  available_after  integer not null,
  reserved_after   integer not null,
  reference_type   text not null,
  reference_id     text,
  metadata         text not null default '{}',
  created_at       text not null,
  check (available_delta <> 0 or reserved_delta <> 0)
);
create index if not exists credit_ledger_user_idx on credit_ledger (user_id, created_at desc);

-- 幂等的最后一道防线：同一引用同一类型只能有一条流水（规格书 §5.2）
create unique index if not exists credit_ledger_ref_uniq
  on credit_ledger (type, reference_type, reference_id)
  where reference_id is not null;

-- 账本只可追加（规格书 §5.2 / §15.3）
create trigger if not exists credit_ledger_no_update
  before update on credit_ledger
begin
  select raise(ABORT, 'credit_ledger is append-only');
end;

create trigger if not exists credit_ledger_no_delete
  before delete on credit_ledger
begin
  select raise(ABORT, 'credit_ledger is append-only');
end;

-- ── 目录 ───────────────────────────────────────────────────────────────────

create table if not exists model_plans (
  id            text primary key,
  display_name  text not null,
  provider      text not null,
  model_id      text not null,
  thinking      integer not null default 0,
  base_credits  integer not null check (base_credits > 0),
  enabled       integer not null default 1,
  sort_order    integer not null default 0,
  config        text not null default '{}',
  updated_at    text not null
);

create table if not exists duration_multipliers (
  min_days    integer primary key,
  max_days    integer not null,
  multiplier  real not null
);

-- 充值包：建表留位，首轮全部 enabled=0（规格书 §5.4 / §6）
create table if not exists credit_packages (
  id                  text primary key,
  name                text not null,
  credits             integer not null,
  amount_minor        integer not null,
  currency            text not null default 'cny',
  provider_price_ref  text,
  enabled             integer not null default 0,
  sort_order          integer not null default 0
);

-- ── 支付（适配器留位，首轮只有 admin_grant / redeem）────────────────────────

create table if not exists purchases (
  id                   text primary key,
  user_id              text not null references users(id) on delete cascade,
  package_id           text references credit_packages(id),
  provider             text not null,
  provider_session_id  text,
  provider_event_id    text,
  credits              integer not null,
  amount_minor         integer not null default 0,
  currency             text not null default 'cny',
  status               text not null default 'pending'
                         check (status in ('pending','paid','failed','refunded','chargeback')),
  created_at           text not null,
  paid_at              text
);
create unique index if not exists purchases_provider_event_uniq
  on purchases (provider, provider_event_id) where provider_event_id is not null;
create index if not exists purchases_user_idx on purchases (user_id, created_at desc);

create table if not exists redeem_codes (
  code        text primary key,
  credits     integer not null check (credits > 0),
  batch       text,
  used_by     text references users(id),
  used_at     text,
  expires_at  text,
  created_at  text not null
);
create index if not exists redeem_codes_batch_idx on redeem_codes (batch);

-- ── 生成 ───────────────────────────────────────────────────────────────────

create table if not exists generation_quotes (
  id              text primary key,
  user_id         text not null references users(id) on delete cascade,
  model_plan_id   text not null references model_plans(id),
  trip_days       integer not null check (trip_days between 1 and 30),
  quoted_credits  integer not null,
  request_hash    text not null,
  created_at      text not null,
  expires_at      text not null
);
create index if not exists generation_quotes_user_idx on generation_quotes (user_id, created_at desc);

create table if not exists generation_jobs (
  id                   text primary key,
  user_id              text not null references users(id) on delete cascade,
  quote_id             text not null references generation_quotes(id),
  idempotency_key      text not null,
  status               text not null default 'queued'
                         check (status in ('queued','running','succeeded','failed','refunded')),
  stage                text,
  progress             integer not null default 0,
  quoted_credits       integer not null,
  model_plan_id        text not null,
  model_id             text not null,
  input_tokens         integer,
  output_tokens        integer,
  reasoning_tokens     integer,
  cached_input_tokens  integer,
  provider_cost_usd    real,
  error_code           text,
  itinerary_id         text,
  trip_request         text not null,
  created_at           text not null,
  started_at           text,
  finished_at          text
);
create unique index if not exists generation_jobs_idem_uniq
  on generation_jobs (user_id, idempotency_key);
-- 每用户同时最多一个生成任务，数据库层强制（规格书 §5.6）
create unique index if not exists generation_jobs_one_active
  on generation_jobs (user_id) where status in ('queued','running');
create index if not exists generation_jobs_status_idx on generation_jobs (status, created_at);

create table if not exists itineraries (
  id                 text primary key,
  user_id            text not null references users(id) on delete cascade,
  generation_job_id  text not null unique references generation_jobs(id),
  trip_request       text not null,
  trip_plan          text not null,
  budget_mode        text not null check (budget_mode in ('budget','balanced','comfortable')),
  created_at         text not null,
  updated_at         text not null
);
create index if not exists itineraries_user_idx on itineraries (user_id, created_at desc);

-- ── Traveler DNA（旅行基因）────────────────────────────────────────────

create table if not exists traveler_profiles (
  user_id     text primary key references users(id) on delete cascade,
  dna         text not null,
  version     integer not null default 1,
  created_at  text not null,
  updated_at  text not null
);

-- 变更记录：每次采纳/丢弃了哪些字段，便于解释画像是怎么长成这样的
create table if not exists traveler_profile_events (
  id          text primary key,
  user_id     text not null references users(id) on delete cascade,
  applied     text not null,
  rejected    text not null,
  created_at  text not null
);
create index if not exists traveler_profile_events_user_idx
  on traveler_profile_events (user_id, created_at desc);

-- ★ 心动标注 —— 双分数模型唯一的 ground truth。
--    「我原来不知道」校准 Experience Value，「我真想去」校准 Personal Fit。
--    这是唯一广告买不通的数据：用户自己标的。
--    连同当时的分数一起存快照，否则权重一改就无法回溯校准。
create table if not exists experience_reactions (
  user_id       text not null references users(id) on delete cascade,
  experience_id text not null,
  -- excited=心动 / meh=无感 / been=已经去过
  reaction      text not null check (reaction in ('excited','meh','been')),
  -- 标注当时的分数快照，用于事后校准权重
  value_score   integer not null,
  fit_score     integer not null,
  snapshot      text not null,
  created_at    text not null,
  primary key (user_id, experience_id)
);
create index if not exists experience_reactions_user_idx
  on experience_reactions (user_id, created_at desc);

-- ── 开盲盒式旅行 ──────────────────────────────────────────────────────────
--
-- ★ 盲盒是**状态层**，不是新的规划器：完整且已验证的行程仍存在 itineraries，
--   这里只记「什么时候揭晓哪一项」。
create table if not exists mystery_trips (
  id            text primary key,
  user_id       text not null references users(id) on delete cascade,
  itinerary_id  text not null references itineraries(id) on delete cascade,
  status        text not null check (status in ('active','completed','abandoned')),
  created_at    text not null,
  updated_at    text not null
);
create index if not exists mystery_trips_user_idx on mystery_trips (user_id, created_at desc);

-- 交通盲盒单独存候选池、当前抽取和最终确认快照。
-- confirmed_draw_json 一旦写入就不再改变，确保「确认即锁定」不是前端约定。
create table if not exists mystery_transport_state (
  trip_id               text primary key references mystery_trips(id) on delete cascade,
  pool_json              text not null,
  current_draw_json      text not null,
  refreshes_used         integer not null default 0 check (refreshes_used between 0 and 3),
  confirmed_at           text,
  confirmed_draw_json    text,
  updated_at             text not null,
  check ((confirmed_at is null and confirmed_draw_json is null)
      or (confirmed_at is not null and confirmed_draw_json is not null))
);

-- 独立的交通盲盒测试流程：目的地随票一起抽取，确认后才进入 active 锁定期。
create table if not exists mystery_transport_trials (
  id                 text primary key,
  user_id            text not null references users(id) on delete cascade,
  origin_city        text not null,
  return_city        text not null,
  depart_date        text not null,
  return_date        text not null,
  budget_cents       integer not null check (budget_cents > 0),
  pool_json          text not null,
  current_draw_json  text not null,
  refreshes_used     integer not null default 0 check (refreshes_used between 0 and 3),
  confirmed_at       text,
  status             text not null check (status in ('draft','active','completed','abandoned')),
  created_at         text not null,
  updated_at         text not null
);
create index if not exists mystery_transport_trials_user_idx
  on mystery_transport_trials (user_id, created_at desc);
create unique index if not exists mystery_transport_trials_one_active
  on mystery_transport_trials (user_id) where status = 'active';

-- ★ primary_ref / fallback_ref 只是指向 trip_plan 里某一项的**指针**，
--   不复制内容 —— 复制就会和行程漂移，用户会看到两份不一致的事实。
create table if not exists mystery_boxes (
  id            text primary key,
  trip_id       text not null references mystery_trips(id) on delete cascade,
  seq           integer not null,
  day_index     integer not null,
  -- 时间门：早于此刻，服务端不返回任何内容（不是返回了让前端藏）
  unlock_at     text not null,
  primary_ref   text not null,
  -- ★ B 方案是行程**之外**的候选，没有指针可指，所以内联快照。
  --   这不违反上面「不复制内容」的原则 —— 那条针对的是行程内的项，
  --   复制会漂移；行程外的候选不存在漂移问题，而旅途中现查会在最糟的时候失败。
  fallback_json text,
  -- 开盒前唯一可见的东西，必须不泄底（Minimum Necessary Reveal）
  teaser        text not null,
  -- 排这个槽位时算出的 Personal Fit，用于「首盒最强」等断言
  fit_score     integer not null default 0,
  -- ★ 不是每个活动都该是盒子。main 一天 1–2 个，其余折叠成 side，
  --   否则 Reveal 会通胀成任务清单（11:00 开、12:30 开、14:00 又开……）
  tier          text not null default 'side' check (tier in ('main','side')),
  opened_at     text,
  chosen        text check (chosen in ('primary','fallback')),
  -- ★★ 结构化反馈，而不是一个枚举字符串。
  --   这里沉淀的是整个产品最宝贵的数据：
  --   **什么样的人，对什么样的 Experience，在付出什么代价时，会真正心动。**
  --   形如 {reaction, discoveryHit, wasKnownBefore, fallbackRequested, reason}
  reaction_json text,
  created_at    text not null
);
create index if not exists mystery_boxes_trip_idx on mystery_boxes (trip_id, seq);

-- ── 缓存（规格书 §11.2）────────────────────────────────────────────────────

create table if not exists place_cache (
  cache_key   text primary key,
  provider    text not null,
  kind        text not null,
  payload     text not null,
  fetched_at  text not null,
  expires_at  text not null
);

create table if not exists route_cache (
  cache_key   text primary key,
  provider    text not null,
  mode        text not null,
  payload     text not null,
  fetched_at  text not null,
  expires_at  text not null
);
`;
