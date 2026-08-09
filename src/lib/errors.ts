/** 规格书 §12 错误码表。code 是稳定标识，message 是面向用户的中文。 */

export type ErrorCode = keyof typeof ERRORS;

export const ERRORS = {
  "E-AUTH-001": { status: 401, message: "请先登录", refund: false },
  "E-AUTH-002": { status: 401, message: "登录已过期，请重新登录", refund: false },
  "E-AUTH-003": { status: 403, message: "没有权限执行此操作", refund: false },
  "E-AUTH-004": { status: 400, message: "验证码不正确或已过期", refund: false },

  "E-INPUT-001": { status: 400, message: "日期格式不正确或结束日期早于开始日期", refund: false },
  "E-INPUT-002": { status: 400, message: "行程天数需在 1–30 天之间", refund: false },
  "E-INPUT-003": { status: 400, message: "城市数量不能超过行程天数，请删减城市或增加天数", refund: false },
  "E-INPUT-004": { status: 400, message: "预算和出行人数需为正数", refund: false },
  "E-INPUT-005": { status: 400, message: "特殊要求超过 200 字，请精简", refund: false },
  "E-INPUT-006": { status: 400, message: "请求参数不合法", refund: false },

  "E-QUOTE-001": { status: 409, message: "报价已过期，请重新确认价格", refund: false },
  "E-QUOTE-002": { status: 409, message: "表单已修改，请重新获取报价", refund: false },
  "E-QUOTE-003": { status: 409, message: "该规划档位暂不可用", refund: false },

  "E-CREDIT-001": { status: 402, message: "Credits 余额不足", refund: false },
  "E-CREDIT-002": { status: 402, message: "账户余额为负，暂时无法发起新的生成", refund: false },
  "E-CREDIT-003": { status: 400, message: "兑换码无效、已被使用或已过期", refund: false },

  "E-JOB-001": { status: 409, message: "你有一个生成任务正在进行，请等待完成", refund: false },
  "E-JOB-002": { status: 409, message: "重复提交，请勿重复点击", refund: false },
  "E-JOB-404": { status: 404, message: "任务不存在", refund: false },

  "E-MYSTERY-001": { status: 409, message: "你已有一趟未结束的盲盒行程，请先完成当前行程", refund: false },
  "E-MYSTERY-002": { status: 409, message: "交通方案已经确认，不能再刷新或更换", refund: false },
  "E-MYSTERY-003": { status: 409, message: "3 次刷新机会已经用完", refund: false },
  "E-MYSTERY-004": { status: 409, message: "请先确认交通方案，再开启行程盲盒", refund: false },
  "E-MYSTERY-005": { status: 409, message: "暂时没有其它符合行程时间的可用班次", refund: false },

  "E-PLACE-001": { status: 422, message: "无法识别该城市，请检查后重试", refund: false },
  "E-PLACE-002": { status: 422, message: "该城市可用景点不足，请更换城市或调整兴趣", refund: true },
  "E-PLACE-003": { status: 422, message: "城市之间无法规划合理路线，请调整城市组合", refund: true },

  "E-MODEL-001": { status: 504, message: "生成超时，Credits 已退回，请稍后重试", refund: true },
  "E-MODEL-002": { status: 502, message: "模型返回为空，Credits 已退回", refund: true },
  "E-MODEL-003": { status: 502, message: "生成结果格式异常，Credits 已退回", refund: true },

  "E-VALIDATE-001": { status: 502, message: "方案未通过质量校验，Credits 已退回", refund: true },
  "E-PROVIDER-001": { status: 503, message: "地图或数据服务暂时不可用，请稍后重试", refund: true },
  /*
   * ★ 和 001 分开，因为「请稍后重试」对这一类是**假话** ——
   *   服务端少了 API Key 这种问题，用户重试一百次也不会好，
   *   只会让他浪费时间、并以为是自己网络的问题。
   *   能自愈的才配说「稍后重试」。
   */
  "E-PROVIDER-002": { status: 503, message: "服务端外部服务未配置完成，重试无法解决；Credits 已退回，请联系管理员", refund: true },
  "E-RATE-001": { status: 429, message: "操作过于频繁，请稍后再试", refund: false },
  "E-NOTFOUND": { status: 404, message: "内容不存在", refund: false },
  "E-INTERNAL-001": { status: 500, message: "系统异常，如已扣费将自动退回", refund: true },
} as const;

