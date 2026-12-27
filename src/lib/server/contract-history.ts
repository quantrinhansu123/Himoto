import 'server-only';
import type { PoolClient } from 'pg';
import type { ContractCashflow, ContractChange, ContractHistory } from '@/lib/management/contract-history';
import { CONTRACT_STATUSES } from '@/lib/management/config';
import { formatDateTime, formatMoney } from '@/lib/formatters';
import { depositReceiptSql } from './contract-deposits';
import { renewalReceiptSql } from './contract-receipts';
import { summarizeContractReceipts } from '@/lib/management/contract-receipt-summary';
import { RECEIPT_KIND_LABEL, type ReceiptKind } from '@/lib/management/receipt-corrections';
const statusLabel=(value:unknown)=>CONTRACT_STATUSES.find(option=>option.value===value)?.label || String(value||'—');
const utcDate=(value:unknown)=>typeof value==='string'&&value?`${value}:00+07:00`:'';

type Database = Pick<PoolClient, 'query'>;
export class ContractHistoryError extends Error { constructor(message: string, public status = 400) { super(message); } }

const iso = (value: unknown) => value instanceof Date ? value.toISOString() : value == null ? '' : String(value);
const vietnamTime = (value: unknown) => {
  const raw = iso(value);
  if (!raw) return '—';
  const formatted = formatDateTime(raw);
  return formatted === '--' ? '—' : formatted;
};
const amountOrNull = (value: unknown) => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const STATUS_LABELS: Record<string, string> = { approved: 'Đã duyệt', pending: 'Chờ duyệt', rejected: 'Từ chối', cancelled: 'Đã hủy' };

let cachedSwapTableReady = false;
async function hasSwapTable(client: Pick<PoolClient, 'query'>) {
  if (cachedSwapTableReady) return true;
  const swapTable = await client.query("SELECT to_regclass('himoto.management_contract_vehicle_swaps') IS NOT NULL AS ready");
  if (swapTable.rows[0]?.ready) {
    cachedSwapTableReady = true;
    return true;
  }
  return false;
}

function renewalCorrectionDetail(item: Record<string, unknown>) {
  const before = (item.before || {}) as Record<string, unknown>, after = (item.after || {}) as Record<string, unknown>;
  const ids = Array.isArray(item.affected_transaction_ids) ? item.affected_transaction_ids : [item.transaction_id];
  const beforeFee = amountOrNull(before.renewal_amount), afterFee = amountOrNull(after.renewal_amount);
  const beforeCollected = amountOrNull(before.collected_amount), afterCollected = amountOrNull(after.collected_amount);
  const collectedChanged = beforeCollected !== null && afterCollected !== null && beforeCollected !== afterCollected;
  const paidAtChanged = before.paid_at && after.paid_at && Date.parse(iso(before.paid_at)) !== Date.parse(iso(after.paid_at));
  const periodChanged = (['before_return_at', 'return_at'] as const).some(key =>
    (before[key] || after[key]) && Date.parse(iso(before[key])) !== Date.parse(iso(after[key])));
  return [
    `Phiếu ${ids.map(id => `#${id}`).join(', ')}`,
    periodChanged ? `Kỳ gia hạn: ${vietnamTime(before.before_return_at)} → ${vietnamTime(before.return_at)} thành ${vietnamTime(after.before_return_at)} → ${vietnamTime(after.return_at)}` : '',
    beforeFee !== null && afterFee !== null && beforeFee !== afterFee ? `Phí gia hạn: ${formatMoney(beforeFee)} → ${formatMoney(afterFee)}` : '',
    (before.method !== after.method || before.account !== after.account) ? `Thanh toán: ${before.method || '—'} / ${before.account || '—'} → ${after.method || '—'} / ${after.account || '—'}` : '',
    collectedChanged ? `Tiền thực thu: ${formatMoney(beforeCollected)} → ${formatMoney(afterCollected)}` : 'Giữ nguyên số tiền trên phiếu thu',
    paidAtChanged ? `Ngày thực thu: ${vietnamTime(before.paid_at)} → ${vietnamTime(after.paid_at)}` : '',
    item.affects_contract_total === false ? 'Giữ nguyên tổng tiền hợp đồng' : '',
    item.reason ? String(item.reason) : '',
  ].filter(Boolean).join(' · ');
}

