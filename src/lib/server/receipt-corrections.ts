import 'server-only';
import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {canEditIssuedContract} from '@/lib/management/contract-profile';
import {canAdjustIssuedRentalWindow,hasPermission,isAdminAccount,type PermissionAccount} from '@/lib/management/permissions';
import {findPaymentAccount,type PaymentContext} from '@/lib/management/contract-payments';
import type {ReceiptCorrectionInput,ReceiptCorrectionState,ReceiptReclassificationInput,ReceiptSplit} from '@/lib/management/receipt-corrections';
import {VEHICLE_ORDER_SQL} from './contract-classification';
import {depositReceiptSql} from './contract-deposits';
import {ContractPaymentError,readPaymentContext} from './contract-payments';
import {pendingReturnRefund} from '@/lib/management/return-refunds';
import {depositDifference} from '@/lib/management/deposit-review';
type DB=Pick<PoolClient,'query'>;
const eligible=`t.status='approved' AND t.type IN ('in','addon') AND t.payment_method IS DISTINCT FROM 4 AND (${depositReceiptSql()} OR t.name IN ('order:rental_fees','order:payment')) AND NOT EXISTS(SELECT 1 FROM himoto.management_contract_payments p WHERE p.transaction_id=t.id AND p.renewal_payload IS NOT NULL)`;
const money=(v:unknown)=>typeof v==='string'&&/^(0|[1-9]\d{0,12})$/.test(v);
const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const revisionPattern = /^\d{1,20}$/;
function allowed(user:PermissionAccount){if(!canEditIssuedContract(user)&&!hasPermission(user,'finance.write'))throw new ContractPaymentError('Tài khoản chưa có quyền sửa hợp đồng hoặc khoản thu.',403);}
export function parseReceiptCorrection(body:unknown):ReceiptCorrectionInput {
 if(!body||typeof body!=='object'||Array.isArray(body))throw new ContractPaymentError('Thông tin sửa khoản thu không hợp lệ.');
 const v=body as ReceiptCorrectionInput;
 if(Object.keys(v).some(k=>!['request_id','revision','deposit_amount','confirmed_deposit_paid','reason','receipts'].includes(k))||typeof v.request_id!=='string'||!requestIdPattern.test(v.request_id)||typeof v.revision!=='string'||!revisionPattern.test(v.revision)||!money(v.deposit_amount)||typeof v.reason!=='string'||!v.reason.trim()||v.reason.trim().length>500||!Array.isArray(v.receipts))throw new ContractPaymentError('Kiểm tra số tiền cọc, phiên bản hợp đồng và lý do sửa.');
 if(v.confirmed_deposit_paid!==undefined&&!money(v.confirmed_deposit_paid))throw new ContractPaymentError('Số cọc thực thu đã xác nhận không hợp lệ.');
 const ids=new Set<number>();
 for(const r of v.receipts){
  if(!r||typeof r!=='object'||Object.keys(r).some(k=>!['id','revision','deposit','paid_at','parts'].includes(k))||!Number.isSafeInteger(r.id)||r.id<=0||ids.has(r.id)||typeof r.revision!=='string'||!/^\d{1,20}$/.test(r.revision)||typeof r.deposit!=='boolean'||typeof r.paid_at!=='string'||!Array.isArray(r.parts)||!r.parts.length)throw new ContractPaymentError('Danh sách phiếu cần sửa không hợp lệ.');
  ids.add(r.id);let sum=0;
  for(const p of r.parts){if(!p||typeof p!=='object'||Object.keys(p).some(k=>!['amount','method','account_id'].includes(k))||!money(p.amount)||!['cash','transfer','company_transfer'].includes(p.method)||!Number.isSafeInteger(p.account_id)||p.account_id<0)throw new ContractPaymentError(`Phiếu #${r.id}: số tiền hoặc hình thức nhận không hợp lệ.`);sum+=Number(p.amount);}
  if(sum>9999999999999)throw new ContractPaymentError('Tổng khoản thu vượt giới hạn.');
 }
 return {...v,request_id:v.request_id.toLowerCase(),reason:v.reason.trim()};
}
async function order(db:DB,id:number,user:PermissionAccount,lock=false){
 allowed(user);if(!Number.isSafeInteger(id)||id<=0)throw new ContractPaymentError('Mã hợp đồng không hợp lệ.');
 const o=(await db.query(`SELECT o.*,o.xmin::text AS revision,(${VEHICLE_ORDER_SQL}) AS vehicle_order FROM himoto.orders o WHERE o.id=$1 AND o.deleted_at IS NULL${lock?' FOR UPDATE':''}`,[id])).rows[0];
 if(!o)throw new ContractPaymentError('Không tìm thấy hợp đồng trong cơ sở được phân quyền.',404);
 if(o.order_status==='draft')throw new ContractPaymentError('Hợp đồng nháp cần sửa trong form lập hợp đồng.',409);
 return o;
}
function canReclassify(user: PermissionAccount, storeId: number) {
 return hasPermission(user, 'contracts.read') && (user.scope_all === true || user.store_id === storeId) &&
  (hasPermission(user, 'finance.write') || canAdjustIssuedRentalWindow(user));
}

