import 'server-only';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { ContractEventType } from '@/lib/management/contract-telegram';
import { CONTRACT_CUSTOMER_PHOTO_SLOTS,isContractTransactionPhoto } from '@/lib/management/contract-photos';
import { contractVehicleLabelSource,contractVehicleReadSource } from './contract-vehicle-reads';
import { OWNERSHIP_ORDER_SQL } from './contract-telegram-routing';
import { depositLateral,rentalPaidSql } from './contract-deposits';
import { pendingReturnRefund } from '@/lib/management/return-refunds';
import { requireTelegramTimestamp, telegramTimestamp, TelegramPreparationError } from './telegram-time';
import { renewalVatFromNote } from '../../../shared/renewal-note';

export interface Attachment {slot:string;mime_type:string;bytes:string|null;cloudinary_public_id:string|null;cloudinary_cloud_name:string|null;cloudinary_version:number|null;object_bucket?:string|null;object_key?:string|null;object_etag?:string|null}
export interface RenewalNotice {version?:number;item_id?:number;created_at?:string;amount:number;before_return_at:string|null;return_at:string;license:string;vehicle_name:string;transaction_id?:number;outside_amount?:number;outside_name?:string;note?:string;revenue_source?:{id:number;name:string};items?:RenewalNotice[]}
export interface PaymentAmount {method:string;amount:number}
export interface NotificationPaymentAmounts {
  rental?:PaymentAmount[];deposit?:PaymentAmount[];renewal?:PaymentAmount[];
  deposit_refund?:PaymentAmount[];rental_refund?:PaymentAmount[];return_fees?:PaymentAmount[];battery_swap?:PaymentAmount[];
}
export interface NotificationPayload {
  code:string;customer:string;phone:string;store:string;actor:string;vehicles:string;total:string;at:string;photos:Attachment[];contract_staff?:string;customer_source?:string;source_staff?:string;
  vehicle_names?:string;days?:number|null;deposit?:number|null;rental_fee?:number|null;grand_total?:number|null;
  refunded?:number;deposit_offset?:number;rental_refunded?:number;method?:string;deposit_method?:string;renewal?:RenewalNotice;
  payment_amounts?:NotificationPaymentAmounts;
  renewal_vat?:number;
  ownership_renewal_note?:string;
  rental_correction?:{request_id:string;start_at:string;end_at:string};
  contract_edit?:{at:string;previous_code:string;code:string};
  return_fees?:{late:number;repair:number;early_discount:number;collected:number;method:string;returned_at?:string};
  return_details?:{note:string;returned_at:string[];rental_refund_recipient?:{bank?:string;account?:string;name?:string}};
  refund_recipient?:{bank?:string;account?:string;name?:string};
  refund_pending?:{amount:number;bank?:string;account?:string;name?:string};
  battery_swap?:{percentage:number;fee:number;collected:number;license:string;vehicle_name:string};
  battery_details?:{starts_at:string;ends_at:string|null;package_name:string;amount:number|null;collected:number;remaining:number|null;note:string};
  vehicle_swap?:{from_license:string;from_name:string;to_license:string;to_name:string;fees?:PaymentAmount[]};
  transfer?:{from:string;to:string;note:string;received:boolean;ownership?:boolean};
}
type Database=Pick<PoolClient,'query'>;
const money=(value:unknown)=>value===null||value===undefined||value===''||!Number.isFinite(Number(value))?'Chưa đối chiếu':Number(value).toLocaleString('vi-VN');
const day=(value:string|null)=>value?new Date(requireTelegramTimestamp(value)).toLocaleDateString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',day:'2-digit',month:'2-digit',year:'numeric'}):'Chưa đối chiếu';
const renewalClock=(value:string|null|undefined)=>value?`${day(value)} ${new Date(requireTelegramTimestamp(value)).toLocaleTimeString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})}`:'Chưa đối chiếu';
/** Rental coverage and receipt creation are separate clocks, including late collections. */
/** Telegram gia hạn: từ hẹn trả cũ → hẹn trả mới (khớp cách cộng ngày trên form gia hạn). */
export function renewalPeriodStart(item:Pick<RenewalNotice,'created_at'|'before_return_at'>&{occurred_at?:string}) {
  return item.before_return_at || item.occurred_at || item.created_at || null;
}
const renewalPeriod=(item:RenewalNotice)=>`${renewalClock(renewalPeriodStart(item))} - ${renewalClock(item.return_at)}`;
export function sameRenewalPeriod(a:Partial<RenewalNotice>,b:Partial<RenewalNotice>) {
  if(a.item_id&&b.item_id&&Number(a.item_id)!==Number(b.item_id))return false;
  let bounds=0;
  for(const key of ['before_return_at','return_at'] as const){
    const x=a[key],y=b[key];
    const from=telegramTimestamp(x),to=telegramTimestamp(y);
    if(x&&!from||y&&!to)return false;
    if(x&&y){if(from!==to)return false;bounds++;}
  }
  // An edit can retain created_at while changing coverage. Creation time alone
  // must never attach an older receipt to a different period or an empty payload.
  if(a.created_at&&b.created_at)return bounds>0&&telegramTimestamp(a.created_at)!==null&&telegramTimestamp(a.created_at)===telegramTimestamp(b.created_at);
  return bounds===2;
}
export function renewalDurationText(item:RenewalNotice) {
  const start=renewalPeriodStart(item);
  const minutes=start&&item.return_at?Math.ceil((Date.parse(requireTelegramTimestamp(item.return_at))-Date.parse(requireTelegramTimestamp(start)))/60_000):NaN;
  if(!Number.isFinite(minutes)||minutes<=0)return '';
  return [Math.floor(minutes/1440)?`${Math.floor(minutes/1440)} ngày`:'',Math.floor(minutes%1440/60)?`${Math.floor(minutes%1440/60)} giờ`:'',minutes%60?`${minutes%60} phút`:''].filter(Boolean).join(' ');
}
const telegramClock=(at:string)=>new Date(requireTelegramTimestamp(at)).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'});
/** Sum verified receipts, never infer a split from a draft label or contract
 * total. Historical mixed vouchers keep their explicitly unknown split. */
