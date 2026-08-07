import { all, get, nowIso, run } from "@/lib/db";
import { releaseCredits, settleCredits } from "@/lib/credits/ledger";

/**
 * 兜底扫描（规格书 §7.3）。
 *
 * 生成任务是进程内异步执行的：进程重启、热重载或未捕获异常都可能让任务
 * 永远停在 running。这些任务会一直占着 generation_jobs_one_active 唯一索引，
 * 用户再也发不出新任务，冻结的 Credits 也回不来。扫描是最后一道保障。
 */

const STUCK_RUNNING_MINUTES = 15;
const STUCK_QUEUED_MINUTES = 2;

export interface SweepResult {
  releasedRunning: number;
  releasedQueued: number;
  settledMissing: number;
}

function minutesAgo(n: number): string {
  return new Date(Date.now() - n * 60_000).toISOString();
}

export function sweepStuckJobs(): SweepResult {
  const result: SweepResult = { releasedRunning: 0, releasedQueued: 0, settledMissing: 0 };

  // 1) running 超时 —— 进程死掉或热重载导致的孤儿任务
  const stuckRunning = all<{ id: string; user_id: string; quoted_credits: number }>(
    `select id, user_id, quoted_credits from generation_jobs
      where status = 'running' and (started_at is null or started_at < ?)`,
    minutesAgo(STUCK_RUNNING_MINUTES),
  );
  for (const job of stuckRunning) {
    releaseCredits(job.user_id, job.id, job.quoted_credits);
    run(
      "update generation_jobs set status='failed', error_code='E-INTERNAL-001', finished_at=? where id=?",
      nowIso(), job.id,
    );
    result.releasedRunning++;
  }

  // 2) queued 迟迟未启动
  const stuckQueued = all<{ id: string; user_id: string; quoted_credits: number }>(
    `select id, user_id, quoted_credits from generation_jobs
      where status = 'queued' and created_at < ?`,
    minutesAgo(STUCK_QUEUED_MINUTES),
  );
  for (const job of stuckQueued) {
    releaseCredits(job.user_id, job.id, job.quoted_credits);
    run(
      "update generation_jobs set status='failed', error_code='E-INTERNAL-001', finished_at=? where id=?",
      nowIso(), job.id,
    );
    result.releasedQueued++;
  }

  // 3) 已成功但账本没有 settle —— 幂等补结算
  const missingSettle = all<{ id: string; user_id: string; quoted_credits: number }>(
    `select j.id, j.user_id, j.quoted_credits from generation_jobs j
      where j.status = 'succeeded'
        and not exists (
          select 1 from credit_ledger l
           where l.type = 'settle' and l.reference_type = 'generation' and l.reference_id = j.id
        )`,
  );
  for (const job of missingSettle) {
    settleCredits(job.user_id, job.id, job.quoted_credits);
    result.settledMissing++;
  }

  const total = result.releasedRunning + result.releasedQueued + result.settledMissing;
  if (total > 0) {
    console.log(`[m48] ${JSON.stringify({ event: "sweep.completed", ...result })}`);
  }
  return result;
}

/** 启动定时扫描。幂等：重复调用只会保留一个定时器。 */
const g = globalThis as unknown as { __m48sweeper?: NodeJS.Timeout };

export function startSweeper(intervalMs = 5 * 60_000) {
  if (g.__m48sweeper) return;
  g.__m48sweeper = setInterval(() => {
    try {
      sweepStuckJobs();
    } catch (err) {
      console.error("[m48] sweep failed:", err);
    }
  }, intervalMs);
  // 不因为这个定时器而阻止进程退出
  g.__m48sweeper.unref?.();
}

/** 是否存在真正在跑的任务（用于区分"卡住"与"正常运行"）。 */
export function hasActiveJob(userId: string): boolean {
  return Boolean(
    get<{ one: number }>(
      "select 1 as one from generation_jobs where user_id = ? and status in ('queued','running')",
      userId,
    ),
  );
}
