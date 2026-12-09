import 'server-only';
import { contractVehicleReadSource } from './contract-vehicle-reads';
import type { PoolClient } from 'pg';
import { MAX_PAYMENT_AMOUNT } from '@/lib/management/contract-payments';
import { validRenewalTime, renewalFeeWarning, type RenewalInput, type RenewalResult, type RenewalVersion } from '@/lib/management/contract-renewals';
import { nextContractRenewalVersion } from './contract-renewal-version';
import { dailyPriceSql, rentalPaid } from './contract-deposits';
import { recordOverdueRateReview } from './overdue-rate-reviews';
import { parseContractPayment, ContractPaymentError } from './contract-payments';
import { extendContractVehicleLine } from './contract-renewal-line';
import { renewalRevenueSources } from './renewal-revenue-source';

type Database = Pick<PoolClient, 'query'>;
export class ContractRenewalError extends Error { constructor(message: string, public status = 400) { super(message); } }
const RENEWAL_STATUSES = ['renting', 'overdue', 'wait_payment', 'bad_debt'];
const LOCAL_MINUTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : value == null ? null : String(value);

export function parseRenewalInput(body: unknown): RenewalInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ContractRenewalError('Thông tin gia hạn không hợp lệ.');
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(key => !['item_id', 'item_revision', 'order_revision', 'return_at', 'amount', 'expected_amount', 'daily_rate', 'note', 'request_id', 'receipt','occurred_at','effective_at','outside_amount','outside_name','source_staff_id'].includes(key)) ||
      !Number.isSafeInteger(input.item_id) || Number(input.item_id) <= 0 ||
      typeof input.item_revision !== 'string' || !/^\d{1,20}$/.test(input.item_revision) ||
      typeof input.order_revision !== 'string' || !/^\d{1,20}$/.test(input.order_revision) ||
      typeof input.return_at !== 'string' || !LOCAL_MINUTE.test(input.return_at) ||
      typeof input.amount !== 'string' || !/^(0|[1-9]\d{0,12})$/.test(input.amount) || Number(input.amount) > MAX_PAYMENT_AMOUNT ||
      (input.outside_amount !== undefined && (typeof input.outside_amount !== 'string' || !/^(0|[1-9]\d{0,12})$/.test(input.outside_amount) || Number(input.outside_amount) > MAX_PAYMENT_AMOUNT)) ||
      (input.outside_name !== undefined && (typeof input.outside_name !== 'string' || input.outside_name.trim().length > 100)) ||
      (input.expected_amount !== undefined && (typeof input.expected_amount !== 'string' || !/^(0|[1-9]\d{0,12})$/.test(input.expected_amount) || Number(input.expected_amount) > MAX_PAYMENT_AMOUNT)) ||
      (input.daily_rate !== undefined && (typeof input.daily_rate !== 'string' || !/^[1-9]\d{0,8}$/.test(input.daily_rate))) ||
      typeof input.note !== 'string' || input.note.trim().length > 2000) throw new ContractRenewalError('Kiểm tra xe, ngày trả mới và chi phí gia hạn.');
  const outsideAmount = input.outside_amount === undefined ? 0 : Number(input.outside_amount);
  if (outsideAmount > 0 && (typeof input.outside_name !== 'string' || !input.outside_name.trim())) throw new ContractRenewalError('Nhập tên phí thu thêm (thu ngoài).');
  if (Number(input.amount) + outsideAmount > MAX_PAYMENT_AMOUNT) throw new ContractRenewalError('Tổng chi phí gia hạn và phí thu thêm vượt giới hạn.');
  if(input.occurred_at!==undefined&&(typeof input.occurred_at!=='string'||!validRenewalTime(input.occurred_at)))throw new ContractRenewalError('Nhập ngày giờ bắt đầu gia hạn hợp lệ.');
  if (input.effective_at !== undefined && (input.occurred_at !== undefined || typeof input.effective_at !== 'string' || !validRenewalTime(input.effective_at)))
    throw new ContractRenewalError('Nhập ngày giờ bắt đầu gia hạn hợp lệ.');
  const returnAt = new Date(`${input.return_at}:00+07:00`);
  if (!Number.isFinite(returnAt.getTime()) || new Date(returnAt.getTime() + 7 * 3_600_000).toISOString().slice(0, 16) !== input.return_at) throw new ContractRenewalError('Ngày trả mới không hợp lệ.');
  const result: RenewalInput = { item_id: Number(input.item_id), item_revision: input.item_revision, order_revision: input.order_revision, return_at: input.return_at, amount: input.amount, note: input.note.trim(),...(input.occurred_at?{occurred_at:input.occurred_at as string}:{}),
    ...(typeof input.effective_at === 'string' ? { effective_at: input.effective_at } : {}),
    ...(outsideAmount > 0 ? { outside_amount: String(outsideAmount), outside_name: String(input.outside_name).trim() } : {}),
    ...(input.expected_amount === undefined ? {} : { expected_amount: input.expected_amount }),
    ...(input.daily_rate === undefined ? {} : { daily_rate: input.daily_rate }) };
  if (input.source_staff_id !== undefined) {
    if (!Number.isSafeInteger(input.source_staff_id) || Number(input.source_staff_id)<0) throw new ContractRenewalError('Chọn nguồn khách hợp lệ.');
    result.source_staff_id = Number(input.source_staff_id);
  }
  if (input.request_id !== undefined) {
    if (typeof input.request_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.request_id)) throw new ContractRenewalError('Mã lần gia hạn không hợp lệ.');
    result.request_id = input.request_id.toLowerCase();
  }
  if (input.receipt !== undefined) {
    const receipt = input.receipt as Record<string, unknown>;
    if (!result.request_id || !receipt || typeof receipt !== 'object' || Array.isArray(receipt) || Object.keys(receipt).some(key => !['method','account_id','paid_at'].includes(key))) throw new ContractRenewalError('Khoản thu gia hạn không hợp lệ.');
    if (Number(result.amount) === 0 && outsideAmount === 0) throw new ContractRenewalError('Chưa có khoản thu để ghi phiếu.');
    if (outsideAmount > 0 && receipt.method === 'company_transfer') throw new ContractRenewalError('Phí thu thêm (thu ngoài) không ghi vào tài khoản công ty. Chọn tiền mặt hoặc chuyển khoản cá nhân.');
    try {
      // A zero contract fee still needs a valid receipt when only the outside fee is collected.
      const parsed = parseContractPayment({...receipt,request_id:result.request_id,revision:result.order_revision,amount:Number(result.amount) > 0 ? result.amount : '1',note:result.note || 'Gia hạn'},{allowFutureTime:true});
      result.receipt = {method:parsed.method,account_id:parsed.account_id,paid_at:parsed.paid_at};
    } catch (error) { if (error instanceof ContractPaymentError) throw new ContractRenewalError(error.message,error.status); throw error; }
  }
  return result;
}