export class AppError extends Error {
  // 显式字段声明，不用 TS 参数属性——Node 的类型剥离模式不支持后者，
  // 会让这些模块无法被 node --test 直接加载。
  readonly code: ErrorCode;
  readonly detail?: string;

  constructor(code: ErrorCode, detail?: string) {
    super(`${code}${detail ? `: ${detail}` : ""}`);
    this.name = "AppError";
    this.code = code;
    this.detail = detail;
  }
  get status() {
    return ERRORS[this.code].status;
  }
  get userMessage() {
    return ERRORS[this.code].message;
  }
}

/**
 * 把要落库/落日志的错误细节里的密钥抹掉。
 *
 * ★★ 高德把 key 放在 **query string** 里（amapGet 里 `url.searchParams.set("key", key)`），
 *   所以任何带 URL 的报错都可能把 key 一起写进数据库。落库这件事本身
 *   就是在给密钥开一条新的泄漏通道，必须在入口处堵死。
 *
 * ★ 不用「长度 ≥24 的串就当密钥」这种启发式 —— 那会把
 *   CUQPS_HAS_EXCEEDED_THE_LIMIT（28 字符）这类最关键的诊断信息一起抹掉，
 *   留下一行 `amap: ***`，等于没记。改成拿**真实的环境变量值**去比对：
 *   精确、不误伤，而且抹不掉的东西本来就不是密钥。
 */
const SECRET_ENV_NAMES = [
  "DEEPSEEK_API_KEY", "AMAP_WEB_SERVICE_KEY", "VARIFLIGHT_API_KEY", "SESSION_SECRET",
] as const;

export function redactDetail(raw: string | undefined | null, maxLength = 200): string | null {
  if (!raw) return null;
  let out = raw.replace(/([?&](?:key|api_?key|token|sig|secret)=)[^&\s]+/gi, "$1***");
  for (const name of SECRET_ENV_NAMES) {
    const value = process.env[name]?.trim();
    if (value && value.length >= 8) out = out.split(value).join(`«${name}»`);
  }
  return out.slice(0, maxLength);
}

export function isRefundable(code: string): boolean {
  return code in ERRORS && ERRORS[code as ErrorCode].refund;
}

/** 统一 JSON 错误响应。不泄露供应商原始错误、Prompt、密钥或堆栈（规格书 §12.2）。 */
export function errorResponse(err: unknown): Response {
  if (err instanceof AppError) {
    return Response.json(
      { error: { code: err.code, message: err.userMessage } },
      { status: err.status },
    );
  }
  console.error("[m48] unhandled error:", err);
  return Response.json(
    { error: { code: "E-INTERNAL-001", message: ERRORS["E-INTERNAL-001"].message } },
    { status: 500 },
  );
}

/** TripPlan.warnings 使用的警告码（规格书 §12.2）。 */
export const WARNINGS = {
  "W-BUDGET-OVER": "预计花费超出预算",
  "W-RAIL-ESTIMATE": "铁路票价为估算区间，请前往 12306 复核",
  "W-HOTEL-ESTIMATE": "住宿为区域估算价，未接入实时报价",
  "W-FLIGHT-ESTIMATE": "机票为估算区间，实际价格以购票平台为准",
  "W-ROUTE-ESTIMATED": "部分路线时长为估算值",
  "W-ROUTE-INFEASIBLE": "城市间交通时间过长，建议删减城市或增加天数",
  "W-PACE-HEAVY": "当日安排较满，带老人或儿童出行建议精简",
  "W-POI-SEED": "景点来自内置离线数据集，非高德实时数据",
  // ★ 确定性负责安全：收得太晚会赶不上末班车。
  //   盲盒里用户不知道下一项是什么，没法自己核，这条更要命。
  "W-LASTBUS": "当天结束时间接近或晚于末班车",
  "W-QUALITY": "质量评审提出的改进建议（仅供参考，不影响行程有效性）",
  // ★ 用户说了「不坐飞机」，我们就真的不排飞机——排不出来也如实说，
  //   而不是悄悄用回被排除的方式。宁可少给方案也不违背明确要求。
  "W-CONSTRAINT-UNMET": "按你的硬性要求，这段交通没有可用方案，已改用估算",
} as const;