export function notificationPaymentAmounts(rows:{method:string;value:unknown;payment_method?:unknown}[]):PaymentAmount[] {
  const totals=new Map<string,number>();
  for(const row of rows){
    const amount=row.value==null||String(row.value).trim()===''?NaN:Number(row.value);
    if(!Number.isSafeInteger(amount)||amount<0)throw new TelegramPreparationError('Số tiền phiếu không hợp lệ để tách hình thức thanh toán.');
    if(!amount)continue;
    const method=Number(row.payment_method)===4?'Trừ vào cọc':Number(row.payment_method)===3?'Tiền mặt + CK (chưa tách số tiền)':row.method||'Chưa xác định';
    const total=(totals.get(method)||0)+amount;
    if(!Number.isSafeInteger(total))throw new TelegramPreparationError('Tổng tiền theo hình thức thanh toán vượt giới hạn.');
    totals.set(method,total);
  }
  const priority=['Tiền mặt','CK TK cá nhân','CK TK công ty','Trừ vào cọc'];
  const rank=(method:string)=>{const index=priority.indexOf(method);return index<0?priority.length:index;};
  return [...totals].sort(([a],[b])=>rank(a)-rank(b)||a.localeCompare(b,'vi')).map(([method,amount])=>({method,amount}));
}
const amountLine=(label:string,amounts?:PaymentAmount[])=>amounts?.length?[`${label}: ${amounts.map(row=>`${row.method}: ${money(row.amount)} đ`).join(' · ')}`]:[];
const notificationPaymentMethodSql=`CASE WHEN t.payment_method=4 THEN 'Trừ vào cọc'
  WHEN t.bank_id IS NOT NULL AND t.bank_owner_type='company' THEN 'CK TK công ty'
  WHEN t.bank_id IS NOT NULL THEN 'CK TK cá nhân'
  WHEN t.cash_id IS NOT NULL OR t.payment_method=1 THEN 'Tiền mặt'
  WHEN t.payment_method=2 THEN 'Chuyển khoản (chưa phân loại TK)' ELSE 'Chưa xác định' END`;
/** Cuối mọi tin Telegram: NV xuất tin, rồi Thời gian là dòng cuối cùng.
 * `sentAt` is the moment the worker actually delivers the message; without it the
 * payload keeps the time the notification was built. */