// Caller owns BEGIN/COMMIT. Return date, renewal fee, contract total and the version record change together.
export async function recordContractRenewal(client: Database, orderId: number, actorId: number, input: RenewalInput): Promise<RenewalResult> {
  if (!Number.isSafeInteger(orderId) || orderId <= 0 || !Number.isSafeInteger(actorId) || actorId <= 0) throw new ContractRenewalError('Hợp đồng hoặc người thực hiện không hợp lệ.');
  await client.query("SET LOCAL lock_timeout = '5s'");
  await client.query("SET LOCAL statement_timeout = '15s'");
  const locked = await client.query(`SELECT d.id,d.vehicle_id,d.rent_at,d.return_at,d.completed_at,d.xmin::text AS item_revision,
      o.total,o.pid,o.order_status,o.store_id,to_jsonb(o)->>'customer_source' AS customer_source,o.draft_payload,o.xmin::text AS order_revision,
      COALESCE(NULLIF(o.contract_number,''),o.draft_reference,'#'||o.id::text) AS code,v.name AS vehicle_name,v.license
    FROM himoto.order_vehicle_details d JOIN himoto.orders o ON o.id=d.order_id LEFT JOIN ${contractVehicleReadSource()} v ON v.id=d.vehicle_id
    WHERE d.id=$1 AND d.order_id=$2 AND d.deleted_at IS NULL AND (d.completed_at IS NULL OR $3::boolean OR o.order_status='bad_debt') AND o.deleted_at IS NULL
    FOR UPDATE OF d,o`, [input.item_id, orderId,Boolean(input.occurred_at)]);
  const item = locked.rows[0];
  if (!item) throw new ContractRenewalError('Xe đã trả, đã xóa hoặc không thuộc hợp đồng này.', 404);
  if (item.draft_payload?.management_composer?.lifecycle?.hold_completion) throw new ContractRenewalError('Hợp đồng đã hoàn thành sau bảo lưu; không gia hạn hoặc phát sinh lại khoản phải thu.',409);
  if (item.draft_payload?.management_composer?.lifecycle?.bad_debt_closure||item.draft_payload?.management_composer?.lifecycle?.payment_closure) throw new ContractRenewalError('Hợp đồng nợ xấu đã đóng; chỉ tiếp tục theo dõi và thu công nợ.',409);
  if (item.draft_payload?.management_composer?.installment_plan) throw new ContractRenewalError('Thuê sở hữu đóng tiền theo lịch đã lập. Không cộng kỳ đóng tiền thành phí gia hạn.', 409);
  const historical=Boolean(item.completed_at&&input.occurred_at);
  const returnedBadDebt=Boolean(item.completed_at&&item.order_status==='bad_debt');
  if (!RENEWAL_STATUSES.includes(String(item.order_status))&&!(historical&&['completed','wait_payment','bad_debt'].includes(String(item.order_status)))) throw new ContractRenewalError('Chỉ gia hạn hợp đồng đang thuê hoặc nhập bổ sung đúng lịch sử của xe đã trả.', 409);
  // Recording a late renewal can happen after its new scheduled return date.
  // Renewal dates can differ from the rental bounds and current time.
  const renewalTime = input.occurred_at ?? input.effective_at;
  if (renewalTime && !validRenewalTime(renewalTime)) throw new ContractRenewalError('Nhập ngày giờ bắt đầu gia hạn hợp lệ.');
  const occurred = renewalTime ? `${renewalTime}:00+07:00` : undefined;
  if (item.order_revision !== input.order_revision || item.item_revision !== input.item_revision) throw new ContractRenewalError('Hợp đồng vừa được cập nhật. Đóng và mở lại Gia hạn để xem số liệu mới.', 409);
  const beforeReturn = iso(item.return_at);
  const newReturn = `${input.return_at}:00+07:00`;
  if (beforeReturn && new Date(newReturn).getTime() <= new Date(beforeReturn).getTime()) throw new ContractRenewalError('Ngày trả mới phải sau ngày hẹn trả hiện tại.', 409);
  const amount = Number(input.amount);
  const beforeTotal = item.total == null || item.total === '' ? null : Number(item.total);
  if (amount && (beforeTotal === null || !Number.isSafeInteger(beforeTotal) || beforeTotal + amount > MAX_PAYMENT_AMOUNT)) throw new ContractRenewalError('Tiền hợp đồng hiện tại chưa hợp lệ để cộng chi phí gia hạn.', 409);

  const payload = item.draft_payload && typeof item.draft_payload === 'object' && !Array.isArray(item.draft_payload) ? structuredClone(item.draft_payload) as Record<string, unknown> : {};
  const composer = payload.management_composer && typeof payload.management_composer === 'object' && !Array.isArray(payload.management_composer)
    ? payload.management_composer as Record<string, unknown> : {};
  const versions = Array.isArray(composer.versions) ? composer.versions as RenewalVersion[] : [];
  const overdueMinutes = beforeReturn ? Math.max(0, Math.floor(((occurred?new Date(occurred).getTime():Date.now()) - new Date(beforeReturn).getTime()) / 60_000)) : 0;
  const total = beforeTotal === null ? null : beforeTotal + amount;
  const paid = await rentalPaid(client, orderId, item.pid);
  const expected = input.expected_amount === undefined ? null : Number(input.expected_amount);
  const mismatch = expected !== null && amount !== expected;
  const warning = renewalFeeWarning(amount,expected)||(mismatch
    ? `Cảnh báo: chi phí gia hạn ${amount.toLocaleString('vi-VN')} đ khác gợi ý theo hợp đồng ${expected.toLocaleString('vi-VN')} đ.`
    : undefined);
  // Receipt/event time is separate from the rental period's before_return_at.
  const recordedAt = new Date().toISOString();
  const effectiveTime = renewalTime || input.receipt?.paid_at;
  const voucherAt = effectiveTime ? `${effectiveTime}:00+07:00` : recordedAt;
  const sources = await renewalRevenueSources(client,item,input.source_staff_id!==undefined);
  const source = input.source_staff_id===undefined ? sources.selected : sources.options.find(person=>person.id===input.source_staff_id);
  if (!source) throw new ContractRenewalError('Nguồn khách đã chọn không còn khả dụng. Mở lại màn gia hạn để chọn.',409);
  const savedDailyRate = input.daily_rate === undefined ? null : Number(input.daily_rate);
  if (savedDailyRate !== null) {
    const rateRow = (await client.query(`SELECT ${dailyPriceSql()} AS rate FROM himoto.order_vehicle_details d JOIN himoto.orders o ON o.id=d.order_id WHERE d.id=$1 AND o.id=$2`, [input.item_id, orderId])).rows[0];
    const beforeDailyRate = rateRow?.rate == null ? null : Number(rateRow.rate);
    if (beforeDailyRate !== savedDailyRate) await recordOverdueRateReview(client, orderId, actorId, beforeDailyRate, savedDailyRate);
  }
  const version: RenewalVersion = { version: await nextContractRenewalVersion(client,orderId,versions), kind: 'renewal', created_at: voucherAt, actor_id: actorId,
    recorded_at: recordedAt, revenue_source:{id:source.id,name:source.name},
    ...(occurred?{occurred_at:occurred}:{}),
    item_id: input.item_id, vehicle_id: Number(item.vehicle_id), vehicle_name: String(item.vehicle_name || ''), license: String(item.license || ''),
    rent_at: iso(item.rent_at), before_return_at: beforeReturn, return_at: newReturn, overdue_minutes: overdueMinutes,
    amount, before_total: beforeTotal, total, paid, note: input.note,
    ...(input.outside_amount ? { outside_amount: Number(input.outside_amount), outside_name: input.outside_name } : {}),
    ...(expected === null ? {} : { expected_amount: expected, amount_mismatch: mismatch, ...(warning ? { warning } : {}) }),
    ...(savedDailyRate === null ? {} : { daily_rate: savedDailyRate }) };
  const priorDailyRates = composer.renewal_daily_rates && typeof composer.renewal_daily_rates === 'object' && !Array.isArray(composer.renewal_daily_rates)
    ? composer.renewal_daily_rates as Record<string, number> : {};
  if (savedDailyRate !== null && payload.overdue_daily_rate_review && typeof payload.overdue_daily_rate_review === 'object' && !Array.isArray(payload.overdue_daily_rate_review)) {
    delete (payload.overdue_daily_rate_review as Record<string, unknown>)[String(input.item_id)];
  }
  payload.management_composer = {
    ...composer,
    versions: [...versions, version],
    ...(savedDailyRate === null ? {} : { renewal_daily_rates: { ...priorDailyRates, [String(input.item_id)]: savedDailyRate } }),
  };

  await extendContractVehicleLine(client, orderId, input.item_id, input.item_revision, newReturn, amount,historical&&!returnedBadDebt?occurred:undefined);
  await client.query(`UPDATE himoto.orders SET
      total=CASE WHEN $2::bigint=0 THEN total ELSE (total::numeric+$2)::text END,
      return_at=CASE WHEN return_at IS NULL THEN NULL ELSE GREATEST(return_at,
        (SELECT max(d.return_at) FROM himoto.order_vehicle_details d WHERE d.order_id=$1 AND d.deleted_at IS NULL)) END,
      order_status=CASE WHEN $4::boolean AND order_status='completed' AND total::numeric+$2>$5::numeric THEN 'wait_payment' ELSE order_status END,
      draft_payload=$3::json,updated_at=now() WHERE id=$1`, [orderId, amount, JSON.stringify(payload),historical,paid]);
  return { order_id: orderId, code: String(item.code), version: version.version, return_at: newReturn, total_amount: total, amount };
}
