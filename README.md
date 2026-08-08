# M48 —— AI 旅行规划 MVP（本地版）

多城行程规划 + Credits 计费的本地可运行 MVP。实现依据是
`C:\Users\Kevin\Documents\Codex\2026-08-07\plan\outputs\AI旅行规划MVP-产品与技术实施方案-v2.md`
（下称「规格书」），代码里的 `§x.y` 注释都指向该文档对应章节。

**当前状态**：免登录访客 → 报价 → 冻结 → 生成 → 12306 实时车次 + VariFlight 实时航班
（按门到门时间自动选火车或飞机）→ 校验 → 结算 → 查看 → 免费切档 全链路跑通。
不含任何支付功能（按要求）。

---

## 快速开始

```bash
pnpm install
pnpm dev
```

打开 http://localhost:3000 即可使用。烟雾测试期间登录已关闭：**每位访客首次访问自动获得
一个独立的匿名账户**（额度、行程、账本互不相干，身份靠 session cookie 维系，
清 cookie 即为新访客），并赠送 600 Credits。恢复邮箱 OTP 登录时，把
`src/lib/auth/config.ts` 的 `AUTH_DISABLED` 改回 `false`。

免登录期间不会授予管理员权限；恢复登录后，`BOOTSTRAP_ADMIN_EMAIL` 指定的邮箱首次登录
即为管理员，可访问 `/admin` 发放 Credits、生成兑换码、查看任务与成本。

### 环境变量

仓库里**没有** `.env.local`（已 gitignore）。按 `.env.example` 复制一份并填入：

```bash
cp .env.example .env.local
```

| 变量 | 必填 | 说明 |
| --- | :---: | --- |
| `DEEPSEEK_API_KEY` | ✅ | 唯一的模型供应商 |
| `AMAP_WEB_SERVICE_KEY` | — | 不填则用内置离线 POI 数据集（见下） |
| `VARIFLIGHT_API_KEY` | — | 不填则只比较火车，不查航班。⚠️ 免费额度仅 100 次调用 |
| `SESSION_SECRET` | 登录恢复后 | 任意长随机串；免登录烟雾测试期间不读取 |
| `BOOTSTRAP_ADMIN_EMAIL` | — | 该邮箱首次登录自动成为管理员 |

⚠️ 高德的 Key 必须是 **Web 服务** 类型，不是 Web端(JS API) 类型，否则所有请求返回
`INVALID_USER_SCODE`。

### 常用命令

```bash
pnpm dev         # 开发服务器
pnpm test        # 90 个单元/集成测试
pnpm typecheck   # tsc --noEmit
pnpm build       # 生产构建
```

### 跨城交通：火车 + 飞机

每一段跨城交通都由服务端用实时数据决定，模型不参与选择、也不允许编造车次或航班号。

