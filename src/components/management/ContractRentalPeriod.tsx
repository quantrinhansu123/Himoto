import type { ManagementRow } from '@/lib/management/types';
import { formatValue } from '@/lib/management/table-utils';

export function ContractRentalPeriod({row}:{row:ManagementRow}) {
  const expected=formatValue(row.end_date,'datetime');
  const overdueDeadline=formatValue(row.overdue_due_at,'datetime');
  return <span className="mg-rental-period">
    <span>Bắt đầu <strong>{formatValue(row.start_date,'datetime')}</strong></span>
    <span>Dự kiến trả <strong>{expected}</strong></span>
    {row.overdue_basis==='return'&&Number(row.overdue_minutes)>0&&row.overdue_due_at&&overdueDeadline!==expected&&
      <span>Mốc tính quá hạn <strong>{overdueDeadline}</strong></span>}
  </span>;
}
