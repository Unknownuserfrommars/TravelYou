import Link from "next/link";
import { HeroVisual } from "@/components/HeroVisual";

/**
 * 落地页。信息架构固定六屏，顺序不可换：
 *   1 首屏 → 2 Experience ≠ POI → 3 我们怎么工作 → 4 两种模式 → 5 为什么值得信任 → 6 CTA
 *
 * ★ 刻意**不**做成「功能大全」。每一屏只讲一个判断句；
 *   「路线顺 / 门到门比较 / 代价透明」这些能力全部降级进第五屏，
 *   它们是可信推荐的支撑，不是卖点。
 */

/** 认知教育的核心：左边是别人给的东西，右边是我们找的东西。 */
const POI_ITEMS = ["一个景点", "一家餐厅", "一个车站", "一个市场", "一个展馆"];
const EXPERIENCE_ITEMS = [
  "只有清晨才成立的一次早餐体验",
  "一趟即将退出运营的特殊列车",
  "某季节某时间才成立的一次摄影机会",
  "一组真正进入某部作品氛围的城市空间",
  "一场只在这个周末发生的活动",
];

const STEPS = [
  { n: "01", title: "聊天了解你", text: "兴趣、偏好、能忍到什么程度，还有你自己都没说出口的那些隐性规则。" },
  { n: "02", title: "生成 Traveler DNA", text: "不是一排兴趣标签，是你的旅行规则画像——每一条都能翻回你说过的原话。" },
  { n: "03", title: "发现 Experience", text: "从真实世界里找那些可能真正让你心动的体验，而不是评分最高的地点。" },
  { n: "04", title: "重要岔路再问你一次", text: "大多数决定它自己做完，只在真正的取舍点上把选择权交回给你。" },
  { n: "05", title: "串成走得通的旅行", text: "最后才把值得的 Experience 组织成一份能照着走的完整行程。" },
];

/**
 * ★ 这四条都必须是产品真有的东西，不能是愿望：
 *   WHY YOU 来自 fit.ts 的结构化归因，SOURCE / CONFIDENCE 是 Experience schema 里的字段
 *   （见 lib/experience/types.ts）。商业关系我们一条都没有，所以那栏永远是「无」——
 *   这是实话，也比「我们会如实标注」更有力。
 */
const TRUST = [
  { tag: "WHY YOU", title: "为什么推荐给你", text: "不是「这里很棒」，是它对上了你 Traveler DNA 里的哪一条，以及那条是你哪句话推出来的。" },
  { tag: "SOURCE", title: "依据从哪里来", text: "车次来自 12306 公开数据，营业时段来自地图服务商。哪条是查到的、哪条是推断的，分得清。" },
  { tag: "CONFIDENCE", title: "我们有多确定", text: "高把握和低把握的推荐会被区别对待，而不是一律用同样笃定的语气讲给你听。" },
  { tag: "COMMERCIAL RELATION", title: "有没有商业关系", text: "目前一条都没有，所以这一栏永远是「无」。哪天真有了，它会出现在这里。" },
];

