import { StaffSalesPage } from '@/components/management/StaffSalesPage';
import { currentSessionUser } from '@/lib/server/management-session';
import { hasPermission } from '@/lib/management/permissions';

export default async function Page() {
  if (!hasPermission(await currentSessionUser(), 'revenue.read')) {
    return <section><h1>Báo cáo doanh thu</h1><p role="status">Tài khoản chưa có quyền xem doanh thu.</p></section>;
  }
  return <StaffSalesPage />;
}
