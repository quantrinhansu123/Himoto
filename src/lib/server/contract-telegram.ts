import 'server-only';
import { nextContractRenewalVersion } from './contract-renewal-version';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { canSendContractEvent,CONTRACT_EVENT_LABELS, type ContractEventType, type ContractTelegramState } from '@/lib/management/contract-telegram';
import { hasPermission, isAdminAccount, isOwnershipManager, type PermissionAccount } from '@/lib/management/permissions';
import { contractNotificationText, notificationContentMatches, notificationHash, notificationPayload, sameRenewalPeriod, type NotificationPayload, type NotificationReadCache, type RenewalNotice } from './contract-notification-content';
import { contractPhotoLabel } from '@/lib/management/contract-photos';
import { OWNERSHIP_ORDER_SQL,contractTelegramDestination } from './contract-telegram-routing';
import { VEHICLE_ORDER_SQL } from './contract-classification';
import { queueTelegramRetraction,retractionEligibility,retractionErrorText,telegramBotIdentity,type DeliveryTarget } from './telegram-retractions';
import { telegramCall,TelegramDeliveryError,telegramErrorDescription } from './telegram-delivery';
import { ownerDatabase } from './himoto-database';
import { openIntegrationSecret } from './integration-secrets';
import { requireTelegramTimestamp, telegramTimestamp, TelegramPreparationError } from './telegram-time';

