import { AuthForm } from "@/components/AuthForm";

export const metadata = { title: "注册 · 路由你" };

export default function SignUpPage() {
  return <AuthForm mode="signup" />;
}