**火车** 按 [Joooook/12306-mcp](https://github.com/Joooook/12306-mcp) 的站点目录与
`leftTicket/query*` 契约查 12306，取可售直达车次的时刻、席别、余票与总价。

**飞机** 按官方 [@variflight-ai/variflight-mcp](https://www.npmjs.com/package/@variflight-ai/variflight-mcp)
的契约查 VariFlight（`POST /api/v1/mcp/data`，`getFlightPriceByCities`），
一次调用即拿到直飞航班的时刻、机场、舱位与实时售价。只取直飞——经停会让
「到站即可开始活动」的时间窗判断失真。

**怎么选**：按**门到门**时间比，不是纯乘坐时长。铁路两端进出站按 40 分钟计，
航空两端（到机场 + 值机安检 + 落地取行李进市区）按 180 分钟计。飞机更快但贵一倍以上
时，还要求它至少快 2 小时才值得。实测结果符合国内实际：

| 区间 | 火车 | 飞机 | 选择 |
| --- | --- | --- | --- |
| 上海→北京 | G4 乘坐 277 分 → 门到门 317 | 飞行 125 分 → 门到门 305 | **高铁**（几乎持平，站点在市中心） |
| 上海→广州 | G1305 乘坐 448 分 | FM9307 飞行 145 分 → 门到门 325 | **飞机**（快 2.7 小时） |
| 广州→成都 | G4538 乘坐 534 分（01:08 发车） | CZ3437 飞行 150 分 | **飞机**（快 4.1 小时） |

⚠️ **VariFlight 免费额度只有 100 次调用。** 所以：结果缓存一天；只查直线距离
≥ 800km 的段（更近的高铁门到门基本都赢，查了是浪费）；单次生成最多查 4 段。
不配 `VARIFLIGHT_API_KEY` 就只比较火车，功能正常降级。

两个数据源都查不到时，退化为明确标注的铁路估算，**不会**改荐汽车或巴士。
实时结果仅供规划，出票前仍需在 12306 / 航司渠道再次确认。

不经过 Web 层直接跑一次完整管线（排查问题时最有用）：

```bash
node --import ./tests/register.mjs scripts/run-pipeline.mjs quick
```

---

## 已实测的关键数据

2026-08-08 实测，上海出发、北京+天津 4 天 2 人行程：

**两档统一使用 `deepseek-v4-flash`**（2026-07-31 版），只靠思考模式区分。
`deepseek-v4-pro` 是 preview，benchmark 不及 flash，已不再使用。

| 档位 | 模型 | 思考 | 耗时 | tokens(in/out/reasoning) | 供应商成本 | 计价 |
| --- | --- | --- | ---: | --- | ---: | ---: |
| quick | `deepseek-v4-flash` | 关 | 11–14 s | 3.8k / 1.6k / 0 | $0.0010 | 100 Credits |
| premium | `deepseek-v4-flash` | 开 | 161 s | 4.1k / 18.3k / 16.3k | $0.0103 | 500 Credits |

**⚠️ 定价仍需复核。** 精品档供应商成本是快速档的 **10.4 倍**，只收 5 倍 Credits，
单位 Credit 成本高出 2.1 倍。（换 flash 前是 13 倍 / 2.7 倍，比例有改善但方向未变。）
规格书 §7.3 说过正式定价要按真实 token 复核——这就是那份真实数据。

**⚠️ premium 超时余量更紧张了。** 换成 flash + 思考后总耗时从 129 s 升到 **161 s**，
推理 token 从 5.9k 涨到 16.3k，单次分城调用最长已达 **115 s**（上限 180 s）。
再多一座城市就可能超时。上线前要么调高超时，要么对 premium 限制城市数。

---

## 踩过的坑（都已修复，避免重复踩）

### 1. DeepSeek 的 thinking 省略 ≠ 关闭

`deepseek-v4-flash` **默认开启推理**。省略 `thinking` 参数时仍产生 reasoning tokens；
长 prompt 下推理会吃光整个 `max_tokens`，返回 `finish_reason="length"` 且 `content` 为空。
第一次实测就是这样卡了 89 秒 × 3 次重试。

必须显式传 `thinking: { type: "disabled" }`。见 `src/lib/providers/model/deepseek.ts`。
修好之后单次调用从 89 s 降到 3.5 s。

### 2. 交通日不能从日期池里扣

规格书 §8.2 写的是 `remaining = totalDays - N - transitDays`。照做会导致分配出的日期
总数少于行程天数，而 §4.5 要求 `days[]` 覆盖每一天 —— 校验规则 V-COVER-01 直接判
「第 3 天缺失」让任务失败。

正确做法：所有日期都归属某座城市，`transitDays` 只用来**降低当天的活动容量**
（交通日少排 1–2 个活动），不减少日期数量。见 `src/lib/pipeline/day-allocation.ts`。

### 3. 账本必须先查幂等再改余额

`applyDelta` 是「先更新 `credit_accounts`，再插 `credit_ledger`」。最初的写法是等唯一
索引报错再吞掉异常返回 —— 但那时余额**已经改过了**，于是重复调用 `releaseCredits`
会凭空生成 Credits。单元测试 `释放幂等：重复释放不会凭空生成 Credits` 抓到了这个。

正确做法：在改动余额**之前**查 `credit_ledger` 是否已有该 `(type, refType, refId)`。
唯一索引只作为最后一道防线，触发时必须回滚而不是吞掉。见 `src/lib/credits/ledger.ts`。

### 4. 铁路兜底时长不能复用通用城际估算

12306 查不到可售车次时要退回估算。原先直接用
`estimateIntercityMinutes(pickIntercityMode(m), m)` —— 但那个函数超过 1200km 会
**判成飞机并按 600km/h 计算**，于是一段标着「高铁」的行程拿到了航班时长；
1200km 以内又按 200km/h 算，同样不准。实测偏差：

| 区间 | 修复前 | 真实高铁 | 修复后 |
| --- | ---: | ---: | ---: |
| 上海→北京 | 440 分 (+163) | 277 分 | 298 分 (+21) |
| 北京→广州 | 386 分 (−94，按航班算) | 480 分 | 513 分 (+33) |
| 北京→天津 | 81 分 (+48) | 33 分 | 49 分 (+16) |

改用 `estimateRailMinutes()`（230km/h 等效速度 + 20 分钟进出站，系数由真实车次标定）。
`pickRailMode()` 的高铁阈值也从 150km 降到 **50km** —— 国内短途城际基本都是高铁，
京津城际 111km 只要 33 分钟，按 150km 划线会把它误判成普速。见 `src/lib/geo.ts`。

### 5. 匿名模式：共享账户 + 无法充值 = 永久锁死

原先 `AUTH_DISABLED = true` 下**所有访客共用** `guest@m48.local` 一个账户——
共享钱包、共享行程列表，任何人都能看到别人的行程、花掉别人的额度。
而管理端要求 admin 角色（匿名拿不到），`/api/admin/grants`、
`/api/admin/redeem-codes` 全是 403，赠送额度用完后没有任何恢复途径。

两处都修了：

- **每位访客一个独立账户**。首次访问发一个 `guest-<随机>@m48.local` 账户并下发
  session cookie，额度/行程/账本完全隔离；仍然不需要登录，清 cookie 就是新访客。
- **额度见底自动补足**。`ensureAnonymousAllowance()` 补到
  `ANONYMOUS_CREDIT_FLOOR`（默认 600），每个冷却窗口最多一次——用
  `anon_topup:<用户id>:<时间桶>` 作 refId，靠 `grantCredits` 自身的幂等性生效。
  ★ refId 必须带用户 id：账本唯一索引是全局的，只用时间桶会让第二位访客
  命中第一位的 refId 而拿不到补额。

见 `src/lib/auth/config.ts` 与 `src/lib/auth/anonymous.ts`。

### 6. instrumentation.ts 会被编译到 edge runtime

用 Next 的 `instrumentation.ts` 拉起兜底扫描，它经 sweeper → db 依赖
`node:sqlite` / `node:fs`。该入口会**同时**编译到 edge runtime，webpack 报
`UnhandledSchemeError: Reading from "node:sqlite" is not handled by plugins`，
结果所有 API 路由 500。运行时的 `NEXT_RUNTIME` 判断挡不住打包期的静态分析。

改成在首次打开数据库时启动扫描（那一定在 Node runtime 里），并删掉
`instrumentation.ts`。同时把 `schema.sql` 内联成 `schema.ts` 字符串，
db 模块不再 import `node:fs` / `node:path`，与打包器彻底解耦。

### 7. 比交通方式必须比门到门，不能比乘坐时长

上海→北京：高铁乘坐 277 分钟，航班飞行 125 分钟——只看这两个数会得出
「飞机快一倍」。但加上两端耗时（铁路 40 分钟进出站、航空 180 分钟机场两端）
后是 317 vs 305，几乎持平，而高铁站在市中心、更少不确定性。
`chooseIntercity()` 因此按门到门比较，并在飞机贵一倍以上时要求它至少快 2 小时。

### 8. 班次要按时段挑，不能只挑最快

火车走了时段排序（去程偏好中午到达、返程偏好傍晚出发），航班却直接取最短的
——于是返程选中 06:05 起飞的航班，减去 180 分钟机场缓冲后要求当天活动
03:05 前结束，**整天被过滤成空白**。现在两者共用 `scheduleByTimeOfDay()`。

时段偏好是软约束：若某航线只有红眼班次，仍返回真实班次，
不能因为筛空而退化成估算。

### 9. 单城上限把日期吞掉了 —— 3 天以上的单城行程全部失败

§8.2 的「单城不超过总天数 60%」本意是防止某一城独占多城行程，
但上限写死成 `ceil(totalDays × 0.6)` 时**并不总是可满足的**：
单城 3 天行程 cap = 2，多出的那天被收走却无处可分（只有一座城），
分配结果只剩 2 天，接着 V-COVER-01 判「第 3 天缺失」，整次生成失败。
**3 天以上的单城行程 100% 失败**，而这恰恰是最常见的用法。

改成 `max(ceil(totalDays / n), ceil(totalDays × 0.6))`，保证上限至少等于平均值；
再加一道兜底：万一仍分不出去就退还给权重最高的城市。
日期总数必须恒等于 `totalDays`，少一天就是一次失败的生成。
回归测试覆盖了 1–5 城 × 多种天数的全组合。

顺带把 `zDraftDay.activities` 的 `.min(1)` 去掉，并在模型漏写某天时按城市补空日：
「当天在赶路、没有安排」是合理输出，但整天缺失不是——不该让它变成硬失败。

### 10. 陈旧的 .next 会让所有页面 500

删掉 `instrumentation.ts`、把 `schema.sql` 改名成 `schema.ts` 之后，
webpack 的 chunk id 变了，而 `.next/` 里还留着旧的服务端产物，
于是 `__webpack_modules__[moduleId] is not a function`，
`/trips`、`/account/credits` 全部 500 —— 前端只看到永远的「加载中…」。

改文件结构（增删模块、改名）后要清掉 `.next` 再构建。
另外前端现在统一走 `useJson()`：15 秒超时、把 HTML 错误页当服务端错误、
出错给「重试」按钮，不会再出现无声无息的无限加载。

---

## 与规格书的偏差

本地版为了「无云依赖、开箱即跑」做了以下替换。每一处都保持了接口形状，
将来平移回规格书的架构只需换实现。

| 规格书 | 本地版 | 说明 |
| --- | --- | --- |
| Supabase Postgres | **SQLite**（`node:sqlite`，Node 24 内置） | 零原生编译。DDL 见 `src/lib/db/schema.ts`，与 §5 的 Postgres 版一一对应 |
| RLS 行级权限 | **查询层归属校验** | 单进程服务端，每个读写都带 `user_id` 判断。RLS 语义写在注释里，迁移时可直接翻译 |
| `SELECT ... FOR UPDATE` | **`BEGIN IMMEDIATE` + 同步执行** | SQLite 串行化写入，同样保证「读余额→判断→写入」的临界区不可分割。`tx()` 可重入 |
| Supabase Auth 邮箱 OTP | **OTP 打印到终端** | 无需邮件服务。流程与线上一致，只换发送通道 |
| Cloudflare Workflows | **进程内异步 + stage 写库** | 步骤划分与 §7.1 完全一致，便于平移。配套兜底扫描见下 |
| 高德 POI | **内置离线数据集**（未配 Key 时） | 见下节 |
| Stripe / 支付 | **管理员发放 + 兑换码** | `PaymentProvider` 接口与 `purchases` 表已建好，入账统一走同一条路径 |

### 关于 POI 数据

没配 `AMAP_WEB_SERVICE_KEY` 时使用 `LocalSeedPlaceProvider`：内置 10 座城市
（北京/上海/天津/杭州/南京/济南/苏州/成都/西安/广州）约 100 个景点。

**坐标是近似值，票价是估算，都不是实时数据。** 所以这些条目一律标
`sourceType: "seed"`，并在行程里附 `W-POI-SEED` 警告 —— 不把离线数据伪装成实时数据
是规格书 §17 决策 14 的硬要求。

填入 `AMAP_WEB_SERVICE_KEY` 即自动切换到 `AmapPlaceProvider`（真实 POI + 真实路线
+ 缓存 + 并发限流），管线代码完全不用改。**已用真实 Key 实测通过**：城市解析、POI
检索、市内路线、缓存命中、完整生成链路。

#### 高德检索的两个坑（已修）

**只给 `keywords` 会混进景区内部子点。** 搜「历史古迹」返回的是
颐和园 / 颐和园-佛香阁 / 十七孔桥 / 乐寿堂 / 德和园 —— 后四个都在颐和园里面，
排进行程就成了「逛完颐和园步行 1 分钟到佛香阁」。`isSubPoi()` 用三条独立信号剔除：
高德自己的 `parent` 字段、名称前缀已被收录、地址里出现已收录 POI 的名字。

**只给 `types` 则完全没有相关性排序。** 实测返回的是「于家务村清真寺」
「顺义某烧烤店」这类全市范围内的任意 POI。

结论是两个都要给：`keywords` 负责相关性，`types` 负责类目约束。
另外各兴趣类目**轮流取**，否则第一个类目会占满全部 12 个名额。

---

## 结构

```
src/
  lib/
    db/            SQLite 连接、可重入事务、schema.ts（内联 DDL）、目录数据 seed
    credits/       账本：发放/兑换/冻结/结算/释放/退款，全部幂等
    auth/          临时免登录开关 + 邮箱 OTP / 会话（保留待恢复）
    types/trip.ts  ★ TripPlan 完整 Zod schema（规格书 §4，全系统的中心契约）
    providers/
      model/       DeepSeekProvider（含 thinking 开关、空响应重试、截断检测）
      place/       PlaceProvider 抽象 + 高德实现 + 离线种子实现
      pricing/     EstimatePricingProvider（只出区间与深链，不编造班次）
      train/       12306 实时直达车次查询与票价/余票归一化
      flight/      VariFlight 实时直飞航班、舱位价格与城市 IATA 码
    pipeline/
      city-order.ts     §8.1 固定起终点的开放路径 + 最近邻 + 2-opt
      day-allocation.ts §8.2 城市天数分配
      rebudget.ts       §8.3 确定性预算重算（免费切档的实现）
      prompts.ts        §9  两阶段 prompt + nonce 注入隔离
      validate.ts       §10 校验规则表
      intercity.ts      火车 vs 飞机的门到门比较 + 班次时段筛选
      run.ts            §7  生成管线编排
      sweeper.ts        §7.3 兜底扫描
    errors.ts      §12 错误码表（25 个错误码 + 8 个警告码）
    quote.ts       报价、requestHash
  app/             页面与 API 路由
  components/      InfoHint（字段说明气泡）、CityCombobox（可搜索城市）、
                   AsyncState（统一的加载/出错/空状态）
tests/             77 个测试（含账本并发与幂等、算法用例、12306/VariFlight 契约、
                   门到门选择、铁路兜底、匿名补额）
```

### 兜底扫描

生成任务是进程内异步执行的，进程重启或热重载会留下永远停在 `running` 的孤儿任务，
它们占着 `generation_jobs_one_active` 唯一索引，用户再也发不出新任务、冻结的 Credits
也回不来。`src/lib/pipeline/sweeper.ts` 每 5 分钟扫一次（启动时也扫一次）：

- `running` 超过 15 分钟 → 释放 Credits + 标记失败
- `queued` 超过 2 分钟 → 同上
- 已成功但账本缺 `settle` → 幂等补结算

管理员也可以 `POST /api/admin/sweep` 手动触发。

---

## 测试覆盖

90 个测试，`pnpm test` 全绿。重点在最容易出错也最要命的地方：

- **账本**（14 个）：并发双花、结算/释放/发放/退款各自的幂等、账本 UPDATE/DELETE
  被触发器拒绝、兑换码只能用一次、流水快照与余额始终一致
- **三个算法**：都用规格书里的手算用例做断言 —— 天数分配（日期必须完整覆盖）、
  预算重算（均衡档合计 386640 分）、城市排序（端点固定、幂等、不劣于用户输入）
- **兜底扫描**（5 个）：卡住的任务被回收、正在跑的不被误伤、补结算幂等
- **12306**（3 个）：城市/车站编码解析、实时票价与余票归一化、查询请求契约
- **航班与选型**（17 个）：VariFlight 响应解析、经停剔除、按档选舱、
  ★门到门比较（不能比乘坐时长）、★返程不选让当天变空白的早班次
- **铁路兜底**（5 个）：与真实车次的偏差上限、长距离不得退化成航班时长、短途按高铁算
- **匿名补额**（6 个）：额度耗尽后能恢复、冷却窗口内不重复补、普通账户不受影响
- **同行人与预算**（11 个）：独自必须 1 人 / 情侣必须 2 人、细分人数之和须等于总数、
  亲子必须有儿童、预算 -1 表示未设定、城市中文/拼音/缩写搜索

---

## 还没做的

- **限流**：规格书 §14.3 要求的 IP/用户限流没做。本地单用户场景下不影响，
  但这是公开部署前的必做项
- **模型修复回路**：规格书 §10 的 `model_repair` 目前用确定性裁剪代替
  （削减超长日的最后一个活动），不回灌模型 —— 避免重复付费。POI 不合法仍是硬失败
- **premium 超时余量不足**：161 s，单次分城调用峰值 115 s / 上限 180 s，长行程会超时
- 酒店仍是估算区间 + 跳转深链，没有实时价格源（火车与飞机已接实时数据）
- **VariFlight 免费额度 100 次**，用完后航班查询会失败并降级为纯火车比较