type Database=Pick<PoolClient,'query'>;
interface Event {key:string;kind:ContractEventType;phases:string[];payload?:NotificationPayload;renewal?:RenewalNotice}
interface ResumableNotice {
  status:string;error_code?:string;message_ids?:number[];payload?:NotificationPayload;retraction?:unknown;
  delivery_target?:{chat_id?:string;bot_id?:string};
}
function canResumeNotice(notice:ResumableNotice) {
  const ids=notice.message_ids;
  // Confirmed message_ids are a safe checkpoint. Timeouts/network after a partial album
  // may rarely re-send the timed-out batch; ops prefer continue over a dead-end UI.
  return ['failed','unknown'].includes(notice.status)&&!notice.retraction
    && /^(?:TELEGRAM_(?:400|401|403|404|413|429|TIMEOUT|NETWORK)|PHOTO_SIZE|MEDIA_FETCH_FAILED|TELEGRAM_INVALID_RESPONSE|SEND_UNCERTAIN)$/.test(notice.error_code||'')
    && Boolean(notice.delivery_target?.chat_id&&notice.delivery_target.bot_id)
    && Array.isArray(ids)&&ids.length>0&&ids.length<=(notice.payload?.photos?.length||0)
    && new Set(ids).size===ids.length&&ids.every(id=>Number.isSafeInteger(id)&&id>0);
}
export class ContractTelegramError extends Error {constructor(message:string,public status=400){super(message);}}
export { canSendContractEvent };
const telegramBranchError = 'Hợp đồng nằm ngoài phạm vi cơ sở được cấp quyền gửi Telegram.';
function inTelegramBranch(user:PermissionAccount, storeId:unknown) {
  return isAdminAccount(user)||user.scope_all===true||user.store_id!=null&&Number(storeId)===user.store_id;
}
async function readTelegramOrder(db:Database,id:number) {
  const order=(await db.query(`SELECT o.store_id,o.order_status,o.contract_number,o.draft_payload,s.store_name,${OWNERSHIP_ORDER_SQL} AS ownership
    FROM himoto.orders o LEFT JOIN himoto.stores s ON s.id=o.store_id WHERE o.id=$1 AND o.deleted_at IS NULL AND ${VEHICLE_ORDER_SQL}`,[id])).rows[0];
  if(!order)throw new ContractTelegramError('Không tìm thấy hợp đồng.',404);
  return order;
}
async function canWriteTelegram(db:Database,id:number,user:PermissionAccount,order:{store_id:unknown;ownership:unknown}) {
  if(inTelegramBranch(user,order.store_id))return true;
  if(!isOwnershipManager(user)||user.scope_all_operations!==true||order.ownership!==true)return false;
  // The database rechecks the persisted grant for this exact contract. Keep the normal branch scope for every other table.
  await db.query("SELECT set_config('himoto.telegram_order_id',$1,true)",[String(id)]);
  const result=await db.query('SELECT himoto.contract_telegram_cross_store($1,$2) AS allowed',[id,order.store_id]);
  return result.rows[0]?.allowed===true;
}
const dateLabel=(value:string|null|undefined)=>value?new Date(requireTelegramTimestamp(value)).toLocaleDateString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'}):'Chưa đối chiếu';
function historyText(notice:{event_type:ContractEventType;payload:NotificationPayload;sent_at?:unknown}) {
  try{return contractNotificationText(notice.event_type,notice.payload,telegramTimestamp(notice.sent_at));}
  catch(error){if(!(error instanceof TelegramPreparationError))throw error;return 'Nội dung lịch sử có ngày giờ hoặc số tiền cần kiểm tra. Các mã tin đã gửi vẫn được giữ nguyên.';}
}
function latestSummary(notice:{payload:NotificationPayload;content_hash?:string;delivery_review?:{outcome:string;summary?:Omit<NotificationPayload,'photos'>;content_hash?:string}[]}) {
  const update=notice.delivery_review?.findLast(review=>review.outcome==='summary_updated'&&review.summary);
  return update?.summary?{payload:{...update.summary,photos:notice.payload.photos},content_hash:update.content_hash}:{};
}
function editableSummary(notice:{event_type:ContractEventType;payload:NotificationPayload;sent_at?:unknown;message_ids?:number[];delivery_target?:DeliveryTarget},fresh:NotificationPayload){
  if(!['return','vehicle_swap'].includes(notice.event_type)||!telegramTimestamp(notice.sent_at))return null;
  const {message_ids:ids,payload,delivery_target:target}=notice;
  if(!target||!/^-[0-9]{5,18}$/.test(target.chat_id)||!/^[0-9a-f]{64}$/.test(target.bot_id)||!Array.isArray(payload?.photos)||
    !Array.isArray(ids)||ids.length!==payload.photos.length+1||ids.some(id=>!Number.isSafeInteger(id)||id<=0)||new Set(ids).size!==ids.length)return null;
  // Editing only the text keeps the media and original sender of this delivery.
  const snapshot={...fresh,photos:payload.photos,at:payload.at,actor:payload.actor};
  const text=contractNotificationText(notice.event_type,snapshot,telegramTimestamp(notice.sent_at));
  return text!==historyText(notice)?{text,snapshot,target,messageId:ids.at(-1)!}:null;
}
function deliveryBatch(step?:{outcome?:string;media_count?:number;album_index?:number;album_total?:number}){
  const sending=step?.outcome==='media_sending';
  return {
    delivery_batch_count:sending?Number(step.media_count)||0:0,
    delivery_album_index:sending?Number(step.album_index)||0:0,
    delivery_album_total:sending?Number(step.album_total)||0:0,
  };
}
// Same scoped session, vehicle contract filter and cross-store grant as the full review.
// Never return chat IDs, message IDs, payloads or media URLs on the polling path.
export async function readDeliveryProgress(db:Database,id:number,user:PermissionAccount) {
  const order = (await db.query(`SELECT o.store_id,${OWNERSHIP_ORDER_SQL} AS ownership
    FROM himoto.orders o LEFT JOIN himoto.stores s ON s.id=o.store_id WHERE o.id=$1 AND o.deleted_at IS NULL AND ${VEHICLE_ORDER_SQL}`,[id])).rows[0];
  if (!order) throw new ContractTelegramError('Không tìm thấy hợp đồng.',404);
  await canWriteTelegram(db,id,user,order);
  const {rows} = await db.query(`SELECT id::text AS notice_id,status,
    COALESCE(jsonb_array_length(message_ids),0) AS delivery_message_count,
    delivery_review->-1 AS step, created_at
    FROM himoto.management_contract_notifications
    WHERE order_id=$1 AND status IN ('pending','sending') AND retraction IS NULL`,[id]);
  return {active:rows.map(row=>({
    notice_id:row.notice_id,status:row.status,delivery_message_count:row.delivery_message_count,
    delivery_updated_at:telegramTimestamp(row.step?.at) || telegramTimestamp(row.created_at) || null,
    delivery_retry_at:row.status==='pending' && row.step?.outcome==='delivery_retry_scheduled' ? telegramTimestamp(row.step.retry_at) : null,
    ...deliveryBatch(row.step),
  }))};
}