function supportsReclassification(o: {vehicle_order: boolean; order_status: string; draft_payload?: {
 management_composer?: {installment_plan?: unknown; lifecycle?: Record<string, unknown>};
}}) {
 const composer = o.draft_payload?.management_composer;
 const lifecycle = composer?.lifecycle;
 return o.vehicle_order && ['renting', 'overdue', 'wait_payment', 'completed'].includes(o.order_status) &&
  !composer?.installment_plan && !lifecycle?.active_hold && !lifecycle?.hold_completion &&
  !lifecycle?.payment_closure && !lifecycle?.bad_debt_closure;
}

function returnReceiptIds(settlements: unknown): Set<number> {
 return new Set(Array.isArray(settlements) ? settlements.flatMap(s =>
  Array.isArray(s?.transaction_ids) ? s.transaction_ids.map(Number) : []) : []);
}

async function ensureTelegramIdle(db: DB, id: number) {
 if ((await db.query("SELECT 1 FROM himoto.management_contract_notifications WHERE order_id=$1 AND status IN ('pending','sending','unknown') LIMIT 1", [id])).rowCount) {
  throw new ContractPaymentError('Telegram đang gửi hoặc chưa xác định kết quả. Xử lý lượt gửi trước khi sửa.', 409);
 }
}

export async function readReceiptCorrections(db:DB,id:number,user:PermissionAccount):Promise<ReceiptCorrectionState>{
 const o=await order(db,id,user),context=await readPaymentContext(db,id);
 const rows=(await db.query(`SELECT t.id,t.value,t.store_id,t.xmin::text AS revision FROM himoto.transactions t WHERE t.order_id=$1 AND ${eligible} ORDER BY t.id`,[id])).rows;
 const linked = returnReceiptIds(o.draft_payload?.management_composer?.return_settlements);
 const reclassifiable = canReclassify(user, Number(o.store_id)) && supportsReclassification(o)
  ? rows.filter(r => Number(r.store_id) === Number(o.store_id) && Number(r.value) > 0 && !linked.has(Number(r.id))).map(r => Number(r.id))
  : [];
 return {revision:o.revision,code:context.code,deposit_amount:String(Number(o.first_deposit_amount||0)+Number(o.additional_deposit_amount||0)),accounts:context.accounts,receipts:rows.map(r=>{const h=context.history.find(h=>h.id===Number(r.id))!;return {id:Number(r.id),revision:r.revision,deposit:h.deposit,paid_at:h.paid_at,parts:[{amount:String(h.amount),method:h.payment_method||'cash',account_id:h.account_id||0}]};}),
  other_store_receipt_ids: rows.filter(r => Number(r.store_id) > 0 && Number(r.store_id) !== context.store_id).map(r => Number(r.id)),
  reclassifiable_receipt_ids: reclassifiable, balances: {deposit_held: context.deposit_held, rental_paid: context.paid_amount, remaining: context.remaining}};
}
// Company accounts can be used across branches. Their display branch does not
// identify where payment was collected. Only a local bank or till identifies it.
async function receiptPartStore(db: DB, context: PaymentContext, source: number, original: ReceiptSplit, part: ReceiptSplit) {
 if (!part.account_id) return source;
 const account = findPaymentAccount(context, part.method, part.account_id);
 if (account) return part.method === 'company_transfer' ? source : account.store_id;

 // A transferred contract no longer lists its former branch's private accounts.
 // Allow retaining the exact original account, never picking a different one there.
 if (source !== context.store_id && original.method === part.method && original.account_id === part.account_id &&
     part.method !== 'company_transfer') {
  const cash = part.method === 'cash';
  const retained = await db.query(`SELECT id FROM himoto.${cash ? 'cash' : 'banks'}
   WHERE id=$1 AND store_id=$2 AND lower(status)='active' ${cash ? '' : "AND owner_type IS DISTINCT FROM 'company'"} FOR SHARE`,
   [part.account_id, source]);
  if (retained.rowCount === 1) return source;
 }
 throw new ContractPaymentError('Tài khoản nhận không hoạt động hoặc không đúng hình thức / cơ sở hợp đồng.',409);
}

