import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  findPaymentAccount, paymentAccountMatchesMethod, paymentAccounts, MAX_PAYMENT_AMOUNT, PAYMENT_METHODS, vietnamPaymentTime, type PaymentContext, type PaymentMethod,
} from '@/lib/management/contract-payments';
import { hasPermission, canRecordContractPayment, type PermissionAccount } from '@/lib/management/permissions';
import { isDepositRefundRequestId, type DepositRefundRequest, type DepositRefundState } from '@/lib/management/deposit-refunds';
import type { DataAccess } from './access-context';
import { VEHICLE_ORDER_SQL } from './contract-classification';
import { ContractPaymentError, parseContractPayment, readPaymentContext, recordContractPayment } from './contract-payments';
import { lockShiftClose } from './shift-close-lock';
import { depositDifference } from '@/lib/management/deposit-review';

type Database = Pick<PoolClient, 'query'>;
type Actor = Pick<DataAccess, 'id' | 'role' | 'access_role' | 'role_slug' | 'permissions' | 'store_id' | 'store_kind' | 'scope_all'>;
type Order = { id: number; item_id: number; store_id: number };
type Voucher = DepositRefundState['vouchers'][number] & { item_id: number | null };
const TABLE = 'himoto.management_deposit_refund_requests';
export const DEPOSIT_REFUND_APPROVAL_RETIRED = 'Đã bỏ bước duyệt hoàn cọc. Vào hồ sơ trả xe để ghi phiếu trực tiếp.';
const requestSelect = `SELECT r.id,r.order_id,r.item_id,r.store_id,r.created_by,r.request_hash,
  COALESCE(NULLIF(o.contract_number,''),o.draft_reference,'#'||r.order_id::text) AS code,
  COALESCE(s.store_name,'') AS store,COALESCE(author.name,'') AS actor,COALESCE(reviewer.name,'') AS reviewer,
  r.status,r.amount,r.method,r.account_id,r.account_label,to_char(r.paid_at,'YYYY-MM-DD"T"HH24:MI') AS paid_at,
  r.reason,r.review_reason,r.review_note,r.replaces_id,r.transaction_id,to_jsonb(r)->'payment_parts' AS payment_parts
  FROM ${TABLE} r LEFT JOIN himoto.orders o ON o.id=r.order_id
  LEFT JOIN himoto.stores s ON s.id=r.store_id
  LEFT JOIN himoto.users author ON author.id=r.created_by LEFT JOIN himoto.users reviewer ON reviewer.id=r.reviewed_by`;

const canSubmit = (actor: Actor, storeId: number) => hasPermission(actor, 'contracts.return') &&
  (actor.scope_all || actor.store_id === storeId);
const canReview = (actor: Actor, storeId: number) => canRecordContractPayment(actor) &&
  (actor.scope_all || actor.store_id === storeId);
const fail = (message: string, status = 409): never => { throw new ContractPaymentError(message, status); };

export function refundRequestId(value: unknown) {
  if (!isDepositRefundRequestId(value)) {
    throw new ContractPaymentError('Mã yêu cầu hoàn cọc chưa hợp lệ.');
  }
  return value.toLowerCase();
}

export function refundItemId(value: unknown) {
  const id = Number(value);
  if (!/^[1-9]\d{0,14}$/.test(String(value)) || !Number.isSafeInteger(id)) {
    throw new ContractPaymentError('Chọn đúng lượt trả xe để bổ sung hoàn cọc.');
  }
  return id;
}

async function returnedOrder(db: Database, actor: Actor, itemId: number, lock = false, orderId?: number): Promise<Order> {
  const { rows } = await db.query(`SELECT o.id,o.store_id,d.id AS item_id
    FROM himoto.orders o JOIN himoto.order_vehicle_details d ON d.order_id=o.id
    WHERE d.id=$1 AND d.completed_at IS NOT NULL AND d.deleted_at IS NULL
      AND o.deleted_at IS NULL AND ${VEHICLE_ORDER_SQL}
      ${orderId === undefined ? '' : 'AND o.id=$2'}
    ${lock ? 'FOR UPDATE OF o' : ''}`, orderId === undefined ? [itemId] : [itemId, orderId]);
  const row = rows[0];
  if (!row || !(canSubmit(actor, Number(row.store_id)) || canReview(actor, Number(row.store_id)))) {
    return fail('Không tìm thấy lượt trả xe trong cơ sở được phép xử lý hoàn cọc.', 404);
  }
  return { id: Number(row.id), item_id: Number(row.item_id), store_id: Number(row.store_id) };
}