function withTelegramFooter(body:string,actor:string,at:string,sentAt?:string|null){
  const sender=`Nhân viên xuất tin Telegram: ${actor?.trim()||'Chưa ghi nhận'}`;
  const time=`Thời gian: ${telegramClock(sentAt||at)}`;
  const rows=body.replace(/\n+$/,'').split('\n').filter(row=>!/^Nhân viên xuất tin Telegram:/.test(row)&&!/^Thời gian:/.test(row));
  return [...rows,sender,time].join('\n').slice(0,4000);
}
export function contractNotificationText(kind:ContractEventType|'vehicle_transfer'|'vehicle_receive'|'battery_return'|'battery_renewal'|'battery_rental',p:NotificationPayload,sentAt?:string|null) {
  if(!p||typeof p.code!=='string'||!Array.isArray(p.photos)||p.renewal?.items&&!Array.isArray(p.renewal.items))throw new TelegramPreparationError('Hồ sơ thông báo chưa hợp lệ. Kiểm tra giao dịch trước khi gửi Telegram.');
  if(p.renewal&&(!Number.isSafeInteger(p.renewal.amount)||p.renewal.amount<0||p.renewal.items?.some(item=>!item||!Number.isSafeInteger(item.amount)||item.amount<0)))throw new TelegramPreparationError('Số tiền kỳ gia hạn chưa hợp lệ. Kiểm tra phiếu thu trước khi gửi Telegram.');
  if(kind==='battery_rental'||kind==='battery_renewal')return withTelegramFooter([
    `${kind==='battery_rental'?'Khách thuê pin / sạc':'Khách gia hạn pin / sạc'}: ${p.customer}`,`Pin / sạc: ${p.vehicle_names||'—'}`,
    `Mã HĐ: ${p.code}`,`Cơ sở: ${p.store}`,...(p.vehicles?[`Biển số: ${p.vehicles}`]:[]),
    `Thời hạn: ${renewalClock(p.battery_details?.starts_at)} → ${renewalClock(p.battery_details?.ends_at)}`,
    ...(p.battery_details?.package_name?[`Gói thuê: ${p.battery_details.package_name}`]:[]),
    `${kind==='battery_rental'?'Giá thuê':'Phí gia hạn'}: ${money(p.battery_details?.amount)} đ`,
    `Đã thu${kind==='battery_renewal'?' của kỳ gia hạn':''}: ${money(p.battery_details?.collected)} đ`,
    ...(p.battery_details?.remaining!=null?[`Còn thiếu: ${money(p.battery_details.remaining)} đ`]:[]),
    ...(kind==='battery_rental'?[`Cọc: ${money(p.deposit)} đ`]:[]),`Hình thức thanh toán: ${p.method||'Chưa ghi nhận thanh toán'}`,
    ...amountLine(kind==='battery_rental'?'Đã thu tiền thuê theo hình thức':'Phiếu thu của giao dịch',kind==='battery_rental'?p.payment_amounts?.rental:p.payment_amounts?.renewal),
    ...(kind==='battery_rental'?amountLine('Đã thu tiền cọc theo hình thức',p.payment_amounts?.deposit):[]),
    ...(p.battery_details?.note?[`Ghi chú: ${p.battery_details.note}`]:[]),
  ].join('\n'),p.actor,p.at,sentAt);
  if(kind==='battery_return')return withTelegramFooter([`Khách trả pin / sạc: ${p.customer}`,`Pin / sạc: ${p.vehicle_names||'—'}`,`Mã HĐ: ${p.code}`,`Cơ sở: ${p.store}`,
    `Nhận lại lúc: ${p.return_details?.returned_at?.[0]?telegramClock(p.return_details.returned_at[0]):telegramClock(p.at)}`,`Cọc: ${money(p.deposit)}`,
    ...(Number(p.total)>0?[`Nợ gia hạn còn: ${money(p.total)}`]:[]),...(p.return_details?.note?[`Ghi chú: ${p.return_details.note}`]:[])].join('\n'),p.actor,p.at,sentAt);
  if(kind==='vehicle_swap')return withTelegramFooter([`Khách đổi xe: ${p.customer}`,`Xe cũ: ${p.vehicle_swap?.from_license||'—'} · ${p.vehicle_swap?.from_name||'—'}`,
    `Xe mới: ${p.vehicle_swap?.to_license||'—'} · ${p.vehicle_swap?.to_name||'—'}`,...(p.vehicle_swap?.fees?.length
      ? [`Phí đổi xe: ${money(p.vehicle_swap.fees.reduce((sum,row)=>sum+row.amount,0))} đ`,...amountLine('Đã thu theo hình thức',p.vehicle_swap.fees)]
      : ['Phí đổi xe: Chưa ghi nhận phiếu thu']),`Cơ sở: ${p.store}`,`Hợp đồng: ${p.code}`].join('\n'),p.actor,p.at,sentAt);
  if(kind==='vehicle_transfer'||kind==='vehicle_receive')return withTelegramFooter([`${kind==='vehicle_receive'?'ĐÃ NHẬN XE':'ĐIỀU CHUYỂN XE'}${p.transfer?.ownership===false?'':' SỞ HỮU'}`,`Bsx: ${p.vehicles}`,`Loại xe: ${p.vehicle_names||'—'}`,`Cơ sở chuyển đi: ${p.transfer?.from||'—'}`,`Cơ sở nhận: ${p.transfer?.to||'—'}`,`Trạng thái: ${kind==='vehicle_receive'?'Đã nhận · Lưu kho':'Chờ cơ sở đích xác nhận nhận xe'}`,`Người thực hiện: ${p.actor}`,`Mã lượt: ${p.code}`,...(p.transfer?.note?[`Ghi chú: ${p.transfer.note}`]:[])].join('\n'),p.actor,p.at,sentAt);
  const method=p.method||'Chưa ghi nhận thanh toán';
  const vehicle=[`Bsx: ${p.renewal?.license||p.vehicles||'—'}`,`Loại xe: ${p.renewal?.vehicle_name||p.vehicle_names||'—'}`];
  const recordedVat=p.renewal_vat??0;
  const vat=p.renewal&&Number.isSafeInteger(recordedVat)&&recordedVat>0&&recordedVat<=p.renewal.amount?recordedVat:0;
  const refundedAmount=Number(p.refunded||0);
  const depositOffsetAmount=Number(p.deposit_offset||0);
  const depositAmount=Number(p.deposit||0);
  const pendingRecipient=[p.refund_pending?.bank,p.refund_pending?.account,p.refund_pending?.name].filter(Boolean).join(' · ')
    ||((p.photos||[]).some(photo=>/^return-[1-9]\d*-document-[1-9]\d*$/.test(photo.slot))?'Theo ảnh QR / hồ sơ đính kèm':'Chưa có QR/STK — cần bổ sung trước khi hoàn');
  const lines=kind==='battery_swap'?[`Khách đổi pin: ${p.customer}`,`Bsx: ${p.battery_swap?.license||p.vehicles}`,`Loại xe: ${p.battery_swap?.vehicle_name||p.vehicle_names||'—'}`,`Pin lúc nhận: ${p.battery_swap?.percentage??'—'}%`,`Phí pin dưới 20%: ${money(p.battery_swap?.fee)}`,`Đã thu: ${money(p.battery_swap?.collected)}`,`Hình thức thu: ${method}`]:kind==='return'?[`Khách trả xe: ${p.customer}`,`Biển số: ${p.vehicles||'—'}`,`Xe: ${p.vehicle_names||'—'}`,
    `Cọc: ${money(p.deposit)}`,`Quá hạn: ${money(p.return_fees?.late)}`,
    ...(p.return_fees?.repair?[`Sửa chữa: ${money(p.return_fees.repair)}`]:[]),
    ...(p.return_fees?.early_discount?[`Trả sớm: −${money(p.return_fees.early_discount)}`]:[]),
    ...(p.return_fees?.collected?[`Đã thu phí / công nợ: ${money(p.return_fees.collected)}${p.return_fees.method?' · '+p.return_fees.method:''}`]:[]),
    ...(depositOffsetAmount>0?[`Khấu trừ vào cọc: ${money(depositOffsetAmount)}`]:[]),
    `Hoàn cọc: ${money(p.refunded)}`,
    ...(p.rental_refunded?[`Hoàn tiền thuê trả sớm: ${money(p.rental_refunded)}`,`Tổng tiền hoàn: ${money(refundedAmount+p.rental_refunded)}`]:[]),
    ...(refundedAmount>0||Number(p.rental_refunded)>0
      ?[`Hình thức thanh toán: ${p.method||'Chưa xác định'}`]
      :!p.refund_pending&&depositAmount>depositOffsetAmount
        ?['Hoàn cọc: chưa ghi nhận phiếu hoàn — tick «Đã hoàn cọc» khi trả xe hoặc ghi phiếu chi sổ quỹ']
        :[]),
    ...(p.refund_pending?[`Chờ kế toán hoàn cọc: ${money(p.refund_pending.amount)}`,`Thông tin nhận hoàn: ${pendingRecipient}`]:[])]
    :kind==='renewal'?[`Khách gia hạn: ${p.customer}`,...vehicle,
      ...(p.renewal?.items?.length?p.renewal.items.map(item=>`Gia hạn ${item.license}: ${renewalPeriod(item)}${renewalDurationText(item)?` (${renewalDurationText(item)})`:''}`):[p.renewal?`Gia hạn: ${renewalPeriod(p.renewal)}${renewalDurationText(p.renewal)?` (${renewalDurationText(p.renewal)})`:''}`:'Gia hạn: Chưa đối chiếu']),
      `Phí gia hạn: ${money(p.renewal?p.renewal.amount-vat:null)} đ`,
      ...(vat?[`VAT: ${money(vat)} đ`]:[]),
      ...(Number(p.renewal?.outside_amount)>0?[`Phí thu thêm (thu ngoài): ${money(p.renewal?.outside_amount)} đ${p.renewal?.outside_name?` · ${p.renewal.outside_name}`:''}`]:[]),
      `Hình thức thanh toán: ${method}`,
      ...(p.ownership_renewal_note?[`Ghi chú: ${p.ownership_renewal_note}`]:[])]
    :[`${kind==='reservation'?'Khách đặt cọc giữ xe':kind==='handover'?'Khách nhận xe':'Khách thuê xe'}: ${p.customer}`,...vehicle,
      `Tiền thuê xe: ${money(p.rental_fee??p.total)}`,`Số ngày thuê: ${p.days??'Chưa đối chiếu'}`,
      ...(p.rental_correction?[`Khoảng thuê đã sửa: ${renewalClock(p.rental_correction.start_at)} - ${renewalClock(p.rental_correction.end_at)}`]:[]),`Tiền cọc: ${money(p.deposit)}`,
      ...(p.rental_fee!=null&&p.total!=null&&Number(p.total)!==p.rental_fee?[`Phí khác / điều chỉnh: ${money(Number(p.total)-p.rental_fee)}`]:[]),
      `Tổng tiền: ${money(p.grand_total)}`,`Hình thức thanh toán: ${method}`];
  const amounts=p.payment_amounts;
  const paymentLines=kind==='return'?[
    ...amountLine('Thu phí / công nợ theo hình thức',amounts?.return_fees),
    ...amountLine('Hoàn cọc theo hình thức',amounts?.deposit_refund),...amountLine('Hoàn tiền thuê theo hình thức',amounts?.rental_refund)]
    :kind==='renewal'?amountLine('Đã thu gia hạn',amounts?.renewal)
    :kind==='battery_swap'?amountLine('Đã thu theo hình thức',amounts?.battery_swap)
    :[...amountLine(kind==='reservation'?'Đã thu cọc giữ xe':'Đã thu tiền thuê / phí',amounts?.rental),...amountLine('Đã thu tiền cọc',amounts?.deposit)];
  lines.push(...paymentLines);
  if(p.contract_edit)lines.unshift(`SỬA LẠI HỢP ĐỒNG: ${p.contract_edit.previous_code}${p.contract_edit.previous_code!==p.contract_edit.code?` → ${p.contract_edit.code}`:''}`,`Bản sửa lưu lúc: ${telegramClock(p.contract_edit.at)}`);
  if(kind==='return')return withTelegramFooter([...lines,...(p.return_details?[`Giờ trả: ${p.return_details.returned_at.map(at=>telegramClock(at)).join(' · ')}`,
    ...(p.refund_recipient&&[p.refund_recipient.bank,p.refund_recipient.account,p.refund_recipient.name].some(Boolean)?[`Nhận hoàn cọc: ${[p.refund_recipient.bank,p.refund_recipient.account,p.refund_recipient.name].filter(Boolean).join(' · ')}`]:[]),
    ...(p.return_details.rental_refund_recipient?[`Nhận hoàn tiền thuê: ${[p.return_details.rental_refund_recipient.bank,p.return_details.rental_refund_recipient.account,p.return_details.rental_refund_recipient.name].filter(Boolean).join(' · ')}`]:[]),
    ...(p.return_details.note?[`Ghi chú: ${p.return_details.note}`]:[])]:[]),`HĐ: ${p.code}`].join('\n'),p.actor,p.at,sentAt);
  // Mọi loại tin (thuê / cọc giữ / nhận xe / gia hạn / đổi pin…): cuối = NV xuất tin, rồi Thời gian.
  return withTelegramFooter([...lines,`Cơ sở: ${p.store}`,`Hợp đồng: ${p.code}`,`Nhân viên làm hợp đồng: ${p.contract_staff||'Chưa ghi nhận'}`,
    ...(['rental','renewal'].includes(kind)?[
      ...(p.customer_source===undefined?[]:[`Nguồn khách: ${p.customer_source||'Chưa ghi nhận'}`]),
      ...(p.source_staff||p.customer_source===undefined?[`Người có nguồn khách: ${p.source_staff||'Chưa ghi nhận'}`]:[]),
    ]:[]),
    ...(!['rental','reservation'].includes(kind)?[`Người thực hiện: ${p.actor}`]:[])].join('\n'),p.actor,p.at,sentAt);
}
export function notificationHash(kind:ContractEventType,p:NotificationPayload) {
  // Delivery timestamps and the operator clicking Send do not make identical content a new message.
  const {at: _at,actor: _actor,...content}=p;
  void _at;void _actor;
  const canonical=(value:unknown):unknown=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>[key,canonical(item)])):value;
  return createHash('sha256').update(JSON.stringify(canonical({kind,...content}))).digest('hex');
}
/** A display upgrade must not unlock another send for a legacy delivered
 * snapshot. New snapshots hash amounts so real split corrections still count. */
