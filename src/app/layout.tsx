import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  title: "路由你 · 把世界排成你的路线",
  description: "从一次对话到一条真正能出发的路线。路由你为你规划多城旅行、交通、预算与独特体验。",
  openGraph: {
    title: "路由你 · 把世界排成你的路线",
    description: "从一次对话到一条真正能出发的路线。",
    images: [{ url: "/og.png", width: 1731, height: 909, alt: "路由你 AI 旅行规划" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "路由你 · 把世界排成你的路线",
    description: "从一次对话到一条真正能出发的路线。",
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
