export { formatMoney, formatMoney as formatCurrency } from '../../shared/vietnam-format-money';

export { formatDate, formatDateTime, formatTime24 } from '../../shared/vietnam-format-date';

/**
 * Danh sách trạng thái hợp đồng thuê xe
 */
export const ORDER_STATUS = [
  { value: '1', label: 'Tạo mới (Chưa cọc)', badgeClass: 'badge-secondary' },
  { value: '2', label: 'Đã đặt cọc', badgeClass: 'badge-info' },
  { value: '3', label: 'Đang thuê', badgeClass: 'badge-primary' },
  { value: '4', label: 'Hoàn thành', badgeClass: 'badge-success' },
  { value: '5', label: 'Đã hủy', badgeClass: 'badge-danger' },
  { value: '6', label: 'Quá hạn thuê', badgeClass: 'badge-warning' },
];

export function getOrderStatusBadge(status: number | string): { label: string; badgeClass: string } {
  const found = ORDER_STATUS.find(s => s.value === String(status));
  return found || { label: 'Không xác định', badgeClass: 'badge-light' };
}
