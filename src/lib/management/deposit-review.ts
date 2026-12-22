import { formatMoney } from '@/lib/formatters';

// Compare the agreement with gross receipts. Refunds and offsets reduce the
// balance, but do not change how much the customer originally paid.
export function depositDifference(agreed: number | null | undefined, paid: number) {
  if (agreed == null || !Number.isSafeInteger(agreed) || !Number.isSafeInteger(paid) || agreed === paid) return '';
  return `Cọc hợp đồng ${formatMoney(agreed)}, phiếu thu cọc ${formatMoney(paid)}. Chênh lệch ${formatMoney(Math.abs(agreed - paid))}.`;
}

export function depositEditError(previous: number, next: number, paid: number) {
  if (next === previous || paid === 0 || next === paid) return '';
  return `${depositDifference(next, paid)} Mở “Sửa phiếu thu đã ghi” để đối chiếu và lưu cọc hợp đồng cùng phiếu thu.`;
}
