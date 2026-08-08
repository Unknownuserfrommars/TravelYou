import Image from "next/image";
import Link from "next/link";

const FEATURES = [
  {
    index: "01",
    title: "先聊，再出发",
    text: "不用从一张空白表格开始。说出想去哪里、和谁出发、在意什么，路由你会把对话变成行程参数。",
  },
  {
    index: "02",
    title: "路线真的顺",
    text: "跨城交通按门到门时间比较，城市顺序、到达时段和每天强度一起算，不只是在地图上连几条线。",
  },
  {
    index: "03",
    title: "每笔代价都看得见",
    text: "绕路多久、预算花在哪、哪些价格是实时、哪些是估算，都在决定前讲清楚。",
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
        <Link href="/signin" className="landing-signin">Sign in <span aria-hidden="true">↗</span></Link>
      </header>

      <main>
        <section className="landing-hero">
          <div className="landing-hero-copy">
            <p className="landing-kicker"><span /> AI TRAVEL, BUILT AROUND YOU</p>
            <h1>少做攻略，<br /><em>多去抵达。</em></h1>
            <p className="landing-lede">
              从一句“我想出去走走”，到一条能真正出发的路线。
              路由你理解你的偏好、预算和时间，把复杂选择排成一趟属于你的旅行。
            </p>
            <div className="landing-actions">
              <Link href="/signin?next=/dashboard" className="landing-try">
                <span>开始规划</span><span className="landing-try-arrow" aria-hidden="true">↗</span>
              </Link>
              <p>先聊两句，再决定去哪<br />不用先填表</p>
            </div>

            {/* 三个数据跟着文案走，不再浮在右侧窄列里 */}
            <div className="landing-proof" aria-label="产品亮点">
              <div><strong>先懂你</strong><span>对话生成旅行画像</span></div>
              <div><strong>再发现</strong><span>你没想到但会心动的</span></div>
              <div><strong>最后排路线</strong><span>门到门比较，代价透明</span></div>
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
            <h2>你负责想象旅程，<br />剩下的交给路由你。</h2>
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
          <p className="landing-kicker"><span /> NOT ANOTHER LIST OF PLACES</p>
          <blockquote>
            “好的旅行规划，不是塞进更多景点。<br />
            是替你留下真正想记住的那一段。”
          </blockquote>
          <div className="landing-route-line" aria-hidden="true">
            <i /><i /><i /><i />
          </div>
        </section>

        <section className="landing-final-cta">
          <div>
            <p>READY WHEN YOU ARE</p>
            <h2>下一站，<br />由你开始。</h2>
          </div>
          <Link href="/signin?next=/dashboard" className="landing-try landing-try-light">
            <span>Try now</span><span className="landing-try-arrow" aria-hidden="true">→</span>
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
