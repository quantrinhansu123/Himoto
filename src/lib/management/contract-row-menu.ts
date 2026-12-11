import { contractHandoverBlockReason, contractRenewBlockReason, contractReturnBlockReason } from './blocked-actions';
import { canApproveOwnershipContract, canFinalizeRentalContract, isOwnershipApprovalContract, requiresOwnershipApproval } from './contract-approval';
import { contractIssuedEditBlockReason } from './contract-profile';
import { isRemindableContract } from './debt-reminders';
import { canEditOwnershipTerms } from './ownership-terms';
import { canRecordContractPayment, canSendDebtReminder, canSettleContract, hasPermission, type PermissionAccount } from './permissions';
import { canEditRentalTerms } from './rental-terms';
import type { ManagementRow } from './types';
import type { ContractRowMenuItem } from '../../../shared/mobile-contract';

export function contractRowMenu(row: ManagementRow, user: PermissionAccount | null | undefined): ContractRowMenuItem[] {
  const status = String(row.status || '');
  const draft = status === 'draft';
  const cancelled = status === 'cancelled';
  const active = ['renting', 'overdue', 'wait_payment'].includes(status);
  const canDraft = hasPermission(user, 'contracts.draft');
  const canReturn = hasPermission(user, 'contracts.return');
  const canApprove = isOwnershipApprovalContract(row) && canApproveOwnershipContract(user);
  const menu: ContractRowMenuItem[] = [];
  function add(key: ContractRowMenuItem['key'], label: string, blockedReason?: string | null) {
    menu.push({ key, label, ...(blockedReason ? { blockedReason } : {}) });
  }
  add('view', 'Xem chi tiết');
  if (!draft) add('telegram', cancelled ? 'Lịch sử Telegram / Thu hồi tin' : 'Gửi Telegram');
  add('print', 'Điền và in hợp đồng');
  if (!cancelled) add('qr', 'QR thu tiền');
  if (canSendDebtReminder(user) && isRemindableContract(row)) add('reminder', 'Nhắc nợ');
  if (!draft && canRecordContractPayment(user)) add('payment', 'Thanh toán');
  if (hasPermission(user, 'contracts.finalize')) {
    add('handover', 'Giao xe', status === 'deposit_contract' && !canFinalizeRentalContract(user, row.rental_type)
      ? 'Tài khoản chưa có quyền giao xe cho loại hợp đồng này.'
      : contractHandoverBlockReason(status));
  }
  if (status === 'deposit_contract' && canFinalizeRentalContract(user, row.rental_type)) add('continue-reservation', 'Bổ sung hồ sơ / Tiếp tục hợp đồng cọc');
  if (canReturn) {
    if (status === 'completed') add('return', 'Hồ sơ trả xe');
    else add('return', 'Trả xe', contractReturnBlockReason(status));
    if (active && (status === 'overdue' || row.collection_overdue === 1)) add('mark-bad-debt', 'Chuyển sang Nợ xấu');
  }
  if (status === 'bad_debt' && canSettleContract(user)) add('close-bad-debt', 'Đóng hợp đồng nợ xấu');
  if (hasPermission(user, 'contracts.renew')) add('renew', 'Gia hạn', contractRenewBlockReason(status, Boolean(row.billing_plan_json)));
  if (active && canReturn) add('vehicle', 'Đổi xe');
  if (!draft && !cancelled && canDraft) add('battery', 'Thuê pin / sạc');
  if (!draft && !cancelled && requiresOwnershipApproval(row.rental_type) && canEditOwnershipTerms(user)) add('ownership-terms', 'Sửa loại HĐ / mức đóng ngày');
  if (!draft && !cancelled && !row.approval_at && canApprove) add('approve', 'Duyệt hợp đồng');
  if (canDraft) {
    if (draft) add(canApprove ? 'approve-draft' : 'edit', canApprove ? 'Duyệt hợp đồng' : 'Tiếp tục sửa bản nháp');
    else add('edit', 'Sửa hợp đồng', contractIssuedEditBlockReason(user, row.store_id));
  }
  if (canEditRentalTerms(user, row)) add('rental-terms', 'Sửa giá thuê');
  const canDelete = hasPermission(user, 'contracts.delete');
  if (draft ? canDraft || canDelete : canDelete && ['completed','deposit_contract'].includes(status)) {
    const debtBlocked = Boolean(row.bad_debt_closed_at) && (row.total_amount == null || row.paid_amount == null
      || Number(row.total_amount) !== Number(row.paid_amount) || Number(row.deposit_paid || 0) > Number(row.deposit_refunded || 0) + Number(row.deposit_offset || 0));
    add('delete', status === 'completed' ? 'Ẩn hợp đồng' : status === 'deposit_contract' ? 'Xóa hợp đồng cọc' : 'Ẩn bản nháp',
      debtBlocked ? 'Cần xử lý hết công nợ, cọc và tiền thu dư trước khi ẩn.' : null);
  }
  return menu;
}
