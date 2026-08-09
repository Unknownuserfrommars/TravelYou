import { requireAdmin } from "@/lib/auth/session";
import { errorResponse } from "@/lib/errors";

/**
 * 外部依赖配置自检。
 *
 * ★ 为什么要有这个：线上报「地图或数据服务暂时不可用」时，
 *   最常见的原因是**部署机器上根本没有这些环境变量** ——
 *   .env.local 是 gitignore 的，git pull 部署不会带过去。
 *   而这个事实原来只能靠 SSH 看 stdout 才知道。
 *
 * ★★ 只返回**布尔值和长度**，永远不返回值本身，也不做实网调用。
 *   一个「帮你排查配置」的接口如果顺手把 Key 回显出来，
 *   它本身就成了最好用的窃取入口。管理员鉴权也不改变这一点。
 */
const CHECKS = [
  { name: "DEEPSEEK_API_KEY", required: true, note: "缺失会让所有生成直接失败（无降级）" },
  { name: "AMAP_WEB_SERVICE_KEY", required: false, note: "缺失时静默降级为离线种子景点数据" },
  { name: "VARIFLIGHT_API_KEY", required: false, note: "缺失时航班改为估算区间" },
  { name: "SESSION_SECRET", required: true, note: "缺失会导致登录态不可用" },
] as const;

export async function GET() {
  try {
    await requireAdmin();
    const providers = CHECKS.map(({ name, required, note }) => {
      const value = process.env[name]?.trim() ?? "";
      return { name, required, note, configured: value.length > 0, length: value.length };
    });
    return Response.json({
      providers,
      // 必需项缺任何一个，生成就一定失败 —— 这一行是给人看的结论
      healthy: providers.every((p) => !p.required || p.configured),
      baseUrl: process.env.DEEPSEEK_BASE_URL ?? "(默认 https://api.deepseek.com)",
      nodeEnv: process.env.NODE_ENV ?? null,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
