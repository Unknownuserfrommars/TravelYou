import Image from "next/image";
import Link from "next/link";

/**
 * ★ 这三条对应产品真正的三层，不是三个功能点：
 *     Traveler DNA → Experience 发现 → 盲盒揭晓
 *
 *   改之前写的是「先聊，再出发 / 路线真的顺 / 每笔代价都看得见」——
 *   中间那条正是评审批评的「路径规划只占很小一部分」。
 *   路线现在是**结果**，不是卖点，所以它退到第三条的半句里。
 */
const FEATURES = [
  {
    index: "01",
    title: "先弄清你的执念",
    text: "不是让你勾兴趣标签。聊几句，找出你愿意为它专门绕路的那种东西——"
      + "而且每一条都能翻回你自己说过的原话。",
  },
  {
    index: "02",
    title: "再找你没想到的",
    text: "我们找的不是「哪里好玩」，是「什么时候、以什么方式、为什么值得你去」。"
      + "一趟没坐过的绿皮车、10 点就散的早市——地点清单里没有这些。",
  },
  {
    index: "03",
    title: "最后才排成路线",
    text: "到了正确的时间，惊喜才一个一个出现。跨城交通你自己订所以看得见，"
      + "落地之后的一切按时揭晓。",
  },
] as const;

export default function LandingPage() {
  return (
    <div className="landing-page">
      <header className="landing-nav">
        <Link href="/" className="landing-brand" aria-label="路由你首页">
          <span className="landing-brand-mark">路</span>
          <span>路由你</span>
        </Link>
        <nav className="landing-nav-links" aria-label="首页导航">
          <a href="#how-it-works">它怎么工作</a>
          <a href="#why-us">为什么是它</a>
        </nav>
        <Link href="/signin" className="landing-signin">登录 <span aria-hidden="true">↗</span></Link>
      </header>

      <main>
        <section className="landing-hero">
          <div className="landing-hero-copy">
            <p className="landing-kicker"><span /> 看起来像盲盒，背后一点都不随机</p>
            {/* ★ 两行都必须整行不折 —— 断在「遇/见」中间会把一个词劈开，
                比字号小难看得多。8 个字是 620px 文案列在这个字号下的上限。 */}
            <h1>知道去哪，<br /><em>不知道遇见什么。</em></h1>
            <p className="landing-lede">
              先聊出你的旅行执念，再从真实可核验的数据里，
              找出你原本不知道、但真的会心动的体验——
              到了正确的时间，它们才一个一个出现。
            </p>
            <div className="landing-actions">
              <Link href="/signin?next=/dashboard" className="landing-try">
                <span>开一次盲盒</span><span className="landing-try-arrow" aria-hidden="true">↗</span>
              </Link>
              <p>不用先填表<br />也不用先想好去哪</p>
            </div>

            {/* 三个数据跟着文案走，不再浮在右侧窄列里 */}
            <div className="landing-proof" aria-label="产品亮点">
              <div><strong>执念</strong><span>每条偏好都能翻回你的原话</span></div>
              <div><strong>体验</strong><span>不是地点，是何时以何种方式</span></div>
              <div><strong>揭晓</strong><span>到点才开，代价提前讲清</span></div>
            </div>
          </div>

          <figure className="landing-visual">
            <Image
              src="/hero.png"
              alt="列车从海滨城市穿越群山，沿着路线驶向日出"
              fill
              priority
              sizes="(max-width: 900px) 100vw, 94vw"
            />
          </figure>
        </section>

        <section id="how-it-works" className="landing-section landing-how">
          <div className="landing-section-heading">
            <p>HOW IT WORKS</p>
            <h2>不是替你规划路线，<br />是替你发现值得去的。</h2>
          </div>
          <div className="landing-feature-grid">
            {FEATURES.map((feature) => (
              <article key={feature.index} className="landing-feature-card">
                <span>{feature.index}</span>
                <h3>{feature.title}</h3>
                <p>{feature.text}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="why-us" className="landing-manifesto">
          <p className="landing-kicker"><span /> POI 是「有什么地方」，我们做的是「为什么值得你去」</p>
          <blockquote>
            “确定性负责安全，<br />
            不确定性负责惊喜。”
          </blockquote>
          <div className="landing-route-line" aria-hidden="true">
            <i /><i /><i /><i />
          </div>
        </section>

        <section className="landing-final-cta">
          <div>
            <p>READY WHEN YOU ARE</p>
            <h2>下一个盒子，<br />等你来开。</h2>
          </div>
          <Link href="/signin?next=/dashboard" className="landing-try landing-try-light">
            <span>开一次盲盒</span><span className="landing-try-arrow" aria-hidden="true">→</span>
          </Link>
        </section>
      </main>

      <footer className="landing-footer">
        <span>© 2026 路由你</span>
        <span>ROUTE YOUR WAY</span>
        <Link href="/signin">进入产品</Link>
      </footer>
    </div>
  );
}