export default function LandingPage() {
  return (
    <div className="landing-page">
      <header className="landing-nav">
        <Link href="/" className="landing-brand" aria-label="路由你首页">
          <span className="landing-brand-mark">路</span>
          <span>路由你</span>
          <span className="landing-brand-tag">Experience ≠ POI</span>
        </Link>
        <nav className="landing-nav-links" aria-label="首页导航">
          <a href="#modes">定制模式</a>
          <a href="#modes">惊喜模式</a>
          <Link href="/dashboard/trips">我的行程</Link>
        </nav>
        <Link href="/signin" className="landing-signin">登录 <span aria-hidden="true">↗</span></Link>
      </header>

      <main>
        {/* ── 1 首屏 ───────────────────────────────────────── */}
        <section className="landing-hero">
          <div className="landing-hero-copy">
            <p className="landing-kicker"><span /> Experience ≠ POI</p>
            <h1>不是规划路线，<br /><em>而是发现什么值得你去</em></h1>
            {/* ★ 中文不能靠 JSX 换行断句：源码里的换行会变成一个空格，
                「不知道、 但一看到」中间就多出一个空格。整句写成字符串表达式。 */}
            <p className="landing-lede">
              {"路由你先理解你的旅行规则，再从世界里找到那些你原本不知道、但一看到就会心动的 Experience。"}
            </p>
            <div className="landing-actions">
              <Link href="/signin?next=/dashboard" className="landing-try">
                <span>开始定制</span><span className="landing-try-arrow" aria-hidden="true">↗</span>
              </Link>
              <Link href="/signin?next=/dashboard/mystery" className="landing-try landing-try-violet">
                <span>开启惊喜模式</span><span className="landing-try-arrow" aria-hidden="true">↗</span>
              </Link>
            </div>
            <p className="landing-hero-foot">看起来像随机，背后一点都不随机</p>
          </div>

          <figure className="landing-visual">
            <HeroVisual />
          </figure>
        </section>

        {/* ── 2 核心认知 ───────────────────────────────────── */}
        <section id="experience" className="landing-section landing-versus">
          <div className="landing-section-heading">
            <p>核心认知</p>
            <h2>Experience <span className="landing-neq">≠</span> POI</h2>
            <p className="landing-section-lede">
              {"POI 告诉你「那里有什么」；Experience 回答「什么时候、以什么方式、为什么值得你去」。"}
            </p>
          </div>

          <div className="landing-versus-grid">
            <article className="landing-versus-col">
              <h3>普通平台看到的是 POI</h3>
              <ul>{POI_ITEMS.map((t) => <li key={t}>{t}</li>)}</ul>
            </article>
            <article className="landing-versus-col landing-versus-col-gold">
              <h3>路由你寻找的是 Experience</h3>
              <ul>{EXPERIENCE_ITEMS.map((t) => <li key={t}>{t}</li>)}</ul>
            </article>
          </div>

          <p className="landing-versus-punch">
            真正让人改变旅行路线的，往往不是一个地点，<br />
            而是一个<em>值得专门走这一趟</em>的 Experience。
          </p>
        </section>

        {/* ── 3 我们怎么工作 ───────────────────────────────── */}
        <section id="how-it-works" className="landing-section landing-how">
          <div className="landing-section-heading">
            <p>我们怎么工作</p>
            <h2>先懂你，<br />再发现世界里真正适合你的东西</h2>
          </div>

          <ol className="landing-steps">
            {STEPS.map((s) => (
              <li key={s.n}>
                <span className="landing-step-n">{s.n}</span>
                <h3>{s.title}</h3>
                <p>{s.text}</p>
              </li>
            ))}
          </ol>

          <p className="landing-how-punch">
            路由你不是先排路线，再塞景点。<br />
            而是先找到<em>值得你</em>的 Experience，再把它们串成路线。
          </p>

          {/* 岔路示例：说明「只在关键处问」到底长什么样 */}
          <div className="landing-checkpoint">
            <p className="landing-checkpoint-title">AI 只在真正重要的时候问你</p>
            <div className="landing-checkpoint-options">
              <div>
                <span>A</span>
                <strong>多绕 90 分钟</strong>
                <p>换一个稀有体验</p>
              </div>
              <div>
                <span>B</span>
                <strong>少换两次车</strong>
                <p>多 3 小时自由时间</p>
              </div>
            </div>
            <p className="landing-checkpoint-note">你的每一次选择，都会让路由你更懂你一点。</p>
          </div>
        </section>

        {/* ── 4 两种模式 ───────────────────────────────────── */}
        <section id="modes" className="landing-section landing-modes">
          <div className="landing-section-heading">
            <p>两种模式</p>
            <h2>同一个大脑，<br />两种旅行方式</h2>
            <p className="landing-section-lede">
              {"同一份 Traveler DNA，同一个 Experience Engine。你可以选择「参与决定」，也可以选择「把惊喜交给它」。"}
            </p>
          </div>

          <div className="landing-mode-grid">
            <article className="landing-mode landing-mode-gold">
              <div className="landing-mode-icon" aria-hidden="true">
                <svg viewBox="0 0 48 48"><path d="M8 40c10-2 6-12 14-14s6-10 18-14" /><circle cx="8" cy="40" r="3.2" /><circle cx="22" cy="26" r="3.2" /><circle cx="40" cy="12" r="4" /></svg>
              </div>
              <h3>定制模式</h3>
              <p className="landing-mode-sub">AI 找可能性，你做重要选择</p>
              <ul>
                <li>适合第一次使用</li>
                <li>适合复杂约束</li>
                <li>适合家庭 / 多人旅行</li>
                <li>完整行程提前可见</li>
                <li>关键岔路由你决定</li>
              </ul>
              <Link href="/signin?next=/dashboard" className="landing-mode-cta">开始定制 <span aria-hidden="true">→</span></Link>
            </article>

            <article className="landing-mode landing-mode-violet">
              <div className="landing-mode-icon" aria-hidden="true">
                <svg viewBox="0 0 48 48"><rect x="10" y="20" width="28" height="20" rx="3.5" /><path d="M7 14h34v7H7z" /><path d="M24 20v20" /><path d="M24 8v4M17 9l2 3M31 9l-2 3" /></svg>
              </div>
              <h3>惊喜模式</h3>
              <p className="landing-mode-sub">知道去哪，不知道会遇见什么</p>
              <ul>
                <li>目的地与跨城交通可见</li>
                <li>安全 / 预算 / 体力边界提前确认</li>
                <li>城市内 Experience 按时间逐个揭晓</li>
                <li>不喜欢可切换 B 方案</li>
                <li>开盒就是对算法的考试</li>
              </ul>
              <Link href="/signin?next=/dashboard/mystery" className="landing-mode-cta">开启惊喜模式 <span aria-hidden="true">→</span></Link>
            </article>
          </div>
        </section>

        {/* ── 5 为什么值得信任 ─────────────────────────────── */}
        <section id="why-trust" className="landing-section landing-trust">
          <div className="landing-section-heading">
            <p>为什么值得信任</p>
            <h2>不是更会说，<br />而是更敢把推荐理由讲清楚</h2>
          </div>

          <div className="landing-trust-grid">
            {TRUST.map((t) => (
              <article key={t.tag} className="landing-trust-card">
                <span className="landing-trust-tag">{t.tag}</span>
                <h3>{t.title}</h3>
                <p>{t.text}</p>
              </article>
            ))}
          </div>

          <p className="landing-trust-punch">我们的客户是旅行者，不是推荐位的购买者。</p>

          {/* 示例卡：一条推荐真正会附带的信息 */}
          <figure className="landing-sample">
            <figcaption>一条推荐长什么样</figcaption>
            <dl>
              <div><dt>为什么是你</dt><dd>你说过「想坐一次那种慢慢晃的绿皮车」</dd></div>
              <div><dt>时间成本</dt><dd>比高铁多 4 小时 12 分</dd></div>
              <div><dt>金钱成本</dt><dd>¥58（比高铁省 ¥263）</dd></div>
              <div><dt>数据来源</dt><dd>12306 公开车次数据</dd></div>
              <div><dt>商业关系</dt><dd className="landing-sample-none">无</dd></div>
            </dl>
          </figure>
        </section>

        {/* ── 6 CTA ────────────────────────────────────────── */}
        <section className="landing-final-cta">
          <p>准备好了就出发</p>
          <h2>每个人，<br />都该有自己的走法。</h2>
          <p className="landing-final-lede">
            不要再问「大家都去哪」。<br />让路由你帮你找到「什么值得你去」。
          </p>
          <div className="landing-actions landing-actions-center">
            <Link href="/signin?next=/dashboard" className="landing-try">
              <span>开始定制</span><span className="landing-try-arrow" aria-hidden="true">→</span>
            </Link>
            <Link href="/signin?next=/dashboard/mystery" className="landing-try landing-try-violet">
              <span>试试惊喜模式</span><span className="landing-try-arrow" aria-hidden="true">→</span>
            </Link>
          </div>
          <p className="landing-final-foot">知道去哪，不知道会遇见什么。</p>
        </section>
      </main>

      <footer className="landing-footer">
        <span>© 2026 路由你</span>
        <span>看起来像随机，背后一点都不随机</span>
        <Link href="/signin">进入产品</Link>
      </footer>
    </div>
  );
}
