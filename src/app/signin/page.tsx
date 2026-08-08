import { AuthForm } from "@/components/AuthForm";

export const metadata = { title: "登录 · 路由你" };

export default function SignInPage() {
  return <AuthForm mode="signin" />;
}