function mapRequest(row: Record<string, unknown>): DepositRefundRequest {
  return {
    id: String(row.id), order_id: Number(row.order_id), item_id: Number(row.item_id), code: String(row.code), store: String(row.store),
    actor_id: Number(row.created_by), actor: String(row.actor), reviewer: String(row.reviewer),
    status: (row.status === 'retired' || row.status === 'pending' ? 'rejected' : row.status) as DepositRefundRequest['status'],
    amount: Number(row.amount), method: row.method as PaymentMethod, account_label: String(row.account_label),
    paid_at: String(row.paid_at), reason: String(row.reason), review_reason: String(row.review_reason),
    review_note: String(row.review_note || ''), replaces_id: row.replaces_id == null ? null : Number(row.replaces_id),
    transaction_id: row.transaction_id == null ? null : Number(row.transaction_id),
    ...(Array.isArray(row.payment_parts)?{payment_parts:row.payment_parts}:{}),
  };
}

async function findRequest(db: Database, id: string) {
  return (await db.query(`${requestSelect} WHERE r.id=$1`, [id])).rows[0];
}

async function vouchers(db: Database, orderId: number): Promise<Voucher[]> {
  const { rows } = await db.query(`SELECT t.id,t.xmin::text AS revision,t.value AS amount,t.created_at AS paid_at,t.order_item_id,COALESCE(t.cash_id,t.bank_id) AS account_id,
    CASE WHEN t.cash_id IS NOT NULL OR t.payment_method=1 THEN 'Tiền mặt'
      WHEN t.bank_owner_type='company' THEN 'CK tài khoản công ty'
      WHEN t.bank_id IS NOT NULL OR t.payment_method=2 THEN 'Chuyển khoản' ELSE 'Chưa xác định' END AS method,
    COALESCE(c.name,b.bank_name || ' · ' || b.owner_name,'') AS account
    FROM himoto.transactions t LEFT JOIN himoto.cash c ON c.id=t.cash_id LEFT JOIN himoto.banks b ON b.id=t.bank_id
    WHERE t.order_id=$1 AND t.type='out' AND t.status='approved' AND (t.name='order:deposit_refund' OR t.name LIKE 'order:complete:%')
    ORDER BY t.created_at DESC,t.id DESC`, [orderId]);
  return rows.map(row => ({
    id: Number(row.id), revision: String(row.revision), amount: Number(row.amount),
    paid_at: new Date(row.paid_at).toISOString(), method: row.method, account: row.account,
    ...(row.account_id==null?{}:{account_id:Number(row.account_id)}),
    item_id: row.order_item_id == null ? null : Number(row.order_item_id),
  }));
}
const voucherSnapshot = (existing: Voucher[]) => JSON.stringify(existing.map(voucher => [voucher.id, voucher.revision]));

function eligibility(context: PaymentContext) {
  if (context.status !== 'completed' || !context.all_returned) return 'Cần trả đủ xe và hoàn thành hợp đồng trước khi bổ sung hoàn cọc.';
  if (context.remaining !== 0) return 'Cần đối chiếu công nợ hợp đồng trước khi bổ sung hoàn cọc.';
  return '';
}

export async function readDepositRefundState(db: Database, actor: Actor, itemId: number, orderId?: number): Promise<DepositRefundState> {
  const order = await returnedOrder(db, actor, itemId, false, orderId);
  const context = await readPaymentContext(db, order.id, { page: 1, size: 0 });
  const existing = await vouchers(db, order.id);
  const emptyReason = !existing.length && !context.deposit_held
    ? !context.deposit_paid && (context.deposit_remaining ?? 0) > 0
      ? 'Chưa có phiếu thu cọc để đối chiếu. Kiểm tra chứng từ thu cọc trước khi bổ sung phiếu hoàn.'
      : 'Hợp đồng không còn tiền cọc để bổ sung.'
    : '';
  const { rows } = await db.query(`${requestSelect} WHERE r.order_id=$1 AND r.store_id=$2
    ORDER BY r.created_at DESC,r.id DESC LIMIT 12`, [order.id, order.store_id]);
  return {
    code: context.code, held: context.deposit_held, can_submit: canSubmit(actor, order.store_id),
    can_send_telegram: hasPermission(actor, 'contracts.return'),
    blocked_reason: eligibility(context) || emptyReason,
    review_reason: depositDifference(context.deposit_amount,context.deposit_paid),
    accounts: PAYMENT_METHODS.flatMap(({value: method}) => paymentAccounts(context, method).map(account => ({
      id: account.id, method, label: account.label,
    }))),
    vouchers: existing, requests: rows.map(mapRequest),
  };
}

export function closedDepositRefundQueue(actor: PermissionAccount) {
  if (!canRecordContractPayment(actor)) return fail('Tài khoản chưa có quyền xem danh sách yêu cầu hoàn cọc cũ.', 403);
  return { rows: [], has_more: false };
}

