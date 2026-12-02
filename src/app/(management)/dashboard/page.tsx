import { DashboardPage } from '@/components/management/DashboardPage';
import { currentSessionUser } from '@/lib/server/management-session';
import { hasPermission } from '@/lib/management/permissions';

export default async function Page() {
  if (!hasPermission(await currentSessionUser(), 'revenue.read')) {
    return <section><h1>Tổng quan giao dịch</h1><p role="status">Tài khoản chưa có quyền xem doanh thu.</p></section>;
  }
  return <DashboardPage />;
}
