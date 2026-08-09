import type { Metadata } from "next";
import "./globals.css";

/**
 * ★ 标题和描述是分享出去时最先被读到的一句，必须和落地页说同一件事。
 *   旧的「把世界排成你的路线 / AI 旅行规划」把我们定位成路线规划器 ——
 *   那正是要降级的叙事。路线是结果，不是卖点。
 */
const TITLE = "路由你 · 不是规划路线，而是发现什么值得你去";
const DESC = "先理解你的旅行规则，再从世界里找到那些你原本不知道、但一看到就会心动的 Experience。定制模式或惊喜模式，两种走法。";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  title: TITLE,
  description: DESC,
  openGraph: {
    title: TITLE,
    description: DESC,
    images: [{ url: "/og.png", width: 1731, height: 909, alt: "路由你 · Experience ≠ POI" }],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESC,
    images: ["/og.png"],
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      {/*
        ★ Nav 不在这里 —— 它属于 dashboard/layout.tsx。
          落地页与登录/注册页各有自己的顶栏，根 layout 无条件渲染 Nav
          会让落地页出现两条导航。
      */}
      <body>{children}</body>
    </html>
  );
}