export async function readContractTelegram(db:Database,id:number,actorId:number,user:PermissionAccount,eventKey?:string) {
  const o=await readTelegramOrder(db,id);
  const writable=await canWriteTelegram(db,id,user,{store_id:o.store_id,ownership:o.ownership});
  const notices=(await db.query(`SELECT id,event_key,root_event_key,event_type,photo_phases,photo_slots,payload,content_hash,status,created_at,sent_at,delivery_mode
    ,error_code,message_ids,delivery_target,delivery_review,retraction FROM himoto.management_contract_notifications WHERE order_id=$1 ORDER BY created_at DESC,id`,[id])).rows
    .map(notice=>({...notice,...latestSummary(notice)}));
  const composer=o.draft_payload?.management_composer||{};
  let renewalReceipts:{transaction_id:string;renewal_payload:RenewalNotice;status:string}[]=[];
  const versions=Array.isArray(composer.versions)?composer.versions:[];
  const archivedVersions: {version:number;hidden_from_telegram?:boolean}[]=Array.isArray(composer.archived_renewal_versions)?composer.archived_renewal_versions:[];
  const archived=new Set(archivedVersions.map(v=>Number(v.version)));
  const hiddenFromTelegram=new Set(archivedVersions.filter(v=>v.hidden_from_telegram===true).map(v=>Number(v.version)));
  const renewalVersion=(key:string,renewal?:RenewalNotice)=>Number(renewal?.version??key.match(/^renewal:\d+:(\d+)$/)?.[1]);
  const isArchived=(key:string,kind:ContractEventType,renewal?:RenewalNotice)=>kind==='renewal'&&archived.has(renewalVersion(key,renewal));
  const events:Event[]=notices.filter(n=>n.delivery_mode==='auto'&&!isArchived(n.event_key,n.event_type,n.payload?.renewal)).map(n=>({key:n.event_key,kind:n.event_type,payload:n.payload,
    phases:n.photo_phases?.length?n.photo_phases:[...new Set((n.photo_slots||[]).map((slot:string)=>slot.replace(/-[1-6]$/,'')))]}));
  const add=(e:Event)=>{const old=events.find(old=>old.key===e.key);if(!old)events.push(e);else if(e.renewal)old.renewal=e.renewal;};
  if(!['draft','cancelled'].includes(o.order_status)) {
    const reservation=Boolean(composer.reservation)||o.order_status==='deposit_contract';
    const key=composer.finalized?`finalize:${id}:${composer.finalized.contract_number}`:`legacy:rental:${id}`;
    if(!events.some(e=>['rental','reservation'].includes(e.kind)))add({key,kind:reservation?'reservation':'rental',phases:['rental']});
    if(composer.handover)add({key:`handover:${id}`,kind:'handover',phases:['handover']});
    for(const v of versions)if(v.kind==='renewal'){
      const key=`renewal:${id}:${v.version}`,existing=events.find(event=>event.key===key);
      // Composer is the current period. Sent snapshots remain in deliveries;
      // an unrelated receipt reusing the version must not overwrite this period.
      if(existing)existing.renewal={...(!v.created_at?existing.payload?.renewal:{}),...v};
      else add({key,kind:'renewal',phases:[`renewal-${v.version}`],renewal:v});
    }
    const receipts=renewalReceipts=(await db.query(`SELECT p.transaction_id,p.renewal_payload,t.status FROM himoto.management_contract_payments p JOIN himoto.transactions t ON t.id=p.transaction_id AND t.order_id=p.order_id WHERE p.order_id=$1 AND p.renewal_payload IS NOT NULL ORDER BY p.transaction_id`,[id])).rows;
    for(const receipt of receipts) {
      if(archived.has(Number(receipt.renewal_payload.version)))continue;
      const existing=receipt.renewal_payload.version!==undefined?events.find(event=>event.key===`renewal:${id}:${receipt.renewal_payload.version}`):undefined;
      if(existing&&sameRenewalPeriod(existing.renewal||existing.payload?.renewal||{},receipt.renewal_payload)){
        existing.renewal={...receipt.renewal_payload,...existing.renewal};
        continue;
      }
      add({key:`renewal-receipt:${id}:${receipt.transaction_id}`,kind:'renewal',phases:[`renewal-receipt-${receipt.transaction_id}`],renewal:{...receipt.renewal_payload,transaction_id:Number(receipt.transaction_id)}});
    }
    const returned=composer.reservation_no_show?[]:(await db.query('SELECT id FROM himoto.order_vehicle_details WHERE order_id=$1 AND completed_at IS NOT NULL AND deleted_at IS NULL ORDER BY id DESC',[id])).rows;
    for(const item of returned)if(!events.some(e=>e.kind==='return'&&(e.phases.includes(`return-${item.id}`)||e.key.split(':').at(-1)?.split('-').includes(String(item.id)))))add({key:`return:${id}:${item.id}`,kind:'return',phases:[`return-${item.id}`]});
    const swaps=(await db.query('SELECT id FROM himoto.management_contract_vehicle_swaps WHERE order_id=$1 ORDER BY id DESC',[id])).rows;
    for(const swap of swaps)add({key:`vehicle-swap:${id}:${swap.id}`,kind:'vehicle_swap',phases:[`vehicle-swap-${swap.id}`]});
  }
  // Sent history stays reachable even after a contract was cancelled or its event shape changed.
  for(const notice of notices)if(notice.message_ids?.length)add({key:notice.root_event_key||notice.event_key,kind:notice.event_type,phases:notice.photo_phases||[],payload:notice.payload});
  const payloads=new Map<string,NotificationPayload>();
  const readCache:NotificationReadCache={};
  const result:ContractTelegramState={auto_enabled:false,next_renewal_version:await nextContractRenewalVersion(db,id,versions),events:[]};
  // Snapshot business facts for an existing transaction; refresh saved photos and verified payment/refund receipts.
  for(const event of events) {
    if(event.kind==='renewal'&&hiddenFromTelegram.has(renewalVersion(event.key,event.renewal||event.payload?.renewal)))continue;
    if(!event.phases.length)event.phases=event.kind==='return'?event.key.split(':').at(-1)!.split('-').map(n=>`return-${n}`):[event.kind==='handover'?'handover':'rental'];
    if(eventKey&&event.key!==eventKey)continue;
    const related=notices.filter(n=>(n.root_event_key||n.event_key)===event.key);
    if(isArchived(event.key,event.kind,event.payload?.renewal)){
      const latest=related.find(n=>n.message_ids?.length);
      if(!latest)continue;
      result.events.push({key:event.key,kind:'renewal',label:`Gia hạn v${latest.payload?.renewal?.version??event.key.split(':').at(-1)} · Đã đưa vào lịch sử`,phases:event.phases,
        archived_renewal:true,photo_count:0,text:historyText(latest),hash:latest.content_hash||notificationHash('renewal',latest.payload),
        status:latest.retraction?.state==='done'?'retracted':latest.status,sent_at:telegramTimestamp(latest.sent_at),can_send:false,unchanged:true,
        deliveries:related.filter(n=>n.message_ids?.length).map(n=>({id:n.id,sent_at:telegramTimestamp(n.sent_at),message_count:n.message_ids.length,text:historyText(n),
          ...retractionEligibility(n,user),retraction_state:n.retraction?.state||null,retraction_reason:n.retraction?.reason,
          ...(!writable?{can_retract:false,blocked_reason:telegramBranchError}:{})}))});
      continue;
    }
    try {
    const {store_id:_store,...fresh}=await notificationPayload(db,id,event.kind,actorId,event.phases,event.renewal||event.payload?.renewal,readCache);void _store;
    const delivered=related.find(n=>n.status==='sent'&&n.retraction?.state!=='done');
    // Once a bad delivery is retracted, rebuild from the corrected contract. A later
    // successful resend becomes the baseline so it stays locked against duplication.
    const baseline:NotificationPayload|undefined=fresh.contract_edit?undefined:related.some(n=>n.retraction?.state==='done')?delivered?.payload:event.payload;
    const payload=baseline?{...baseline,code:fresh.code,contract_staff:fresh.contract_staff,photos:fresh.photos,method:fresh.method,deposit_method:fresh.deposit_method,payment_amounts:fresh.payment_amounts,
      // Cross-branch stock is invisible under vehicle RLS; backfill empty plates from a scoped label read.
      vehicles:baseline.vehicles||fresh.vehicles||'',vehicle_names:baseline.vehicle_names||fresh.vehicle_names||'',
      ...(event.kind==='renewal'&&(event.renewal||fresh.renewal)?{renewal:fresh.renewal,renewal_vat:fresh.renewal_vat}:{}),
      ...(event.kind==='vehicle_swap'?{vehicle_swap:fresh.vehicle_swap}:{}),
      ...(fresh.rental_correction?{rental_correction:fresh.rental_correction,total:fresh.total,days:fresh.days,rental_fee:fresh.rental_fee,deposit:fresh.deposit,grand_total:fresh.grand_total}:{}),
      ...(fresh.ownership_renewal_note?{ownership_renewal_note:fresh.ownership_renewal_note}:{}),
      ...(event.kind==='return'?{refunded:fresh.refunded,deposit:fresh.deposit,...(fresh.return_fees?{return_fees:fresh.return_fees}:{}),...(fresh.refund_recipient?{refund_recipient:fresh.refund_recipient}:{})}:{}),
      // Legacy payloads predate the detailed templates.
      ...(!('rental_fee' in baseline)?{vehicle_names:fresh.vehicle_names,days:fresh.days,rental_fee:fresh.rental_fee,deposit:fresh.deposit,grand_total:fresh.grand_total}:{}),
    }:fresh;
    if(event.kind==='return'){
      if(fresh.return_details)payload.return_details=fresh.return_details;else delete payload.return_details;
      if(fresh.refund_recipient)payload.refund_recipient=fresh.refund_recipient;else delete payload.refund_recipient;
      if(fresh.rental_refunded)payload.rental_refunded=fresh.rental_refunded;else delete payload.rental_refunded;
      if(fresh.refund_pending)payload.refund_pending=fresh.refund_pending;else delete payload.refund_pending;
    }
    // A template update must not reopen an already delivered transaction.
    if(delivered&&event.kind==='renewal'&&!delivered.payload?.ownership_renewal_note)delete payload.ownership_renewal_note;
    payloads.set(event.key,payload);
    const hash=notificationHash(event.kind,payload);
    const same=related.find(n=>n.retraction?.state!=='done'&&notificationContentMatches(n.event_type,payload,n.payload,n.content_hash)&& !['manual','awaiting_config','failed','unknown'].includes(n.status));
    // An unresolved send for this transaction must be reconciled before a new variant is sent.
    const unresolved=related.find(n=>n.retraction?.state!=='done'&&(['unknown','sending','pending'].includes(n.status)||n.status==='failed'&&n.message_ids?.length||n.retraction));
    const latest=related.find(n=>n.retraction&&n.retraction.state!=='done')||unresolved||same||related[0];
    const failure=Array.isArray(latest?.delivery_review)?latest.delivery_review.findLast((review:{outcome?:string;error_code?:string})=>review.outcome==='delivery_failed'&&review.error_code===latest.error_code):undefined;
    const progress=Array.isArray(latest?.delivery_review)?latest.delivery_review.at(-1):undefined;
    const matchingReceipts=event.kind==='renewal'?renewalReceipts.filter(row=>payload.renewal?.transaction_id!==undefined?Number(row.transaction_id)===payload.renewal.transaction_id:Number(row.renewal_payload.version)===Number(payload.renewal?.version)&&sameRenewalPeriod(row.renewal_payload,payload.renewal||{})):[];
    const cancelledReceipts=matchingReceipts.length>0&&matchingReceipts.every(row=>row.status==='cancelled');
    const text=contractNotificationText(event.kind,payload,telegramTimestamp(latest?.sent_at));
    const updateSummary=writable&&canSendContractEvent(user,event.kind)&&!same&&!unresolved&&latest?.id===delivered?.id&&delivered&&editableSummary(delivered,payload);
    result.events.push({key:event.key,kind:event.kind,label:CONTRACT_EVENT_LABELS[event.kind]+(payload.renewal?.version?` v${payload.renewal.version}`:'')+` · ${payload.renewal?.license||payload.vehicles||payload.code}`+(event.kind==='renewal'&&payload.renewal?` · ${dateLabel(payload.renewal.before_return_at||payload.renewal.return_at)} – ${dateLabel(payload.renewal.return_at)} · ${payload.renewal.amount.toLocaleString('vi-VN')} đ`:'')+(cancelledReceipts?' · Phiếu thu đã hủy':''),phases:event.phases,
      destination_label:contractTelegramDestination(event.kind,o.ownership===true,o.store_name),
      ...(event.kind==='renewal'?{renewal_receipt_ids:matchingReceipts.map(row=>Number(row.transaction_id)),renewal_receipts_cancelled:cancelledReceipts}:{}),
      text,hash,photo_count:payload.photos.filter(p=>p.mime_type!=='video/mp4').length,video_count:payload.photos.filter(p=>p.mime_type==='video/mp4').length,status:latest?.retraction?.state==='done'?'retracted':latest?.retraction?.state==='failed'?'retraction_failed':latest?.retraction?'retracting':latest?.status||null,sent_at:telegramTimestamp(latest?.sent_at),
      attachments:payload.photos.map(photo=>{
        const base={slot:photo.slot,mime_type:photo.mime_type,label:contractPhotoLabel(photo.slot)};
        const meta=readCache.photoMetaBySlot?.get(photo.slot);
        if(!meta?.revision||!/^[1-9]\d{0,19}$/.test(meta.revision))return base;
        const bytes=meta.data_bytes==null?null:Number(meta.data_bytes);
        const video=photo.mime_type==='video/mp4'&&/-video-[1-3]$/.test(photo.slot);
        const image=['image/jpeg','image/png','image/webp'].includes(photo.mime_type)&&!/-video-[1-3]$/.test(photo.slot);
        const blocked_reason=video?(bytes!==null&&(bytes===0||bytes>45*1024*1024)?'Video vượt giới hạn xem hoặc không có dữ liệu.':!meta.has_source?'Chưa đọc được nguồn video này.':null):!image?'Định dạng chưa hỗ trợ xem trong ứng dụng.':bytes!==null&&(bytes===0||bytes>2*1024*1024)?'Ảnh vượt giới hạn xem hoặc không có dữ liệu.':!meta.has_source?'Chưa đọc được nguồn ảnh này.':null;
        return {...base,revision:meta.revision,bytes,readable:blocked_reason===null,blocked_reason};
      }),
      can_send:writable&&!['draft','cancelled'].includes(o.order_status)&&!cancelledReceipts&&canSendContractEvent(user,event.kind)&&!same&&!unresolved&&!updateSummary,unchanged:Boolean(same),notice_id:latest?.id,delivery_error:latest?.error_code||null,delivery_message_count:latest?.message_ids?.length||0,
      ...(updateSummary?{can_update_summary:true}:{}),
      ...(!writable?{permission_error:telegramBranchError}:{}),
      delivery_contract_code:latest?.payload?.code,
      ...deliveryBatch(progress),
      delivery_started_at:latest?.delivery_target?.started_at||telegramTimestamp(latest?.created_at)||null,delivery_updated_at:progress?.at||latest?.delivery_target?.started_at||null,
      delivery_retry_at:latest?.status==='pending'&&progress?.outcome==='delivery_retry_scheduled'?progress.retry_at:null,
      can_resume:writable&&!cancelledReceipts&&canSendContractEvent(user,event.kind)&&Boolean(latest&&canResumeNotice(latest)),
      delivery_attachment_count:latest?.payload?.photos?.length||0,
      delivery_error_description:telegramErrorDescription(failure?.description),
      deliveries:related.filter(n=>n.message_ids?.length).map(n=>({id:n.id,sent_at:telegramTimestamp(n.sent_at),message_count:n.message_ids.length,text:historyText(n),
        ...retractionEligibility(n,user),retraction_state:n.retraction?.state||null,retraction_reason:n.retraction?.reason,retracted_at:n.retraction?.state==='done'?n.retraction.finished_at:undefined,
        ...(n.retraction?.state==='failed'?{blocked_reason:retractionErrorText(n.retraction.error)}:{}),
        ...(!writable?{can_retract:false,blocked_reason:telegramBranchError}:{})})),
      can_retry_confirmed_absent:writable&&!cancelledReceipts&&canSendContractEvent(user,event.kind)&&latest?.status==='unknown'&&!latest?.message_ids?.length});
    } catch(error) {
      if(!(error instanceof TelegramPreparationError))throw error;
      payloads.delete(event.key);
      const latest=related[0];
      result.events.push({key:event.key,kind:event.kind,label:`${CONTRACT_EVENT_LABELS[event.kind]}${event.renewal?.version?` v${event.renewal.version}`:''} · ${o.contract_number||`#${id}`} · Cần kiểm tra hồ sơ`,
        phases:event.phases,text:'',hash:'0'.repeat(64),photo_count:0,video_count:0,status:latest?.status||null,sent_at:telegramTimestamp(latest?.sent_at),
        can_send:false,unchanged:false,can_resume:false,can_retry_confirmed_absent:false,preparation_error:error.message,
        notice_id:latest?.id,delivery_message_count:latest?.message_ids?.length||0,delivery_attachment_count:latest?.payload?.photos?.length||0,
        destination_label:contractTelegramDestination(event.kind,o.ownership===true,o.store_name),attachments:[],
        deliveries:related.filter(n=>n.message_ids?.length).map(n=>({id:n.id,sent_at:telegramTimestamp(n.sent_at),message_count:n.message_ids.length,text:historyText(n),
          ...retractionEligibility(n,user),...(!writable?{can_retract:false,blocked_reason:telegramBranchError}:{}),
          retraction_state:n.retraction?.state||null,retraction_reason:n.retraction?.reason,
          retracted_at:n.retraction?.state==='done'?n.retraction.finished_at:undefined}))});
    }
  }
  result.events.sort((a,b)=>Number(Boolean(payloads.get(b.key)?.contract_edit))-Number(Boolean(payloads.get(a.key)?.contract_edit)));
  return {state:result,payloads,store_id:Number(o.store_id),writable};
}
export async function saveContractTelegram(db:Database,id:number,actorId:number,user:PermissionAccount,input:unknown,
  editDeps:{settings:Database;send:typeof fetch}={settings:ownerDatabase,send:fetch}):Promise<'retract'|void> {
  if(!input||typeof input!=='object'||Array.isArray(input))throw new ContractTelegramError('Yêu cầu Telegram không hợp lệ.');
  const body=input as Record<string,unknown>;
  if(body.action==='retract'){
    const order=await readTelegramOrder(db,id);
    if(!await canWriteTelegram(db,id,user,{store_id:order.store_id,ownership:order.ownership}))throw new ContractTelegramError(telegramBranchError,403);
    await queueTelegramRetraction(db,id,actorId,user,body);
    return 'retract';
  }
  if(body.action==='auto') {
    if(Object.keys(body).some(k=>!['action','enabled'].includes(k))||typeof body.enabled!=='boolean')throw new ContractTelegramError('Chọn chế độ tự gửi hợp lệ.');
    if(!hasPermission(user,'contracts.finalize'))throw new ContractTelegramError('Tài khoản chưa được phép đổi chế độ tự gửi.',403);
    if(body.enabled)throw new ContractTelegramError('Đã tắt gửi tự động. Kiểm tra toàn bộ ảnh rồi bấm Gửi toàn bộ ở bước cuối.');
    const order=(await db.query('SELECT id,store_id FROM himoto.orders WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[id])).rows[0];
    if(!order)throw new ContractTelegramError('Không tìm thấy hợp đồng.',404);
    if(!inTelegramBranch(user,order.store_id))throw new ContractTelegramError(telegramBranchError,403);
    await db.query(`INSERT INTO himoto.management_contract_telegram_preferences(order_id,store_id,auto_enabled,updated_by) VALUES($1,$2,$3,$4)
      ON CONFLICT(order_id) DO UPDATE SET auto_enabled=EXCLUDED.auto_enabled,updated_by=EXCLUDED.updated_by,updated_at=now()`,[id,order.store_id,body.enabled,actorId]);
    return;
  }
  const retry=body.action==='retry_confirmed_absent',resume=body.action==='resume',updateSummary=body.action==='update_summary';
  const requestIdPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const noticeIdPattern=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  const allowed=['action','event_key','hash','request_id',...(retry||resume||updateSummary?['notice_id']:[]),...(retry?['confirmed_absent']:[])];
  if(!['send','retry_confirmed_absent','resume','update_summary'].includes(String(body.action))||Object.keys(body).some(k=>!allowed.includes(k))
    ||typeof body.event_key!=='string'||body.event_key.length>256||typeof body.hash!=='string'||!/^[0-9a-f]{64}$/.test(body.hash)
    ||typeof body.request_id!=='string'||!requestIdPattern.test(body.request_id)
    ||(retry||resume||updateSummary)&&(typeof body.notice_id!=='string'||!noticeIdPattern.test(body.notice_id))||retry&&body.confirmed_absent!==true)throw new ContractTelegramError('Yêu cầu gửi không hợp lệ.');
  // Serialize Send and automatic completion on the same contract. The outbox is committed before delivery.
  const locked=await db.query('SELECT id FROM himoto.orders WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[id]);
  if(!locked.rowCount)throw new ContractTelegramError('Không tìm thấy hợp đồng.',404);
  const read=await readContractTelegram(db,id,actorId,user,body.event_key);
  if(!read.writable)throw new ContractTelegramError(telegramBranchError,403);
  const event=read.state.events.find(e=>e.key===body.event_key);
  if(!event)throw new ContractTelegramError('Không tìm thấy giao dịch đã hoàn tất.',404);
  if(event.archived_renewal)throw new ContractTelegramError('Kỳ gia hạn đã được đưa vào lịch sử.',409);
  if(!canSendContractEvent(user,event.kind))throw new ContractTelegramError('Tài khoản chưa được phép gửi giao dịch này.',403);
  if(event.preparation_error)throw new ContractTelegramError(event.preparation_error,409);
  if(event.renewal_receipts_cancelled)throw new ContractTelegramError('Phiếu thu của kỳ này đã hủy. Chọn kỳ gia hạn có phiếu thu đang có hiệu lực.',409);
  if(event.hash!==body.hash)throw new ContractTelegramError('Nội dung hoặc ảnh đã thay đổi. Bấm Làm mới để kiểm tra trước khi gửi.',409);
  if(updateSummary){
    if(event.unchanged&&event.notice_id===body.notice_id)return;
    if(!event.can_update_summary||event.notice_id!==body.notice_id)throw new ContractTelegramError('Tin cần cập nhật đã thay đổi. Bấm Làm mới để kiểm tra.',409);
    const notice=(await db.query(`SELECT * FROM himoto.management_contract_notifications
      WHERE id=$1 AND order_id=$2 AND COALESCE(root_event_key,event_key)=$3 AND status='sent' AND retraction IS NULL FOR UPDATE`,[body.notice_id,id,event.key])).rows[0];
    const fresh=read.payloads.get(event.key);
    const update=notice&&fresh?editableSummary({...notice,...latestSummary(notice)},fresh):null;
    if(!update)throw new ContractTelegramError('Chưa xác định được đúng tin Telegram để sửa.',409);
    const settings=(await editDeps.settings.query('SELECT bot_cipher FROM himoto.management_telegram_settings WHERE singleton=true')).rows[0];
    const token=settings?.bot_cipher?openIntegrationSecret<{token:string}>(settings.bot_cipher).token:'';
    if(!token||telegramBotIdentity(token)!==update.target.bot_id)throw new ContractTelegramError('Bot gửi tin đã thay đổi. Nhờ quản trị nhóm kiểm tra tin cần sửa.',409);
    try {
      const [messageId]=await telegramCall(token,'editMessageText',{chat_id:update.target.chat_id,message_id:update.messageId,text:update.text,link_preview_options:{is_disabled:true}},editDeps.send);
      if(messageId!==update.messageId)throw new ContractTelegramError('Chưa xác nhận đúng tin đã cập nhật. Kiểm tra nhóm rồi thử lại.',502);
    }catch(error){
      if(!(error instanceof TelegramDeliveryError&&error.message==='TELEGRAM_400'&&/message is not modified/i.test(error.description||'')))
        throw new ContractTelegramError('Chưa xác nhận được bản cập nhật. Kiểm tra tin trong nhóm rồi có thể bấm cập nhật lại.',502);
    }
    const {photos:_photos,...summary}=update.snapshot;void _photos;
    await db.query(`UPDATE himoto.management_contract_notifications SET delivery_review=delivery_review||$2::jsonb WHERE id=$1`,
      [notice.id,JSON.stringify([{outcome:'summary_updated',at:new Date().toISOString(),actor_id:actorId,request_id:body.request_id,
        summary,content_hash:notificationHash(event.kind,update.snapshot)}])]);
    return;
  }
  if(resume){
    const notice=(await db.query('SELECT * FROM himoto.management_contract_notifications WHERE id=$1 AND order_id=$2 FOR UPDATE',[body.notice_id,id])).rows[0];
    if(!notice||(notice.root_event_key||notice.event_key)!==event.key)throw new ContractTelegramError('Lần gửi không thuộc giao dịch này.',404);
    if(notice.delivery_review?.some((review:{outcome?:string;request_id?:string})=>review.outcome==='resume_remaining'&&review.request_id===body.request_id))return;
    if(event.notice_id!==body.notice_id||!event.can_resume||!canResumeNotice(notice))throw new ContractTelegramError('Chỉ gửi tiếp lượt bị từ chối rõ ràng và đã lưu mã tệp; tải lại để kiểm tra.',409);
    const review={outcome:'resume_remaining',actor_id:actorId,at:new Date().toISOString(),request_id:body.request_id,prior_status:notice.status,prior_error:notice.error_code,media_offset:notice.message_ids.length};
    await db.query(`UPDATE himoto.management_contract_notifications SET status='pending',error_code='DELIVERY_CONTINUE',delivery_review=delivery_review||$3::jsonb WHERE id=$1 AND order_id=$2`,[body.notice_id,id,JSON.stringify([review])]);
    return; // Keep the original payload, target and acknowledged IDs. Never rebuild a partial delivery.
  }
  if(retry){
    const old=(await db.query('SELECT root_event_key,content_hash FROM himoto.management_contract_notifications WHERE order_id=$1 AND event_key=$2',[id,`manual:${id}:${body.request_id}`])).rows[0];
    if(old){if(old.root_event_key!==event.key||old.content_hash!==event.hash)throw new ContractTelegramError('Mã gửi lại đã dùng cho nội dung khác.',409);return;}
    if(!event.can_retry_confirmed_absent||event.notice_id!==body.notice_id)throw new ContractTelegramError('Chỉ xác nhận gửi lại lần mất phản hồi chưa có mã tin; tải lại để đối chiếu.',409);
    const review={actor_id:actorId,at:new Date().toISOString(),outcome:'confirmed_absent',prior_status:'unknown',prior_error:event.delivery_error,request_id:body.request_id};
    const changed=await db.query(`UPDATE himoto.management_contract_notifications SET status='failed',error_code='OPERATOR_CONFIRMED_ABSENT',delivery_review=delivery_review||$3::jsonb
      WHERE id=$1 AND order_id=$2 AND status='unknown' AND jsonb_array_length(message_ids::jsonb)=0`,[body.notice_id,id,JSON.stringify([review])]);
    if(!changed.rowCount)throw new ContractTelegramError('Lần gửi đã thay đổi; tải lại để kiểm tra.',409);
    return saveContractTelegram(db,id,actorId,user,{action:'send',event_key:event.key,hash:event.hash,request_id:body.request_id});
  }
  if(event.unchanged)return; // A double click or retried request never sends identical content twice.
  if(!event.can_send)throw new ContractTelegramError('Giao dịch đang gửi hoặc chưa xác định kết quả. Kiểm tra nhóm trước khi gửi lại.',409);
  const payload=read.payloads.get(event.key)!;
  if(payload.contract_edit){
    const retractable=event.deliveries?.filter(delivery=>delivery.can_retract)||[];
    if(retractable.length){
      for(const delivery of retractable)await queueTelegramRetraction(db,id,actorId,user,{action:'retract',notice_id:delivery.id,event_key:event.key,request_id:randomUUID(),reason:`Sửa lại HĐ ${payload.contract_edit.previous_code}; chuẩn bị gửi bản mới ${payload.code}`,confirmed:true});
      return 'retract';
    }
  }
  await db.query(`INSERT INTO himoto.management_contract_notifications(id,order_id,store_id,event_key,root_event_key,event_type,payload,photo_slots,photo_phases,content_hash,delivery_mode,status)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'manual','pending') ON CONFLICT(event_key) DO NOTHING`,
    [randomUUID(),id,read.store_id,`manual:${id}:${body.request_id}`,event.key,event.kind,JSON.stringify(payload),JSON.stringify(payload.photos.map(p=>p.slot)),JSON.stringify(event.phases),event.hash]);
}
