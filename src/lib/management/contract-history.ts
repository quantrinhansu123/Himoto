import { mapApiRow } from './repository';
import type { ManagementRow } from './types';
import type { ContractReceiptSummary } from './contract-receipt-summary';

export async function loadCustomerContracts(customerId: number, signal?: AbortSignal): Promise<ManagementRow[]> {
  const response = await fetch(`/api/auth/order/car-rental?customer_id=${customerId}`, { credentials: 'same-origin', cache: 'no-store', signal, headers: { Accept: 'application/json' } });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.status !== 'success' || !Array.isArray(result?.data)) throw new Error(result?.message || 'Không tải được hợp đồng của khách hàng.');
  return result.data.map((row: Record<string, unknown>) => mapApiRow('contracts', row));
}

export type ContractChangeKind = 'created' | 'renewal' | 'extra' | 'swap' | 'return' | 'reservation_release' | 'lifecycle' | 'edit';

export interface ContractVersionSnapshot { label: string; return_at: string | null; total: number | null; paid: number | null }
export interface ContractChange {
  id: string; kind: ContractChangeKind; at: string; actor: string;
  title: string; detail: string; amount: number | null;
  version?: ContractVersionSnapshot;
  swap?: {fromId: number; toId: number; fromLicense: string; fromName: string};
}
export interface ContractCashflow {
  id: number; at: string; type: 'income' | 'expense'; reason: string; note: string;
  amount: number; method: string; account: string; actor: string; status: string;
  order_id?: number; contract_code?: string;
  status_code?: string;
  category?: 'deposit' | 'deposit_refund' | 'deposit_offset' | 'rental_refund' | 'rental' | 'renewal' | 'other';
}
export interface ContractHistory { changes: ContractChange[]; cashflow: ContractCashflow[]; receipts?: ContractReceiptSummary }

export const CHANGE_LABELS: Record<ContractChangeKind, string> = {
  created: 'Tạo hợp đồng', renewal: 'Gia hạn', extra: 'Thu thêm', swap: 'Đổi xe', return: 'Trả xe',reservation_release:'Gỡ giữ xe',lifecycle:'Nợ xấu / bảo lưu',edit:'Sửa hợp đồng',
};

export async function loadCustomerCashflow(customerId: number, signal?: AbortSignal): Promise<ContractCashflow[]> {
  const response = await fetch(`/api/auth/customers/${customerId}/payments`, { credentials: 'same-origin', cache: 'no-store', signal, headers: { Accept: 'application/json' } });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.status !== 'success' || !Array.isArray(result?.data)) throw new Error(result?.message || 'Không tải được lịch sử thanh toán của khách hàng.');
  return result.data as ContractCashflow[];
}

export async function loadContractHistory(id: number, signal?: AbortSignal): Promise<ContractHistory> {
  const response = await fetch(`/api/auth/order/car-rental/${id}/history`, { credentials: 'same-origin', cache: 'no-store', signal, headers: { Accept: 'application/json' } });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.status !== 'success' || !Array.isArray(result?.data?.changes) || !Array.isArray(result?.data?.cashflow)) {
    throw new Error(result?.message || 'Không tải được lịch sử hợp đồng.');
  }
  return result.data as ContractHistory;
}
