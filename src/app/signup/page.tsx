import Link from "next/link";

export default function SignupPage() {
  return (
    <main className="auth-placeholder-page">
      <Link href="/" className="auth-back">← 返回首页</Link>
      <section className="auth-placeholder-card">
        <div className="auth-placeholder-mark">路</div>
        <p className="landing-kicker"><span /> COMING WITH THE DOMAIN</p>
        <h1>账户功能，<br />很快见面。</h1>
        <p>
          注册和正式登录会在域名接入后开放。现在你可以用独立的本地访客账户，
          完整体验规划、发现和行程管理。
        </p>
        <div className="auth-placeholder-actions">
          <Link href="/dashboard" className="landing-try">
            <span>Continue locally</span><span className="landing-try-arrow">→</span>
          </Link>
          <Link href="/signin" className="auth-text-link">已有账户？去登录</Link>
        </div>
      </section>
    </main>
  );
}