export async function updateReceiptCorrections(db:DB,id:number,user:PermissionAccount&{id:number},body:unknown){
 const input=parseReceiptCorrection(body);await db.query("SET LOCAL lock_timeout='5s'");await db.query("SET LOCAL statement_timeout='20s'");
 const o=await order(db,id,user,true),payload=structuredClone(o.draft_payload||{}),composer=payload.management_composer||{},history=Array.isArray(composer.receipt_corrections)?composer.receipt_corrections:[];
 const hash=createHash('sha256').update(JSON.stringify({actor:user.id,...input,revision:undefined})).digest('hex'),prior=history.find((h:{request_id:string})=>h.request_id===input.request_id);
 if(prior){if(prior.hash!==hash)throw new ContractPaymentError('Mã lần sửa đã dùng cho nội dung khác.',409);return readReceiptCorrections(db,id,user);}
 if(o.revision!==input.revision)throw new ContractPaymentError('Hợp đồng vừa thay đổi. Đóng rồi mở lại cửa sổ để tải dữ liệu mới.',409);
 if(o.pid==null||!Number.isSafeInteger(Number(o.pid))||Number(o.pid)<0)throw new ContractPaymentError('Tổng đã thu chưa được đối chiếu. Cần xác minh số gốc trước khi sửa.',409);
 const requested=new Map(input.receipts.map(receipt=>[receipt.id,receipt]));
 const rows=(await db.query(`SELECT t.*,t.xmin::text AS revision FROM himoto.transactions t WHERE t.order_id=$1 AND ${eligible} ORDER BY t.id FOR UPDATE OF t`,[id])).rows;
 if(rows.length!==input.receipts.length||rows.some(t=>requested.get(Number(t.id))?.revision!==t.revision))throw new ContractPaymentError('Danh sách phiếu thu vừa thay đổi. Tải lại trước khi sửa.',409);
 await ensureTelegramIdle(db,id);
 for(const r of input.receipts)for(const p of r.parts)if(p.account_id)await db.query(`SELECT id FROM himoto.${p.method==='cash'?'cash':'banks'} WHERE id=$1 FOR SHARE`,[p.account_id]);
 const context=await readPaymentContext(db,id);let delta=0,deposit=context.deposit_paid;const inserted:number[]=[],before:unknown[]=[],after:unknown[]=[];
 for(const t of rows){
  const r=requested.get(Number(t.id))!,old=context.history.find(h=>h.id===r.id)!;
  if(r.deposit!==old.deposit)throw new ContractPaymentError('Phiếu phải giữ đúng loại khoản thu.',409);
  const dateChanged=r.paid_at!==old.paid_at;
  const paidAt=dateChanged?new Date(r.paid_at+':00+07:00'):t.created_at;
  if(dateChanged&&(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(r.paid_at)||!Number.isFinite(paidAt.getTime())||
    new Date(paidAt.getTime()+7*3600000).toISOString().slice(0,16)!==r.paid_at))throw new ContractPaymentError(`Phiếu #${r.id}: ngày giờ thu không hợp lệ.`);
  const amount=r.parts.reduce((n,p)=>n+Number(p.amount),0);delta+=amount-Number(t.value);if(old.deposit)deposit+=amount-Number(t.value);
  const original:ReceiptSplit={amount:String(t.value),method:old.payment_method||'cash',account_id:old.account_id||0};
  if(!dateChanged&&r.parts.length===1&&r.parts[0].amount===original.amount&&r.parts[0].method===original.method&&r.parts[0].account_id===original.account_id)continue;
  const source = Number(t.store_id);
  if (!Number.isSafeInteger(source) || source <= 0 || !Number.isSafeInteger(context.store_id) || context.store_id <= 0) {
   throw new ContractPaymentError(`Phiếu #${r.id}: cần đối chiếu cơ sở thu tiền trước khi sửa.`,409);
  }
  if (source !== context.store_id) {
   if (!isAdminAccount(user) && user.scope_all !== true) {
    throw new ContractPaymentError(`Phiếu #${r.id}: cần quyền sửa ở cả cơ sở thu tiền và cơ sở quản lý hợp đồng.`,403);
   }
   if (r.parts.length > 1 && amount !== Number(t.value)) {
    throw new ContractPaymentError(`Phiếu #${r.id}: khi tách khoản thu khác cơ sở, tổng các khoản phải bằng số tiền trên phiếu gốc.`,409);
   }
  }
  before.push(t);
  const parts = [];
  for(const [index,p] of r.parts.entries()){
   const storeId = await receiptPartStore(db,context,source,original,p);
   const accountId = p.account_id || null;
   const values=[p.amount,p.method==='cash'?null:accountId,p.method==='cash'?accountId:null,p.method==='cash'?1:2,p.method==='cash'?null:p.method==='company_transfer'?'company':'personal'];
   let transactionId = r.id;
   if(index===0){
    const changed=await db.query(`UPDATE himoto.transactions SET value=$1,bank_id=$2,cash_id=$3,payment_method=$4,bank_owner_type=$5,
     created_at=$8,store_id=$9,updated_at=now() WHERE id=$6 AND order_id=$7 RETURNING id`,[...values,t.id,id,paidAt,storeId]);
    if(changed.rowCount!==1)throw new ContractPaymentError('Không đủ quyền sửa phiếu thu.',409);
   } else {
    const result=await db.query(`INSERT INTO himoto.transactions(value,bank_id,cash_id,payment_method,bank_owner_type,order_id,created_at,updated_at,name,type,note,status,user_id,store_id,object_type,object_id,order_item_id)
     VALUES($1,$2,$3,$4,$5,$6,$7,now(),$8,$9,$10,'approved',$11,$12,$13,$14,$15) RETURNING id`,[...values,id,paidAt,t.name,t.type,t.note,user.id,storeId,t.object_type,t.object_id,t.order_item_id]);
    transactionId = Number(result.rows[0].id);
    inserted.push(transactionId);
   }
   parts.push({...p,transaction_id:transactionId,store_id:storeId});
  }
  after.push({...r,parts});
 }
 if(deposit>Number(input.deposit_amount)||deposit<context.deposit_refunded+(context.deposit_offset??0))throw new ContractPaymentError('Cọc đã thu không được vượt cọc hợp đồng hoặc thấp hơn cọc đã hoàn / đã khấu trừ.',409);
 const agreementChanged=Number(input.deposit_amount)!==Number(o.first_deposit_amount||0)+Number(o.additional_deposit_amount||0);
 if((agreementChanged||deposit!==context.deposit_paid)&&deposit<Number(input.deposit_amount)&&input.confirmed_deposit_paid!==String(deposit)){
  throw new ContractPaymentError(`${depositDifference(Number(input.deposit_amount),deposit)} Xác nhận số thực thu hoặc sửa phiếu cọc trước khi lưu.`,409);
 }
 if(!Number.isSafeInteger(Number(o.pid)+delta)||Number(o.pid)+delta<0||Number(o.pid)+delta>9999999999999)throw new ContractPaymentError('Tổng tiền đã thu không hợp lệ.',409);
 if(!before.length&&!agreementChanged)throw new ContractPaymentError('Tiền cọc và khoản thu chưa thay đổi.');
 const last=Array.isArray(composer.return_settlements)?composer.return_settlements.at(-1):undefined;
 const refreshPending=deposit!==context.deposit_paid&&context.all_returned&&last?.refund_deferred===true;
 const audit={request_id:input.request_id,hash,at:new Date().toISOString(),actor_id:user.id,reason:input.reason,
  before_deposit:Number(o.first_deposit_amount||0)+Number(o.additional_deposit_amount||0),after_deposit:Number(input.deposit_amount),
  before_paid:context.deposit_paid,after_paid:deposit,confirmed_deposit_paid:input.confirmed_deposit_paid,
  ...(refreshPending?{before_pending:last.refund_pending_amount}:{}),before,after,inserted_transaction_ids:inserted};
 payload.management_composer={...composer,draft:{...composer.draft,deposit_amount:input.deposit_amount},receipt_corrections:[...history,audit]};
 const result=await db.query(`UPDATE himoto.orders SET first_deposit_amount=CASE WHEN $5 THEN $2 ELSE first_deposit_amount END,
  additional_deposit_amount=CASE WHEN $5 THEN 0 ELSE additional_deposit_amount END,
  pid=pid+$3,draft_payload=$4::json,contract_snapshot=NULL,updated_at=now() WHERE id=$1 RETURNING id`,[id,input.deposit_amount,delta,JSON.stringify(payload),agreementChanged]);
 if(result.rowCount!==1)throw new ContractPaymentError('Không đủ quyền sửa hợp đồng.',409);
 if(refreshPending){
  // Re-read after pid and receipts have both changed. A simultaneous rental
  // correction, an earlier payout or an offset can also change the amount due.
  const current=await readPaymentContext(db,id,{page:1,size:0});
  last.refund_pending_amount=pendingReturnRefund(current.deposit_held,current.rental_refundable??0,current.remaining);
  const saved=await db.query('UPDATE himoto.orders SET draft_payload=$2::json WHERE id=$1',[id,JSON.stringify(payload)]);
  if(saved.rowCount!==1)throw new ContractPaymentError('Không cập nhật được số tiền chờ hoàn.',409);
 }
 return readReceiptCorrections(db,id,user);
}