const CASHFLOW_SELECT = `SELECT t.id,t.order_id,t.created_at,t.type,t.name,t.value,COALESCE(t."desc",t.note) AS note,t.status,u.name AS actor,
    COALESCE(NULLIF(o.contract_number,''),o.draft_reference,'#'||t.order_id::text) AS contract_code,
    CASE WHEN ${renewalReceiptSql()} THEN 'Thu tiền gia hạn' WHEN t.name='order:payment' THEN 'Thanh toán hợp đồng'
      WHEN t.name='order:return_late' THEN 'Thu phí trả muộn'
      WHEN t.name='order:return_repair' THEN 'Thu phí sửa chữa'
      WHEN t.name='order:outside_expense' THEN 'Chi ngoài hợp đồng' WHEN t.name='order:rental_refund' THEN 'Hoàn tiền thuê trả sớm'
      WHEN t.name='order:extra' THEN 'Phiếu thu thêm hợp đồng'
      WHEN t.name='order:outside' THEN 'Phí thu thêm (thu ngoài)'
      WHEN t.name='order:deposit_offset' THEN 'Khấu trừ cọc (thanh toán phí trả xe)'
      WHEN t.name='order:deposit_refund' OR t.name LIKE 'order:complete:%' THEN 'Trả cọc cho khách'
      WHEN t.name LIKE 'order:deposit%' THEN 'Thu tiền cọc'
      WHEN t.name LIKE 'order:rental_fees%' THEN 'Thu tiền thuê xe' ELSE t.name END AS reason,
    CASE WHEN t.payment_method=4 THEN 'Trừ vào cọc'
      WHEN t.payment_method=3 THEN 'Tiền mặt + Chuyển khoản'
      WHEN t.bank_id IS NOT NULL AND t.bank_owner_type='company' THEN 'CK tài khoản công ty'
      WHEN t.bank_id IS NOT NULL OR t.payment_method=2 THEN 'Chuyển khoản'
      WHEN t.cash_id IS NOT NULL OR t.payment_method=1 THEN 'Tiền mặt' END AS method,
    CASE WHEN t.payment_method=4 THEN 'Khấu trừ tiền cọc'
      WHEN t.cash_id IS NOT NULL THEN COALESCE(NULLIF(cb.name,''),'Két tiền mặt #' || t.cash_id::text) ELSE b.bank_name || ' · ' || b.owner_name || ' · ' || b.account_number END AS account,
    CASE WHEN t.name='order:deposit_offset' THEN 'deposit_offset'
      WHEN ${depositReceiptSql()} THEN 'deposit'
      WHEN t.name='order:deposit_refund' OR t.name LIKE 'order:complete:%' THEN 'deposit_refund'
      WHEN t.name='order:rental_refund' THEN 'rental_refund'
      WHEN ${renewalReceiptSql()} THEN 'renewal'
      WHEN t.name LIKE 'order:rental_fees%' OR t.name IN ('order:payment','order:extra','order:return_late','order:return_repair','order:battery_swap') THEN 'rental'
      ELSE 'other' END AS category,
    r.renewal_payload
  FROM himoto.transactions t
  JOIN himoto.orders o ON o.id=t.order_id
  LEFT JOIN himoto.users u ON u.id=t.user_id
  LEFT JOIN himoto.banks b ON b.id=t.bank_id
  LEFT JOIN himoto.cash cb ON cb.id=t.cash_id
  LEFT JOIN himoto.management_contract_payments r ON r.transaction_id=t.id`;
const mapCashflow = (row: Record<string, unknown>): ContractCashflow => ({
  id: Number(row.id), at: iso(row.created_at), type: row.type === 'out' ? 'expense' : 'income', reason: String(row.reason || '—'),
  note: String(row.note || ''), amount: row.value == null || String(row.value).trim() === '' ? NaN : Number(row.value), method: String(row.method || '—'), account: String(row.account || '—'),
  actor: String(row.actor || '—'), status: STATUS_LABELS[String(row.status)] || String(row.status || '—'),
  order_id: Number(row.order_id) || undefined, contract_code: String(row.contract_code || ''),
  status_code: String(row.status || ''), category: row.category as ContractCashflow['category'],
});

