/** Next.js 启动钩子：拉起兜底扫描（规格书 §7.3）。 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startSweeper, sweepStuckJobs } = await import("@/lib/pipeline/sweeper");
  // 启动时先扫一次，清掉上次进程遗留的孤儿任务
  sweepStuckJobs();
  startSweeper();
}