export function parseReceiptReclassification(body: unknown): ReceiptReclassificationInput {
 if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ContractPaymentError('Thông tin đổi loại phiếu không hợp lệ.');
 const input = body as ReceiptReclassificationInput;
 if (Object.keys(input).some(key => !['operation','request_id','revision','receipt_id','receipt_revision','to','reason'].includes(key)) ||
   input.operation !== 'reclassify' || typeof input.request_id !== 'string' || !requestIdPattern.test(input.request_id) ||
   typeof input.revision !== 'string' || !revisionPattern.test(input.revision) ||
   !Number.isSafeInteger(input.receipt_id) || input.receipt_id <= 0 ||
   typeof input.receipt_revision !== 'string' || !revisionPattern.test(input.receipt_revision) ||
   (input.to !== 'deposit' && input.to !== 'rental') || typeof input.reason !== 'string' || !input.reason.trim() || input.reason.trim().length > 500) {
  throw new ContractPaymentError('Kiểm tra phiếu thu, loại phiếu và lý do điều chỉnh.');
 }
 return {...input, request_id: input.request_id.toLowerCase(), reason: input.reason.trim()};
}

export async function reclassifyReceipt(db: DB, id: number, user: PermissionAccount & {id: number}, body: unknown) {
 const input = parseReceiptReclassification(body);
 const requestId = input.request_id;
 const reason = input.reason;
 await db.query("SET LOCAL lock_timeout='5s'");
 await db.query("SET LOCAL statement_timeout='20s'");
 const o = await order(db, id, user, true);
 if (!canReclassify(user, Number(o.store_id))) throw new ContractPaymentError('Tài khoản chưa có quyền đổi loại phiếu tại cơ sở này.', 403);
 const payload = o.draft_payload || {};
 const composer = payload.management_composer || {};
 const history = Array.isArray(composer.receipt_reclassifications) ? composer.receipt_reclassifications : [];
 const hash = createHash('sha256').update(JSON.stringify([user.id, input.receipt_id, input.receipt_revision, input.to, reason])).digest('hex');
 const previous = history.find((entry: {request_id: string; hash: string}) => entry.request_id === requestId);
 if (previous) {
  if (previous.hash !== hash) throw new ContractPaymentError('Mã lần sửa đã dùng cho nội dung khác.', 409);
  return readReceiptCorrections(db, id, user);
 }
 if (o.revision !== input.revision) throw new ContractPaymentError('Hợp đồng vừa thay đổi. Đóng rồi mở lại cửa sổ để tải dữ liệu mới.', 409);
 if (!supportsReclassification(o)) throw new ContractPaymentError('Hồ sơ này cần đối chiếu theo luồng thanh toán riêng.', 409);

 const receipt = (await db.query(`SELECT t.name,t.value,t.xmin::text AS revision,${depositReceiptSql()} AS deposit
  FROM himoto.transactions t WHERE t.id=$1 AND t.order_id=$2 AND t.store_id=$3 AND ${eligible} FOR UPDATE OF t`,
 [input.receipt_id, id, o.store_id])).rows[0];
 if (!receipt || receipt.revision !== input.receipt_revision || returnReceiptIds(composer.return_settlements).has(input.receipt_id)) {
  throw new ContractPaymentError('Phiếu thu vừa thay đổi hoặc cần sửa trong hồ sơ trả xe. Tải lại trước khi thực hiện.', 409);
 }
 const toDeposit = input.to === 'deposit';
 if (receipt.deposit === toDeposit) throw new ContractPaymentError('Phiếu thu đã thuộc loại được chọn.', 409);
 await ensureTelegramIdle(db, id);

 const before = await readPaymentContext(db, id);
 const amount = Number(receipt.value);
 const totalReceived = Number(o.pid);
 const deposit = before.deposit_paid + (toDeposit ? amount : -amount);
 const agreedDeposit = Number(o.first_deposit_amount ?? 0) + Number(o.additional_deposit_amount ?? 0);
 if (!Number.isSafeInteger(amount) || amount <= 0 || o.pid == null || !Number.isSafeInteger(totalReceived) ||
  before.remaining === null || !Number.isSafeInteger(agreedDeposit) || deposit > totalReceived) {
  throw new ContractPaymentError('Số tiền gốc chưa khớp. Cần đối chiếu trước khi đổi loại phiếu.', 409);
 }
 if (deposit > agreedDeposit || deposit < before.deposit_refunded + (before.deposit_offset ?? 0)) {
  throw new ContractPaymentError('Cọc đã thu không được vượt cọc hợp đồng hoặc thấp hơn cọc đã hoàn / đã khấu trừ.', 409);
 }

 const name = toDeposit ? 'order:deposit' : 'order:rental_fees';
 const changed = await db.query('UPDATE himoto.transactions SET name=$1,updated_at=now() WHERE id=$2 AND order_id=$3', [name, input.receipt_id, id]);
 if (changed.rowCount !== 1) throw new ContractPaymentError('Không đủ quyền sửa phiếu thu.', 403);
 const after = await readPaymentContext(db, id);
 const updateStatus = after.all_returned && ['completed','wait_payment'].includes(o.order_status);
 const nextStatus = updateStatus ? (after.remaining === 0 ? 'completed' : 'wait_payment') : o.order_status;
 const entry = {request_id: requestId, hash, at: new Date().toISOString(), actor_id: user.id, reason,
  receipt_id: input.receipt_id, amount, from: receipt.deposit ? 'deposit' : 'rental', to: input.to,
  before_name: receipt.name, after_name: name, before_status: o.order_status, after_status: nextStatus};
 const result = await db.query(`UPDATE himoto.orders SET draft_payload=$2::json,order_status=$3,contract_snapshot=NULL,updated_at=now() WHERE id=$1`,
  [id, JSON.stringify({...payload, management_composer: {...composer, receipt_reclassifications: [...history, entry]}}), nextStatus]);
 if (result.rowCount !== 1) throw new ContractPaymentError('Không đủ quyền sửa hợp đồng.', 403);
 return readReceiptCorrections(db, id, user);
}
