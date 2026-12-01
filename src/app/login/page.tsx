import { LoginForm } from '@/components/auth/LoginForm';
import { ManagementLanding } from '@/components/auth/ManagementLanding';
import { currentSessionUser, isManagementConfigured } from '@/lib/server/management-session';
import '@/styles/login.css';

export const metadata = { title: 'Đăng nhập — HIMOTO' };
// Production credentials are injected at runtime, after the artifact is built.
export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  const connected = isManagementConfigured();
  if (connected) {
    // A database outage must leave the login form available for retry.
    const user = await currentSessionUser().catch(() => null);
    if (user) return <ManagementLanding defaultHref={user.access_role === 'telesale_queue' ? '/call-queue' : undefined} />;
  }
  return <LoginForm connected={connected} />;
}
