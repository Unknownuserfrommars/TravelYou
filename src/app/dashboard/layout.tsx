import { Nav } from "@/components/Nav";

/**
 * 登录后的工作区外壳。
 *
 * ★ Nav 挂在这一层而不是根 layout：落地页与登录/注册页各有自己的顶栏，
 *   根 layout 无条件渲染会让它们出现两条导航。
 */
export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Nav />
      <div className="mx-auto w-full max-w-5xl px-4 py-6">{children}</div>
    </>
  );
}
