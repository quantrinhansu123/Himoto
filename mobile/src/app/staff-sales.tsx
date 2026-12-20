import { SalesReportScreen } from "@/components/sales-report-screen";
import { StateView } from "@/components/ui";
import { useSession } from "@/providers/session";
import { hasMobileRevenueAccess } from "../../../shared/access-permissions";
export default function StaffSalesRoute() {
  const { api, session } = useSession();
  if (!api || !session) return <StateView title="Đăng nhập để xem báo cáo" />;
  if (!hasMobileRevenueAccess(session.user)) return <StateView title="Tài khoản chưa có quyền xem doanh thu" />;
  return <SalesReportScreen key={`${api.origin}:${session.token}:${session.user.storeId}:${session.user.allStores}:${session.user.scopeAllRevenue}:${session.user.permissions.join(",")}`} />;
}