export async function readDepositRefundEvidence(db: Database, actor: Actor, id: string): Promise<Buffer> {
  const row = (await db.query(`SELECT store_id,evidence FROM ${TABLE} WHERE id=$1`, [id])).rows[0];
  if (!row || !(canSubmit(actor, Number(row.store_id)) || canReview(actor, Number(row.store_id)))) {
    return fail('Không tìm thấy ảnh chứng từ trong phạm vi tài khoản.', 404);
  }
  return row.evidence;
}

function paymentFor(context: PaymentContext, input: { id: string; amount: string; method: unknown; account_id: number; paid_at: string; reason: string }) {
  return parseContractPayment({
    request_id: input.id, revision: context.revision, amount: input.amount, method: input.method,
    account_id: input.account_id, paid_at: input.paid_at, note: input.reason, purpose: 'deposit_refund',
  });
}

export async function readDepositRefundRequest(db: Database, actor: Actor, id: string): Promise<DepositRefundRequest | null> {
  const row = await findRequest(db, id);
  if (!row || !(canSubmit(actor, Number(row.store_id)) || canReview(actor, Number(row.store_id)))) return null;
  return mapRequest(row);
}

function validateRefundAmount(context: PaymentContext, amount: number, previous?: Voucher) {
  if (amount > MAX_PAYMENT_AMOUNT || amount > context.deposit_held + (previous?.amount ?? 0)) {
    return fail('Số tiền hoàn vượt số cọc còn giữ sau khi đối chiếu phiếu hiện tại.');
  }
}

function refundAccountLabel(context: PaymentContext, payment: ReturnType<typeof paymentFor>) {
  const account = findPaymentAccount(context, payment.method, payment.account_id);
  if (!account || !paymentAccountMatchesMethod(account, payment.method)) {
    return fail('Chọn đúng két hoặc tài khoản chi đang hoạt động của cơ sở.');
  }
  return account.label;
}

async function postRefund(db: Database, order: Order, actor: Actor, payments: ReturnType<typeof paymentFor>[], previous?: Voucher) {
  const dates = new Set(payments.map(payment=>payment.paid_at.slice(0,10)));
  if (previous) dates.add(vietnamPaymentTime(new Date(previous.paid_at)).slice(0, 10));
  for (const day of [...dates].sort()) await lockShiftClose(db, order.store_id, day);
  const unresolved = await db.query(`SELECT 1 FROM himoto.management_contract_notifications
    WHERE order_id=$1 AND event_type='return' AND COALESCE(retraction->>'state','')<>'done'
      AND (status IN ('pending','sending','unknown') OR status='failed' AND jsonb_array_length(COALESCE(message_ids,'[]'::jsonb))>0
        OR retraction->>'state' IN ('pending','processing','failed'))
    LIMIT 1`, [order.id]);
  if (unresolved.rowCount) return fail('Hồ sơ trả xe đang gửi hoặc cần đối chiếu Telegram. Hoàn tất lượt đó rồi ghi nhận phiếu.');
  if (previous) {
    const stopped = await db.query(`UPDATE himoto.transactions SET status='cancelled',updated_at=now()
      WHERE id=$1 AND order_id=$2 AND status='approved' AND xmin::text=$3`, [previous.id, order.id, previous.revision]);
    if (!stopped.rowCount) return fail('Phiếu chi gốc đã thay đổi. Tải lại để đối chiếu.');
  }
  const linked = previous && (await db.query(`SELECT s->'item_ids' AS ids FROM himoto.orders o
    CROSS JOIN LATERAL jsonb_array_elements(CASE
      WHEN jsonb_typeof(o.draft_payload::jsonb #> '{management_composer,return_settlements}')='array'
      THEN o.draft_payload::jsonb #> '{management_composer,return_settlements}' ELSE '[]'::jsonb END) WITH ORDINALITY a(s,n)
    WHERE o.id=$1 AND (s->>'refund_transaction_id'=$2::text OR s->'refund_transaction_ids' @> jsonb_build_array($2::bigint)) ORDER BY n DESC LIMIT 1`, [order.id, String(previous.id)])).rows[0]?.ids;
  const itemId = previous?.item_id ?? (Array.isArray(linked) && linked.length ? Number(linked[0]) : order.item_id);
  const transactionIds: number[] = [];
  let revision=payments[0].revision;
  for(const payment of payments){
    const saved=await recordContractPayment(db,order.id,actor.id,{...payment,revision,note:`Bổ sung hoàn cọc · ${payment.note}`},{page:1,size:0});
    transactionIds.push(saved.transaction_id);
    revision=saved.context.revision;
  }
  await db.query('UPDATE himoto.transactions SET order_item_id=$2 WHERE id=ANY($1::bigint[])', [transactionIds, itemId]);
  if(linked)await db.query(`UPDATE himoto.orders SET draft_payload=jsonb_set(draft_payload::jsonb,'{management_composer,return_settlements}',
    (SELECT jsonb_agg(CASE WHEN entry->>'refund_transaction_id'=$2::text OR entry->'refund_transaction_ids' @> jsonb_build_array($2::bigint)
      THEN entry || jsonb_build_object('refund_transaction_id',CASE WHEN entry->>'refund_transaction_id'=$2::text THEN to_jsonb($3::bigint) ELSE entry->'refund_transaction_id' END,
        'refund_transaction_ids',COALESCE((SELECT jsonb_agg(value) FROM jsonb_array_elements(COALESCE(entry->'refund_transaction_ids','[]'::jsonb)) WHERE value<>to_jsonb($2::bigint)),'[]'::jsonb)||$4::jsonb)
      ELSE entry END ORDER BY position)
    FROM jsonb_array_elements(draft_payload::jsonb #> '{management_composer,return_settlements}') WITH ORDINALITY AS s(entry,position)))::json
    WHERE id=$1`,[order.id,previous!.id,transactionIds[0],JSON.stringify(transactionIds)]);
  return transactionIds;
}

