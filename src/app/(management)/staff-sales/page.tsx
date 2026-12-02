import { StaffSalesPage } from '@/components/management/StaffSalesPage';
import { currentSessionUser } from '@/lib/server/management-session';
import { hasWebRevenueAccess } from '@/lib/management/permissions';

export default async function Page() {
  if (!hasWebRevenueAccess(await currentSessionUser())) {
    return <section><h1>Báo cáo doanh thu</h1><p role="status">Tài khoản chưa có quyền xem doanh thu.</p></section>;
  }
  return <StaffSalesPage />;
}