export function notificationContentMatches(kind:ContractEventType,current:NotificationPayload,saved:NotificationPayload,savedHash?:string|null) {
  const expected=savedHash||notificationHash(kind,saved);
  if(notificationHash(kind,current)===expected)return true;
  const legacy={...current};
  if(!Object.hasOwn(saved,'payment_amounts'))delete legacy.payment_amounts;
  if(!Object.hasOwn(saved,'customer_source'))delete legacy.customer_source;
  if(!Object.hasOwn(saved,'source_staff'))delete legacy.source_staff;
  if(!Object.hasOwn(saved,'renewal_vat'))delete legacy.renewal_vat;
  return notificationHash(kind,legacy)===expected;
}
export interface CachedPhotoRow extends Attachment {
  revision?:string;data_bytes?:number|null;has_source?:boolean;active_plate?:boolean;
}
export interface NotificationReadCache {
  baseOrder?:Record<string,any>|null;
  approvedTransactions?:any[];
  contractPhotos?:CachedPhotoRow[];
  photoMetaBySlot?:Map<string,CachedPhotoRow>;
}
export async function notificationPhotos(db:Database,orderId:number,phases:string[],cache?:NotificationReadCache):Promise<Attachment[]> {
  // Queue only slot / Cloudinary refs. Embedding multi-MB base64 blobs here made finalize roll back
  // under statement_timeout when staff attached hồ sơ photos. Dispatch reloads bytes by slot.
  const rawPatterns=phases.map(phase=>`^${phase}-(?:[1-9][0-9]{0,14}|video-[1-3]|document-[1-9][0-9]{0,14})(?:-extra-[1-9][0-9]{0,14})?$`)
    .concat(phases.includes('rental')?['^rental-signed-[1-9][0-9]{0,14}$','^(driver-license|customer-id-front|customer-id-back|customer-driver-license)(-extra-[1-9][0-9]{0,14})?$']:[]);
  let rows:Attachment[];
  if(cache){
    if(!cache.contractPhotos){
      const all=(await db.query(`SELECT slot,mime_type,NULL::text AS bytes,cloudinary_public_id,cloudinary_cloud_name,cloudinary_version,object_bucket,object_key,object_etag,
        xmin::text AS revision,octet_length(data) AS data_bytes,
        (data IS NOT NULL OR (cloudinary_public_id IS NOT NULL AND cloudinary_cloud_name IS NOT NULL) OR (object_bucket IS NOT NULL AND object_key IS NOT NULL AND object_etag IS NOT NULL)) AS has_source,
        EXISTS (SELECT 1 FROM himoto.order_vehicle_details d WHERE d.order_id=$1 AND d.vehicle_id::text=substring(regexp_replace(slot,'-extra-[1-9][0-9]{0,14}$','') from 7) AND d.deleted_at IS NULL) AS active_plate
        FROM himoto.management_record_photos WHERE entity_type='contracts' AND entity_id=$1 ORDER BY slot`,[orderId])).rows as CachedPhotoRow[];
      cache.contractPhotos=all;
      cache.photoMetaBySlot=new Map(all.map(row=>[String(row.slot),row]));
    }
    const regexes=rawPatterns.map(pattern=>new RegExp(pattern));
    const includePlates=phases.includes('rental');
    rows=cache.contractPhotos.filter(row=>regexes.some(re=>re.test(row.slot))||(includePlates&&/^plate-[1-9][0-9]{0,14}$/.test(row.slot.replace(/-extra-[1-9][0-9]{0,14}$/,''))&&row.active_plate===true))
      .map(({slot,mime_type,bytes,cloudinary_public_id,cloudinary_cloud_name,cloudinary_version,object_bucket,object_key,object_etag})=>({slot,mime_type,bytes,cloudinary_public_id,cloudinary_cloud_name,cloudinary_version,object_bucket,object_key,object_etag}));
  }else{
    rows=(await db.query(`SELECT slot,mime_type,NULL::text AS bytes,cloudinary_public_id,cloudinary_cloud_name,cloudinary_version,object_bucket,object_key,object_etag
      FROM himoto.management_record_photos WHERE entity_type='contracts' AND entity_id=$1 AND
        (slot ~ ANY($2::text[]) OR ($3 AND regexp_replace(slot,'-extra-[1-9][0-9]{0,14}$','') ~ '^plate-[1-9][0-9]{0,14}$' AND EXISTS
          (SELECT 1 FROM himoto.order_vehicle_details d WHERE d.order_id=$1 AND d.vehicle_id::text=substring(regexp_replace(slot,'-extra-[1-9][0-9]{0,14}$','') from 7) AND d.deleted_at IS NULL))) ORDER BY slot`,
      [orderId,rawPatterns,phases.includes('rental')])).rows as Attachment[];
  }
  // Preserve the legacy payload shape/hash when an attachment has no object reference.
  const photos=rows.map<Attachment>(({object_bucket,object_key,object_etag,...photo})=>object_key?{...photo,object_bucket,object_key,object_etag}:photo)
    .filter(photo=>photo.slot.startsWith('plate-')||isContractTransactionPhoto(photo.slot));
  photos.sort((a,b)=>{
    const rank=(slot:string)=>slot==='driver-license'?1000:CONTRACT_CUSTOMER_PHOTO_SLOTS.some(p=>p.key===slot)?1001:slot.startsWith('plate-')?999:phases.findIndex(phase=>slot.startsWith(`${phase}-`));
    return rank(a.slot)-rank(b.slot)||a.slot.localeCompare(b.slot,'en',{numeric:true});
  });
  const seen=new Set<string>();
  return photos.filter(photo=>{
    const key=photo.mime_type+':'+(photo.object_key?`${photo.object_bucket}/${photo.object_key}/${photo.object_etag}`:photo.cloudinary_public_id?`${photo.cloudinary_cloud_name}/${photo.cloudinary_public_id}/${photo.cloudinary_version}`:`slot:${photo.slot}`);
    if(seen.has(key))return false;seen.add(key);return true;
  });
}
/** Resolve photo bytes at Telegram send time for queue rows that only stored slot refs. */
export async function hydrateNotificationPhotos(db:Database,orderId:number|null,photos:Attachment[]):Promise<Attachment[]> {
  if(!orderId||!photos.length)return photos;
  const need=photos.filter(photo=>!photo.object_key&&!photo.cloudinary_public_id&&!photo.bytes).map(photo=>photo.slot);
  if(!need.length)return photos;
  const rows=await db.query(`SELECT slot,mime_type,encode(data,'base64') AS bytes,cloudinary_public_id,cloudinary_cloud_name,cloudinary_version,object_bucket,object_key,object_etag
    FROM himoto.management_record_photos WHERE entity_type='contracts' AND entity_id=$1 AND slot=ANY($2::text[])`,[orderId,need]);
  const bySlot=new Map(rows.rows.map(row=>[String(row.slot),row as Attachment]));
  return photos.map(photo=>{
    if(photo.object_key||photo.cloudinary_public_id||photo.bytes)return photo;
    const loaded=bySlot.get(photo.slot);
    return loaded?{...photo,...loaded}:photo;
  });
}
export async function vehicleSwapFees(db:Database,orderId:number,swapId:number) {
  return notificationPaymentAmounts((await db.query(`SELECT t.value,t.payment_method,${notificationPaymentMethodSql} AS method
      FROM himoto.transactions t WHERE t.order_id=$1 AND t.object_id=$2 AND t.object_type='vehicle_swap'
      AND t.name='order:extra' AND t.status='approved' AND t.type='in'`,[orderId,swapId])).rows);
}
export async function notificationPayload(db:Database,orderId:number,kind:ContractEventType,actorId:number,phases:string[],renewal?:RenewalNotice,cache?:NotificationReadCache):Promise<NotificationPayload&{store_id:number}> {
  const returnIds=kind==='return'?phases.map(phase=>phase.match(/^return-([1-9]\d*)$/)?.[1]).filter(Boolean):[];
  const swapId=kind==='battery_swap'?phases[0]?.match(/^battery-swap-([1-9]\d*)$/)?.[1]:undefined;
  const swapLabels=contractVehicleLabelSource('ARRAY[$2::bigint]'),labels=contractVehicleLabelSource('ARRAY[$1::bigint]'),fleet=contractVehicleReadSource();
  const swap=swapId?(await db.query(`SELECT s.*,v.license,v.name AS vehicle_name FROM himoto.management_contract_battery_swaps s JOIN ${swapLabels} v ON v.id=s.vehicle_id WHERE s.id=$1 AND s.order_id=$2 AND s.status='confirmed'`,[swapId,orderId])).rows[0]:undefined;
  if(kind==='battery_swap'&&!swap)throw Error('Không tìm thấy lượt đổi pin đã xác nhận.');
  const loadOrder=async(ids:string[]|null)=>(await db.query(`SELECT o.store_id,COALESCE(NULLIF(o.contract_number,''),o.draft_reference,'#'||o.id::text) AS code,
    COALESCE(NULLIF(trim(o.customer_name),''),NULLIF(trim(c.name),''),'') AS customer,COALESCE(NULLIF(trim(o.customer_phone),''),NULLIF(trim(c.phone),''),'') AS phone,
    s.store_name AS store,u.name AS actor,${OWNERSHIP_ORDER_SQL} AS ownership,
    COALESCE(NULLIF(trim(o.draft_payload->'management_composer'->'profile'->>'staff_name'),''),
      NULLIF(trim(o.draft_payload->'management_composer'->'draft'->>'staff_name'),''),
      (SELECT full_name FROM himoto.staff_profiles WHERE id::text=o.draft_payload->'management_composer'->'draft'->>'staff_id'),
      (SELECT full_name FROM himoto.staff_account_attribution WHERE user_id=o.contract_responsible_user_id ORDER BY CASE WHEN store_id=o.store_id THEN 0 ELSE 1 END,id LIMIT 1),
      -- Prefer the login account tied to the contract, then who issued it, then the viewer sending Telegram.
      (SELECT name FROM himoto.users WHERE id=o.contract_responsible_user_id),
      (SELECT name FROM himoto.users WHERE o.draft_payload#>>'{management_composer,finalized,actor_id}' ~ '^[1-9][0-9]{0,14}$'
        AND id=(o.draft_payload#>>'{management_composer,finalized,actor_id}')::bigint),
      NULLIF(trim(u.name),'')) AS contract_staff,
    COALESCE(NULLIF(trim(o.customer_source),''),NULLIF(trim(o.draft_payload#>>'{management_composer,draft,customer_source}'),''),'') AS customer_source,
    COALESCE(NULLIF(trim(o.draft_payload#>>'{management_composer,profile_attribution,TLS,name}'),''),
      NULLIF(trim(o.draft_payload#>>'{management_composer,sales_attribution,TLS,name}'),''),
      (SELECT full_name FROM himoto.staff_profiles WHERE id=CASE WHEN source_staff.tls_id ~ '^[1-9][0-9]{0,14}$' THEN source_staff.tls_id::bigint END),
      CASE WHEN source_staff.tls_id IS NULL AND upper(trim(COALESCE(NULLIF(o.customer_source,''),o.draft_payload#>>'{management_composer,draft,customer_source}',''))) NOT IN ('TLS','TELESALE','TELESALES')
        THEN COALESCE(NULLIF(trim(o.draft_payload#>>'{management_composer,profile_attribution,NVKD,name}'),''),
          NULLIF(trim(o.draft_payload#>>'{management_composer,sales_attribution,NVKD,name}'),''),
          NULLIF(trim(o.draft_payload#>>'{management_composer,profile,sales_staff_name}'),''),
          NULLIF(trim(o.draft_payload#>>'{management_composer,draft,sales_staff_name}'),''),
          (SELECT full_name FROM himoto.staff_profiles WHERE id=CASE WHEN source_staff.sales_id ~ '^[1-9][0-9]{0,14}$' THEN source_staff.sales_id::bigint END)) END
    ) AS source_staff,
    o.total::text,${rentalPaidSql()} AS rental_paid,o.total_rental_fees,o.first_deposit_amount,o.additional_deposit_amount,o.rent_at,o.return_at,o.draft_payload,
    NOT EXISTS(SELECT 1 FROM himoto.order_vehicle_details d WHERE d.order_id=o.id AND d.deleted_at IS NULL AND NOT(d.id=ANY($3::bigint[]))) AS return_covers_order,
    vehicle_labels.vehicles,vehicle_labels.vehicle_names
    FROM himoto.orders o LEFT JOIN himoto.customers c ON c.id=o.customer_id LEFT JOIN himoto.stores s ON s.id=o.store_id LEFT JOIN himoto.users u ON u.id=$2
    CROSS JOIN LATERAL (SELECT
      COALESCE(NULLIF(o.draft_payload#>>'{management_composer,profile,tls_staff_id}',''),NULLIF(o.draft_payload#>>'{management_composer,draft,tls_staff_id}','')) AS tls_id,
      COALESCE(NULLIF(o.draft_payload#>>'{management_composer,profile,sales_staff_id}',''),NULLIF(o.draft_payload#>>'{management_composer,draft,sales_staff_id}','')) AS sales_id
    ) source_staff
    ${depositLateral()}
    -- Resolve scoped vehicle labels once for both fields. The security-definer
    -- source checks contract access across the fleet and is expensive to repeat.
    LEFT JOIN LATERAL (
      SELECT string_agg(DISTINCT COALESCE(NULLIF(v.license,''),v.name),', ') AS vehicles,
        string_agg(DISTINCT v.name,', ') AS vehicle_names
      FROM himoto.order_vehicle_details d JOIN ${labels} v ON v.id=d.vehicle_id
      WHERE d.order_id=o.id AND d.deleted_at IS NULL AND ($3::bigint[] IS NULL OR d.id=ANY($3))
    ) vehicle_labels ON true
    WHERE o.id=$1 AND o.deleted_at IS NULL`,[orderId,actorId,ids])).rows[0];
  let o:Record<string,any>|undefined;
  if(returnIds.length){
    o=await loadOrder(returnIds as string[]);
  }else if(cache){
    if(cache.baseOrder===undefined)cache.baseOrder=(await loadOrder(null))??null;
    o=cache.baseOrder??undefined;
  }else{
    o=await loadOrder(null);
  }
  if(!o)throw Error('Không tạo được thông báo hợp đồng.');
  if(kind==='vehicle_swap'){
    const id=phases.length===1?phases[0].match(/^vehicle-swap-([1-9]\d{0,14})$/)?.[1]:undefined;
    const changed=id?(await db.query(`SELECT w.created_at,old.license AS from_license,old.name AS from_name,
      next.license AS to_license,next.name AS to_name,u.name AS actor
      FROM himoto.management_contract_vehicle_swaps w JOIN ${fleet} old ON old.id=w.from_vehicle_id
      JOIN ${fleet} next ON next.id=w.to_vehicle_id LEFT JOIN himoto.users u ON u.id=w.actor_id
      WHERE w.id=$1 AND w.order_id=$2`,[id,orderId])).rows[0]:undefined;
    if(!changed)throw Error('Không tìm thấy lượt đổi xe của hợp đồng.');
    const fees=await vehicleSwapFees(db,orderId,Number(id));
    // actor = tài khoản đang gửi Telegram (JOIN users $2); người đổi xe vẫn hiện qua Người thực hiện nếu khác.
    return {store_id:Number(o.store_id),code:o.code,customer:o.customer,phone:o.phone,store:o.store,actor:o.actor||changed.actor||'',
      vehicles:changed.to_license||'',vehicle_names:changed.to_name||'',total:o.total,at:requireTelegramTimestamp(changed.created_at,'Thời gian đổi xe'),
      photos:await notificationPhotos(db,orderId,phases,cache),vehicle_swap:{from_license:changed.from_license||'',from_name:changed.from_name||'',to_license:changed.to_license||'',to_name:changed.to_name||'',...(fees.length?{fees}:{})}};
  }
  const loadTransactions=async()=>(await db.query(`SELECT t.id,t.name,t.type,t.value,t.created_at,t.order_item_id,t.payment_method,r.renewal_payload,
    ${notificationPaymentMethodSql} AS method
    FROM himoto.transactions t LEFT JOIN himoto.management_contract_payments r ON r.transaction_id=t.id WHERE t.order_id=$1 AND t.status='approved' ORDER BY t.created_at,t.id`,[orderId])).rows;
  let tx:any[];
  if(cache){
    if(!cache.approvedTransactions)cache.approvedTransactions=await loadTransactions();
    tx=cache.approvedTransactions;
  }else{
    tx=await loadTransactions();
  }
  const draft=o.draft_payload?.management_composer?.draft;
  const composer=o.draft_payload?.management_composer;
  const edits=[...(Array.isArray(composer?.contract_edits)?composer.contract_edits:[]),...(Array.isArray(composer?.full_contract_edits)?composer.full_contract_edits:[]),...(Array.isArray(composer?.rental_terms_history)?composer.rental_terms_history:[])];
  const lastEdit=edits.filter(edit=>telegramTimestamp(edit.at)).sort((a,b)=>Date.parse(telegramTimestamp(b.at)!)-Date.parse(telegramTimestamp(a.at)!))[0];
  const previousCode=[...(Array.isArray(composer?.contract_edits)?composer.contract_edits:[])].reverse().find(edit=>edit.before?.contract_number)?.before.contract_number||o.code;
  const renewalNote=kind==='renewal'&&o.ownership===true&&renewal
    ? String((renewal as RenewalNotice & {note?:string}).note ||
      (Array.isArray(composer?.versions)?composer.versions.find((v:{kind:string;version:number})=>v.kind==='renewal'&&v.version===renewal.version)?.note:'') || '').trim() : '';
  const isDeposit=(name:string)=>/^order:deposit(?::|$)/.test(name)||name==='order:additional_deposit';
  const depositTx=tx.filter(t=>['in','addon'].includes(t.type)&&isDeposit(t.name));
  const refunds=tx.filter(t=>t.type==='out'&&/^(order:deposit_refund$|order:complete:)/.test(t.name));
  const depositOffsets=tx.filter(t=>t.type==='out'&&t.name==='order:deposit_offset');
  const settlement=kind==='return'&&Array.isArray(composer?.return_settlements)?composer.return_settlements.findLast((entry:{item_ids:number[]})=>Array.isArray(entry.item_ids)&&entry.item_ids.length===returnIds.length&&entry.item_ids.every(id=>returnIds.includes(String(id)))):undefined;
  const linkedOffsets=new Set((settlement?.offset_transaction_ids||[]).map(Number));
  const eventDepositOffset=depositOffsets.filter(t=>linkedOffsets.has(Number(t.id))||returnIds.includes(String(t.order_item_id))).reduce((sum,t)=>sum+Number(t.value),0);
  const linkedRefunds = new Set([settlement?.refund_transaction_id,...(settlement?.refund_transaction_ids || [])].map(Number));
  const linkedRefund = refunds.some(t=>linkedRefunds.has(Number(t.id)));
  // New correction vouchers keep the return item even when the original voucher is cancelled.
  const eventRefunds=refunds.filter(t=>linkedRefunds.has(Number(t.id))||returnIds.includes(String(t.order_item_id))||
    settlement?.refund_transaction_id==null&&t.order_item_id==null);
  const rentalRefunds=kind==='return'?tx.filter(t=>t.type==='out'&&t.name==='order:rental_refund'):[];
  const eventRentalRefunds=rentalRefunds.filter(t=>o.return_covers_order||Number(t.id)===Number(settlement?.rental_refund_transaction_id)
    ||t.order_item_id!=null&&returnIds.includes(String(t.order_item_id)));
  const feeReceipts=settlement?tx.filter(t=>t.type!=='out'&&settlement.transaction_ids?.includes(Number(t.id))):[];
  const adjustments=kind==='return'&&Array.isArray(composer?.return_adjustments)?composer.return_adjustments.filter((entry:{item_id:number})=>returnIds.includes(String(entry.item_id))):[];
  const corrected=kind==='return'&&Array.isArray(composer?.return_corrections)&&composer.return_corrections.some((entry:{item_ids:number[]})=>entry.item_ids?.some(id=>returnIds.includes(String(id))));
  const rental=tx.filter(t=>['in','addon'].includes(t.type)&&!isDeposit(t.name));
  // Date changes are not receipts. Only an explicitly associated renewal receipt supplies a payment method.
  const renewalTx=renewal?tx.filter(t=>['in','addon'].includes(t.type)&&Number(t.value)>0&&(
    renewal.transaction_id!==undefined?Number(t.id)===Number(renewal.transaction_id)
      :renewal.version!==undefined?Number(t.renewal_payload?.version)===Number(renewal.version)&&sameRenewalPeriod(t.renewal_payload||{},renewal)
        :t.renewal_payload&&t.renewal_payload.version===undefined&&
          telegramTimestamp(t.renewal_payload.return_at)!==null&&telegramTimestamp(t.renewal_payload.return_at)===telegramTimestamp(renewal.return_at)&&t.renewal_payload.license===renewal.license)):[];
  // Rental/handover: cọc + thuê. Reservation (cọc giữ xe) records advance as order:rental_fees, not order:deposit.
  const selected=kind==='battery_swap'?tx.filter(t=>Number(t.id)===Number(swap?.transaction_id)):kind==='return'?[...eventRefunds,...eventRentalRefunds]:kind==='renewal'?renewalTx
    :kind==='reservation'?rental:[...depositTx,...rental];
  // Native issue snapshots retain exact original receipt IDs. Later renewals
  // must not change the amount split shown on the original rental event.
  const originalIds=Array.isArray(composer?.finalized?.transaction_ids)?new Set(composer.finalized.transaction_ids.map(Number)):null;
  const originalRental=originalIds?rental.filter(t=>originalIds.has(Number(t.id))):rental;
  const originalDeposit=originalIds?depositTx.filter(t=>originalIds.has(Number(t.id))):depositTx;
  const paymentAmounts:NotificationPaymentAmounts=kind==='return'?{
    deposit_refund:notificationPaymentAmounts(eventRefunds),rental_refund:notificationPaymentAmounts(eventRentalRefunds),return_fees:notificationPaymentAmounts(feeReceipts)}
    :kind==='renewal'?{renewal:notificationPaymentAmounts(renewalTx)}
    :kind==='battery_swap'?{battery_swap:notificationPaymentAmounts(selected)}
    :{rental:notificationPaymentAmounts(originalRental),deposit:notificationPaymentAmounts(originalDeposit)};
  const methods=(rows:typeof tx)=>[...new Set(rows.map(t=>String(t.method)).filter(method=>method&&method!=='Chưa xác định'))].sort().join(', ');
  const fee=o.total_rental_fees==null?null:Number(o.total_rental_fees);
  const deposit=o.first_deposit_amount==null&&o.additional_deposit_amount==null?null:Number(o.first_deposit_amount||0)+Number(o.additional_deposit_amount||0);
  const rentalFee=fee??(o.total==null?null:Number(o.total));
  const start=telegramTimestamp(draft?.start_date||o.rent_at);
  const end=telegramTimestamp(draft?.end_date||o.return_at);
  if(['rental','reservation','handover'].includes(kind)) {
    if(draft?.start_date&&!start)requireTelegramTimestamp(draft.start_date,'Ngày thuê trong hồ sơ hợp đồng');
    if(draft?.end_date&&!end)requireTelegramTimestamp(draft.end_date,'Ngày trả trong hồ sơ hợp đồng');
  }
  const duration=start&&end?Math.ceil((new Date(end).getTime()-new Date(start).getTime())/86400000):NaN;
  const effectiveDeposit=kind==='return'?depositTx.reduce((sum,t)=>sum+Number(t.value),0):deposit;
  const heldDeposit=Math.max(Number(effectiveDeposit||0)-refunds.reduce((sum,t)=>sum+Number(t.value),0)-depositOffsets.reduce((sum,t)=>sum+Number(t.value),0),0);
  const earlyDiscount=(Array.isArray(composer?.return_adjustments)?composer.return_adjustments:[]).reduce((sum:number,a:{early_discount?:number})=>sum+Number(a.early_discount||0),0);
  const rentalRefunded=rentalRefunds.reduce((sum,t)=>sum+Number(t.value),0);
  const rentalPaid=o.rental_paid==null?null:Number(o.rental_paid);
  const total=o.total==null?null:Number(o.total);
  const remaining=total===null||rentalPaid===null?null:Math.max(total-rentalPaid,0);
  const rentalRefundable=total===null||rentalPaid===null?0:Math.max(Math.min(earlyDiscount-rentalRefunded,rentalPaid-total),0);
  const pendingAmount=pendingReturnRefund(heldDeposit,rentalRefundable,remaining);
  const pendingRefund=kind==='return'&&settlement?.refund_deferred&&pendingAmount>0
    ?{...(settlement.recipient||{}),amount:pendingAmount}:undefined;
  const vat=kind==='renewal'&&renewal?renewalVatFromNote(renewal.note,renewal.amount):0;
  return {store_id:Number(o.store_id),code:o.code,customer:o.customer,phone:o.phone,store:o.store,actor:o.actor,contract_staff:o.contract_staff||'',...(['rental','renewal'].includes(kind)?{customer_source:o.customer_source||'',source_staff:renewal?.revenue_source?.name||o.source_staff||''}:{}),vehicles:o.vehicles||'',vehicle_names:o.vehicle_names||'',total:o.total,
    at:new Date().toISOString(),photos:await notificationPhotos(db,orderId,phases,cache),days:Number.isFinite(duration)&&duration>0?duration:null,
    payment_amounts:paymentAmounts,
    ...(vat?{renewal_vat:vat}:{}),
    ...(['rental','reservation','handover'].includes(kind)&&lastEdit?{contract_edit:{at:String(lastEdit.at),previous_code:String(previousCode),code:String(o.code)}}:{}),
    ...(!['return','renewal','battery_swap'].includes(kind)&&composer?.rental_terms_history?.length?{rental_correction:{request_id:composer.rental_terms_history.at(-1).request_id,start_at:requireTelegramTimestamp(start,'Ngày thuê trong hồ sơ hợp đồng'),end_at:requireTelegramTimestamp(end,'Ngày trả trong hồ sơ hợp đồng')}}:{}),
    ...(renewalNote?{ownership_renewal_note:renewalNote}:{}),
    ...(corrected?{return_details:{note:String(settlement?.note||''),returned_at:[...new Set<string>(adjustments.map((a:{actual_return_at:string})=>a.actual_return_at))].sort(),...(eventRentalRefunds.length&&settlement?.rental_refund_recipient?.account?{rental_refund_recipient:settlement.rental_refund_recipient}:{})}}:{}),
    deposit:effectiveDeposit,rental_fee:rentalFee,grand_total:o.total==null||deposit===null?null:Number(o.total)+deposit,
    refunded:eventRefunds.reduce((sum,t)=>sum+Number(t.value),0),...(eventDepositOffset>0?{deposit_offset:eventDepositOffset}:{}),method:methods(selected),deposit_method:methods(depositTx),...(renewal?{renewal}:{}),...(pendingRefund?{refund_pending:pendingRefund}:{}),
    ...(eventRentalRefunds.length?{rental_refunded:eventRentalRefunds.reduce((sum,t)=>sum+Number(t.value),0)}:{}),
    ...(adjustments.length?{return_fees:{returned_at:adjustments.map((entry:{actual_return_at:string})=>entry.actual_return_at).sort().at(-1),late:adjustments.reduce((sum:number,entry:{late_fee?:number;fee:number;repair_fee?:number;early_discount?:number})=>sum+Number(entry.late_fee??Math.max(entry.fee+(entry.early_discount||0)-(entry.repair_fee||0),0)),0),repair:adjustments.reduce((sum:number,entry:{repair_fee?:number})=>sum+Number(entry.repair_fee||0),0),early_discount:adjustments.reduce((sum:number,entry:{early_discount?:number})=>sum+Number(entry.early_discount||0),0),collected:feeReceipts.reduce((sum,t)=>sum+Number(t.value),0),method:methods(feeReceipts)}}:{}),...(linkedRefund&&settlement?.recipient?.account?{refund_recipient:settlement.recipient}:{}),
    ...(swap?{battery_swap:{percentage:Number(swap.battery_percent),fee:Number(swap.fee),collected:selected.reduce((sum,t)=>sum+Number(t.value),0),license:swap.license,vehicle_name:swap.vehicle_name}}:{})};
}