export type DepositRefundSubmission = {
  id: string;
  item_id: number;
  amount: string;
  method: unknown;
  account_id: number;
  paid_at: string;
  reason: string;
  evidence: Buffer;
  replaces_id: number | null;
  replaces_revision: string | null;
  transfer_part?: { amount: string; method: 'transfer' | 'company_transfer'; account_id: number; paid_at:string };
};

export async function submitDepositRefund(db: Database, actor: Actor, input: DepositRefundSubmission, orderId?: number) {
  const order = await returnedOrder(db, actor, input.item_id, true, orderId);
  if (!canSubmit(actor, order.store_id)) return fail('Tài khoản chưa có quyền bổ sung hoàn cọc ở cơ sở này.', 403);
  const { evidence, ...fields } = input;
  const hash = createHash('sha256').update(JSON.stringify({ actor: actor.id, ...fields })).update(evidence).digest('hex');
  const replay = await findRequest(db, input.id);
  if (replay) {
    if (replay.request_hash !== hash) return fail('Mã yêu cầu đã dùng cho nội dung khác. Tải lại hồ sơ để đối chiếu.');
    return mapRequest(replay);
  }
  const context = await readPaymentContext(db, order.id, { page: 1, size: 0 });
  const blocked = eligibility(context);
  if (blocked) return fail(blocked);
  const payment = paymentFor(context, input);
  const payments=[payment];
  if(input.transfer_part){
    if(payment.method!=='cash'||!['transfer','company_transfer'].includes(input.transfer_part.method))return fail('Chọn một phần tiền mặt và một phần chuyển khoản.',400);
    payments.push(paymentFor(context,{...input.transfer_part,id:randomUUID(),reason:input.reason}));
  }
  const existing = await vouchers(db, order.id);
  const previous = existing.find(row => row.id === input.replaces_id);
  if (input.replaces_id !== null && (!previous || previous.revision !== input.replaces_revision)) {
    return fail('Phiếu chi cần sửa đã thay đổi. Tải lại để đối chiếu trước khi gửi yêu cầu.');
  }
  const total=payments.reduce((sum,part)=>sum+Number(part.amount),0);
  validateRefundAmount(context,total,previous);
  const labels=payments.map(part=>refundAccountLabel(context,part));
  const transactionIds=await postRefund(db,order,actor,payments,previous);
  const split=payments.length>1;
  await db.query(`INSERT INTO ${TABLE} (id,order_id,item_id,store_id,created_by,request_hash,amount,method,
    account_id,account_label,paid_at,reason,evidence,replaces_id,replaces_revision,refund_snapshot,review_reason,status,transaction_id${split?',payment_parts':''})
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamp,$12,$13,$14,$15,$16,'','posted',$17${split?',$18::jsonb':''})`, [
    input.id, order.id, order.item_id, order.store_id, actor.id, hash, total, payment.method,
    payment.account_id, labels.join(' · '), payment.paid_at, input.reason, evidence, input.replaces_id, input.replaces_revision,
    voucherSnapshot(existing), transactionIds[0],
    ...(split?[JSON.stringify(payments.map((part,index)=>({transaction_id:transactionIds[index],amount:Number(part.amount),method:part.method,account_label:labels[index],paid_at:part.paid_at})))]:[]),
  ]);
  return mapRequest(await findRequest(db, input.id));
}