export async function readCustomerCashflow(client: Database, customerId: number): Promise<ContractCashflow[]> {
  if (!Number.isSafeInteger(customerId) || customerId <= 0) throw new ContractHistoryError('Mã khách hàng không hợp lệ.');
  const result = await client.query(`${CASHFLOW_SELECT}
    WHERE o.customer_id=$1 AND o.deleted_at IS NULL AND t.type IN ('in','addon','out')
    ORDER BY t.created_at DESC,t.id DESC LIMIT 1000`, [customerId]);
  return result.rows.map(mapCashflow);
}

export async function readContractHistory(client: Database, id: number): Promise<ContractHistory> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new ContractHistoryError('Mã hợp đồng không hợp lệ.');
  const order = await client.query(`SELECT o.id,o.created_at,u.name AS actor,
      COALESCE(o.draft_payload::jsonb #> '{management_composer,return_adjustments}','[]'::jsonb) AS return_adjustments,
      COALESCE(o.draft_payload::jsonb #> '{management_composer,versions}','[]'::jsonb) AS versions,
      COALESCE(o.draft_payload::jsonb #> '{management_composer,reservation_releases}','[]'::jsonb) AS reservation_releases,
      COALESCE(o.draft_payload::jsonb #> '{management_composer,vehicle_recoveries}','[]'::jsonb) AS vehicle_recoveries,
      COALESCE(o.draft_payload::jsonb #> '{management_composer,contract_edits}','[]'::jsonb) AS contract_edits,
      COALESCE(o.draft_payload::jsonb #> '{management_composer,full_contract_edits}','[]'::jsonb) AS full_contract_edits,
      COALESCE(o.draft_payload::jsonb #> '{management_composer,approval_history}','[]'::jsonb) AS approval_history,
      COALESCE(o.draft_payload::jsonb #> '{management_composer,rental_terms_history}','[]'::jsonb) AS rental_terms_history,
      COALESCE(o.draft_payload::jsonb #> '{management_composer,return_corrections}','[]'::jsonb) AS return_corrections,
      COALESCE(o.draft_payload::jsonb #> '{management_composer,payment_corrections}','[]'::jsonb) AS payment_corrections,
      COALESCE(o.draft_payload::jsonb #> '{management_composer,receipt_corrections}','[]'::jsonb) AS receipt_corrections,
      COALESCE(o.draft_payload::jsonb #> '{management_composer,receipt_reclassifications}','[]'::jsonb) AS receipt_reclassifications,
      COALESCE(o.draft_payload::jsonb #> '{management_composer,historical_fee_corrections}','[]'::jsonb) AS historical_fee_corrections,
      COALESCE(o.draft_payload::jsonb #> '{management_composer,ownership_terms_history}','[]'::jsonb) AS ownership_terms_history,
      COALESCE(o.draft_payload::jsonb #> '{management_composer,lifecycle,events}','[]'::jsonb) AS lifecycle_events
    FROM himoto.orders o LEFT JOIN himoto.users u ON u.id=o.contract_responsible_user_id
    WHERE o.id=$1 AND o.deleted_at IS NULL`, [id]);
  if (!order.rowCount) throw new ContractHistoryError('Không tìm thấy hợp đồng.', 404);

  const transactions = await client.query(`${CASHFLOW_SELECT} WHERE t.order_id=$1 AND t.type IN ('in','addon','out')
    ORDER BY t.created_at DESC,t.id DESC`, [id]);
  // Contract detail can omit an explicitly archived voucher while the ledger keeps its record.
  const cashflow = transactions.rows.filter(row =>
    row.status !== 'cancelled' || row.type === 'out' || row.category !== 'renewal' ||
    row.renewal_payload?.hidden_from_contract_history !== true).map(mapCashflow);

  const created: ContractChange = { id: `created-${id}`, kind: 'created', at: iso(order.rows[0].created_at), actor: String(order.rows[0].actor || '—'),
    title: 'Tạo hợp đồng', detail: '', amount: null };
  const changes: ContractChange[] = [created];
  for(const [index,item] of(Array.isArray(order.rows[0].approval_history)?order.rows[0].approval_history:[]).entries())changes.push({id:`approval-${index}`,kind:'edit',at:iso(item.at),actor:item.actor_name||`#${item.actor_id}`,amount:null,title:'Duyệt hợp đồng sở hữu',detail:`Đã duyệt HĐ ${item.contract_number||''}.`});
  for(const [index,item] of(Array.isArray(order.rows[0].full_contract_edits)?order.rows[0].full_contract_edits:[]).entries()) {
    const before=item.before||{},after=item.after?.draft||{};
    changes.push({id:`full-edit-${index}`,kind:'edit',at:iso(item.at),actor:`#${item.actor_id}`,amount:null,title:'Sửa toàn bộ hợp đồng',detail:[
      `Tiền hợp đồng: ${formatMoney(Number(before.total||0))} → ${formatMoney(Number(after.total_amount||0))}`,
      `Cọc: ${formatMoney(Number(before.deposit||0)+Number(before.additional_deposit||0))} → ${formatMoney(Number(after.deposit_amount||0))}`,
      `Thời gian: ${vietnamTime(before.rent_at)} → ${vietnamTime(before.return_at)} thành ${vietnamTime(utcDate(after.start_date))} → ${vietnamTime(utcDate(after.end_date))}`,
      `Xe sau sửa: ${(after.vehicles||[]).map((line:{license?:string;id:string})=>line.license||`#${line.id}`).join(', ')}`,
    ].join(' · ')});
  }
  for(const item of(Array.isArray(order.rows[0].receipt_corrections)?order.rows[0].receipt_corrections:[]))changes.push({id:`receipt-correction-${item.request_id}`,kind:'edit',at:iso(item.at),actor:`#${item.actor_id}`,amount:null,title:'Sửa tiền cọc / khoản đã thu',detail:`Cọc thỏa thuận ${formatMoney(Number(item.before_deposit))} → ${formatMoney(Number(item.after_deposit))} · ${item.reason} · Chi tiết phiếu trước–sau được lưu trong hồ sơ đối chiếu.`});
  const reclassifications = order.rows[0].receipt_reclassifications;
  for (const item of Array.isArray(reclassifications) ? reclassifications : []) {
    changes.push({id:`receipt-reclassification-${item.request_id}`,kind:'edit',at:iso(item.at),actor:`#${item.actor_id}`,amount:null,
      title:'Đổi loại phiếu thu',detail:`Phiếu #${item.receipt_id} · ${formatMoney(Number(item.amount))} · ${RECEIPT_KIND_LABEL[item.from as ReceiptKind]} → ${RECEIPT_KIND_LABEL[item.to as ReceiptKind]} · ${item.reason}`});
  }
  for(const [index,item]of(Array.isArray(order.rows[0].ownership_terms_history)?order.rows[0].ownership_terms_history:[]).entries())changes.push({id:`ownership-terms-${index}`,kind:'edit',at:iso(item.at),actor:String(item.actor_name||`#${item.actor_id}`),amount:null,title:'Sửa thời hạn và mức đóng thuê sở hữu',detail:`Thời hạn: ${item.before?.term_months==='custom'?'Chưa phân loại':`${item.before?.term_months} tháng`} → ${item.after?.term_months==='custom'?'Chưa phân loại':`${item.after?.term_months} tháng`} · Mỗi ngày: ${item.before?.daily_amount==null?'Chưa xác định':formatMoney(item.before.daily_amount)} → ${item.after?.daily_amount==null?'Chưa xác định':formatMoney(item.after.daily_amount)}.`});
  for(const item of(Array.isArray(order.rows[0].payment_corrections)?order.rows[0].payment_corrections:[]))changes.push({id:`payment-correction-${item.request_id}`,kind:'edit',at:iso(item.at),actor:`#${item.actor_id}`,amount:null,title:'Sửa kỳ gia hạn / thanh toán',detail:renewalCorrectionDetail(item)});
  for(const item of(Array.isArray(order.rows[0].historical_fee_corrections)?order.rows[0].historical_fee_corrections:[]))changes.push({id:`historical-fee-correction-${item.request_id}`,kind:'edit',at:iso(item.at),actor:String(item.actor_name||(item.actor_id?`#${item.actor_id}`:'Hỗ trợ kỹ thuật')),amount:null,title:'Sửa phí gia hạn trong lịch sử',detail:renewalCorrectionDetail(item)});
  for(const [index,item] of(Array.isArray(order.rows[0].return_corrections)?order.rows[0].return_corrections:[]).entries())changes.push({id:`return-correction-${index}`,kind:'edit',at:iso(item.at),actor:`#${item.actor_id}`,amount:null,title:'Sửa hồ sơ trả xe',detail:`${item.reason} · Thay thế ${(item.cancelled_transaction_ids||[]).length} phiếu thu/hoàn; giữ lịch sử và trạng thái xe đã trả.`});
  for(const [index,item] of(Array.isArray(order.rows[0].contract_edits)?order.rows[0].contract_edits:[]).entries())changes.push({id:`edit-${index}`,kind:'edit',at:iso(item.at),actor:`#${item.actor_id}`,amount:null,title:'Sửa hợp đồng',
    detail:[item.before?.contract_number!==item.after?.contract_number?`Số HĐ: ${item.before?.contract_number||'—'} → ${item.after?.contract_number||'—'}`:'',
      item.before?.status!==item.after?.status?`Trạng thái: ${statusLabel(item.before?.status)} → ${statusLabel(item.after?.status)}`:'',
      item.before?.notes!==item.after?.notes?'Cập nhật ghi chú':'',
      item.before?.contract_number===item.after?.contract_number&&item.before?.status===item.after?.status&&item.before?.notes===item.after?.notes?'Cập nhật hồ sơ hợp đồng':''].filter(Boolean).join(' · ')});
  const lifecycleLabels:Record<string,string>={mark_bad_debt:'Chuyển sang Nợ xấu',settle:'Xác nhận tất toán',hold:'Bảo lưu hợp đồng thuê sở hữu',resume:'Tiếp tục thuê sau bảo lưu',update_hold:'Sửa thời hạn bảo lưu',complete_hold:'Hoàn thành hợp đồng sau bảo lưu',closed:'Đóng hợp đồng: đã trả xe và tất toán'};
  for(const item of(Array.isArray(order.rows[0].rental_terms_history)?order.rows[0].rental_terms_history:[]))changes.push({id:`rental-terms-${item.request_id}`,kind:'edit',at:iso(item.at),actor:`#${item.actor_id}`,amount:null,title:'Sửa tiền / ngày thuê',detail:`${vietnamTime(utcDate(item.before?.start_at))} → ${vietnamTime(utcDate(item.before?.end_at))} thành ${vietnamTime(utcDate(item.after?.start_at))} → ${vietnamTime(utcDate(item.after?.end_at))} · Tiền hợp đồng ${formatMoney(Number(item.before?.total_amount||0))} → ${formatMoney(Number(item.after?.total_amount||0))} · ${item.reason}`});
  for(const [index,item] of(Array.isArray(order.rows[0].lifecycle_events)?order.rows[0].lifecycle_events:[]).entries())changes.push({id:`lifecycle-${index}`,kind:'lifecycle',at:iso(item.at),actor:String(item.actor_name||`#${item.actor_id}`),amount:null,title:lifecycleLabels[item.action]||'Đổi tình trạng hợp đồng',detail:`${item.note||''}${item.hold_until?` · Hạn bảo lưu: ${vietnamTime(item.hold_until+':00+07:00')}`:''}${item.new_end?` · Hạn trả mới: ${vietnamTime(item.new_end)}`:''}${item.action==='complete_hold'?` · Tổn thất công nợ (không thu hồi): ${formatMoney(item.waived_amount)}`:''} · Ghi nhận trên hệ thống: ${vietnamTime(item.recorded_at)}.`});
  for(const [index,item]of(Array.isArray(order.rows[0].vehicle_recoveries)?order.rows[0].vehicle_recoveries:[]).entries())changes.push({id:`vehicle-recovery-${index}`,kind:'return',at:iso(item.recovered_at),actor:`#${item.actor_id}`,amount:null,title:'Thu hồi xe trong hợp đồng nợ xấu',detail:`${item.note||''} · Giữ nguyên khoản nợ, cọc và thu/chi. Ghi nhận trên hệ thống: ${vietnamTime(item.recorded_at)}.`});
  for(const [index,item] of (Array.isArray(order.rows[0].reservation_releases)?order.rows[0].reservation_releases:[]).entries()) {
    changes.push({id:`reservation-release-${index}`,kind:'reservation_release',at:iso(item.at),actor:String(item.actor_name||`#${item.actor_id}`),amount:null,
      title:`Gỡ giữ xe ${item.license||''}`,detail:`${item.reason||''} · Giữ nguyên phiếu thu/chi và số tiền hợp đồng. Ngày thu hồi gốc chưa xác định.`});
  }
  // Earliest renewal's "before" values describe the contract as originally created.
  const originals: { at: number; return_at: string | null; total: number | null }[] = [];
  for (const row of transactions.rows) {
    if (row.status !== 'approved') continue;
    if (row.name === 'order:renewal') {
      const payload = row.renewal_payload as Record<string, unknown> | null;
      const vehicle = payload ? String(payload.license || payload.vehicle_name || '') : '';
      const lines = Array.isArray(payload?.items) ? payload.items as Record<string, unknown>[] : payload ? [payload] : [];
      const span = lines.map(line => `${lines.length > 1 ? `${line.license || line.vehicle_name || 'Xe'}: ` : ''}Hẹn trả ${vietnamTime(line.before_return_at)} → ${vietnamTime(line.return_at)}`).join('; ');
      changes.push({ id: `renewal-${row.id}`, kind: 'renewal', at: iso(row.created_at), actor: String(row.actor || '—'), amount: Number(row.value) || 0,
        title: `Gia hạn${vehicle ? ` xe ${vehicle}` : ''}`,
        detail: `${span ? `${span} · ` : ''}Phiếu Thu #${row.id}`,
        ...(payload ? { version: { label: `Gia hạn ${vietnamTime(row.created_at)}`, return_at: payload.return_at ? iso(payload.return_at) : null, total: amountOrNull(payload.total), paid: amountOrNull(payload.paid) } } : {}) });
      const before = lines.map(line => iso(line.before_return_at)).filter(Boolean).sort((a, b) => new Date(a).getTime() - new Date(b).getTime()).at(-1);
      if (payload) originals.push({ at: new Date(iso(row.created_at)).getTime(), return_at: before || null, total: amountOrNull(payload.before_total) });
    } else if (row.name === 'order:extra') {
      changes.push({ id: `extra-${row.id}`, kind: 'extra', at: iso(row.created_at), actor: String(row.actor || '—'), amount: Number(row.value) || 0,
        title: 'Thu thêm', detail: `${row.note ? `${row.note} · ` : ''}Cộng vào tiền hợp đồng · Phiếu Thu #${row.id}` });
    } else if (row.name === 'order:outside') {
      changes.push({ id: `outside-${row.id}`, kind: 'extra', at: iso(row.created_at), actor: String(row.actor || '—'), amount: Number(row.value) || 0,
        title: 'Phí thu thêm (thu ngoài)', detail: `${row.note ? `${row.note} · ` : ''}Không cộng vào tiền hợp đồng · Phiếu Thu #${row.id}` });
    }
  }

  if (await hasSwapTable(client)) {
    const swaps = await client.query(`SELECT w.id,w.created_at,w.from_vehicle_id,w.to_vehicle_id,u.name AS actor,f.license AS from_license,f.name AS from_name,t.license AS to_license,t.name AS to_name
      FROM himoto.management_contract_vehicle_swaps w
      LEFT JOIN himoto.users u ON u.id=w.actor_id
      LEFT JOIN himoto.vehicles f ON f.id=w.from_vehicle_id
      LEFT JOIN himoto.vehicles t ON t.id=w.to_vehicle_id
      WHERE w.order_id=$1`, [id]);
    for (const row of swaps.rows) changes.push({ id: `swap-${row.id}`, kind: 'swap', at: iso(row.created_at), actor: String(row.actor || '—'), amount: null,
      swap: {fromId: Number(row.from_vehicle_id), toId: Number(row.to_vehicle_id), fromLicense: String(row.from_license || ''), fromName: String(row.from_name || '')},
      title: 'Đổi xe', detail: `${row.from_license || row.from_name || '—'} → ${row.to_license || row.to_name || '—'}` });
  }

  const adjustments = Array.isArray(order.rows[0].return_adjustments) ? order.rows[0].return_adjustments as Record<string, unknown>[] : [];
  if (adjustments.length) {
    const vehicleIds = adjustments.map(item => Number(item.vehicle_id)).filter(Number.isSafeInteger);
    const actorIds = adjustments.map(item => Number(item.actor_id)).filter(Number.isSafeInteger);
    const [vehicles, actors] = await Promise.all([
      client.query('SELECT id,name,license FROM himoto.vehicles WHERE id = ANY($1::bigint[])', [vehicleIds]),
      client.query('SELECT id,name FROM himoto.users WHERE id = ANY($1::bigint[])', [actorIds]),
    ]);
    adjustments.forEach((item, index) => {
      const vehicle = vehicles.rows.find(row => Number(row.id) === Number(item.vehicle_id));
      const actor = actors.rows.find(row => Number(row.id) === Number(item.actor_id));
      const fee = amountOrNull(item.fee);
      const late = Number(item.late_minutes) || 0;
      const discount = Number(item.early_discount) || 0;
      const timing = late ? ` · Trễ ${Math.ceil(late / 60)} giờ${fee && fee > 0 ? ` · Phí trả muộn ${formatMoney(fee)}` : ''}`
        : new Date(iso(item.actual_return_at)).getTime() < new Date(iso(item.scheduled_return_at)).getTime() ? ` · Trả sớm${discount ? ` · Giảm doanh thu ${formatMoney(discount)}` : ''}` : ' · Đúng hạn';
      changes.push({ id: `return-${index}`, kind: 'return', at: iso(item.actual_return_at), actor: String(actor?.name || '—'), amount: fee,
        title: `Trả xe${vehicle ? ` ${vehicle.license || vehicle.name}` : ''}`,
        detail: `Hẹn trả ${vietnamTime(item.scheduled_return_at)}${timing}` });
    });
  }

  const versions = Array.isArray(order.rows[0].versions) ? order.rows[0].versions as Record<string, unknown>[] : [];
  if (versions.length) {
    const actors = await client.query('SELECT id,name FROM himoto.users WHERE id = ANY($1::bigint[])', [versions.map(item => Number(item.actor_id)).filter(Number.isSafeInteger)]);
    for (const item of versions) {
      const actor = actors.rows.find(row => Number(row.id) === Number(item.actor_id));
      const overdue = Number(item.overdue_minutes) || 0;
      const before = amountOrNull(item.before_total), after = amountOrNull(item.total);
      changes.push({ id: `version-${item.version}`, kind: 'renewal', at: iso(item.occurred_at||item.created_at), actor: String(actor?.name || '—'), amount: amountOrNull(item.amount) || null,
        title: `Phiên bản v${item.version} · Gia hạn${item.license || item.vehicle_name ? ` xe ${item.license || item.vehicle_name}` : ''}`,
        detail: [`Hẹn trả ${vietnamTime(item.before_return_at)} → ${vietnamTime(item.return_at)}`,
          overdue ? `Quá hạn ${Math.floor(overdue / 1440)} ngày ${Math.ceil((overdue % 1440) / 60)} giờ` : '',
          before !== null && after !== null && before !== after ? `Tiền hợp đồng ${formatMoney(before)} → ${formatMoney(after)}` : '',
          item.amount_mismatch && item.warning ? String(item.warning) : '',
          Number(item.outside_amount) > 0 ? `Phí thu thêm (thu ngoài) ${formatMoney(Number(item.outside_amount))}${item.outside_name ? ` · ${item.outside_name}` : ''}` : '',
          item.note ? String(item.note) : ''].filter(Boolean).join(' · '),
        version: { label: `Phiên bản v${item.version}`, return_at: item.return_at ? iso(item.return_at) : null, total: after, paid: amountOrNull(item.paid) } });
      originals.push({ at: new Date(iso(item.occurred_at||item.created_at)).getTime(), return_at: item.before_return_at ? iso(item.before_return_at) : null, total: before });
    }
  }
  const first = originals.sort((a, b) => a.at - b.at)[0];
  if (first) created.version = { label: 'Bản tạo hợp đồng (v1)', return_at: first.return_at, total: first.total, paid: null };

  changes.sort((a, b) => (new Date(b.at).getTime() || 0) - (new Date(a.at).getTime() || 0));
  return { changes, cashflow, receipts: summarizeContractReceipts(cashflow) };
}
