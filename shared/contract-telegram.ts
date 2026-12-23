import { hasPermission,type PermissionAccount } from './access-permissions';

export type ContractEventType = 'rental'|'reservation'|'handover'|'return'|'renewal'|'battery_swap'|'vehicle_swap';
export function canSendContractEvent(user:PermissionAccount,kind:ContractEventType) {
  return hasPermission(user,kind==='renewal'||kind==='battery_swap'?'contracts.renew':kind==='return'||kind==='vehicle_swap'?'contracts.return':kind==='rental'||kind==='reservation'?'contracts.draft':'contracts.finalize');
}
export const CONTRACT_EVENT_LABELS:Record<ContractEventType,string> = {rental:'Thuê xe',reservation:'Nhận cọc giữ xe',handover:'Giao xe',return:'Trả xe',renewal:'Gia hạn',battery_swap:'Đổi pin',vehicle_swap:'Đổi xe'};
export const NOTICE_STATUS_LABELS:Record<string,string> = {manual:'Chờ bấm gửi',awaiting_config:'Chờ cấu hình nhóm / bot',pending:'Đang chờ gửi',sending:'Đang gửi / cần kiểm tra nếu kéo dài',sent:'Telegram đã nhận tin và ảnh',failed:'Gửi thất bại',unknown:'Chưa xác định — kiểm tra nhóm trước khi gửi lại',retracted:'Đã thu hồi Telegram',retracting:'Đang thu hồi Telegram',retraction_failed:'Chưa thu hồi đủ tin Telegram'};
export interface ContractTelegramAttachment {
  slot:string;mime_type:string;label:string;
  revision?:string;bytes?:number|null;updated_at?:string;readable?:boolean;blocked_reason?:string|null;
}
export interface ContractTelegramEvent {
  key:string;kind:ContractEventType;label:string;phases:string[];text:string;hash:string;photo_count:number;video_count?:number;
  status:string|null;sent_at:string|null;can_send:boolean;unchanged:boolean;
  preparation_error?:string;
  permission_error?:string;
  notice_id?:string;delivery_error?:string|null;can_retry_confirmed_absent?:boolean;delivery_message_count?:number;
  can_resume?:boolean;delivery_attachment_count?:number;delivery_error_description?:string;
  can_update_summary?:boolean;
  delivery_contract_code?:string;
  delivery_batch_count?:number;
  delivery_album_index?:number;delivery_album_total?:number;
  delivery_started_at?:string|null;delivery_updated_at?:string|null;delivery_retry_at?:string|null;
  destination_label?:string;
  renewal_receipt_ids?:number[];
  renewal_receipts_cancelled?:boolean;
  archived_renewal?:boolean;
  attachments?:ContractTelegramAttachment[];
  deliveries?:ContractTelegramDelivery[];
}
export interface ContractTelegramDelivery {
  id:string;sent_at:string|null;message_count:number;text:string;can_retract:boolean;blocked_reason:string;
  expires_at:string|null;retraction_state:string|null;retraction_reason?:string;retracted_at?:string;
}
export interface DeliveryUpdate {
  notice_id: string;
  status: 'pending' | 'sending';
  delivery_message_count: number;
  delivery_updated_at: string | null;
  delivery_retry_at: string | null;
  delivery_batch_count: number;
  delivery_album_index?:number;delivery_album_total?:number;
}
export interface DeliverySnapshot { active: DeliveryUpdate[] }
export function isDeliverySnapshot(value: unknown): value is DeliverySnapshot {
  const active = (value as DeliverySnapshot | null)?.active;
  return Array.isArray(active) && active.every(item => item && typeof item.notice_id === 'string'
    && ['pending','sending'].includes(item.status)
    && [item.delivery_message_count,item.delivery_batch_count,item.delivery_album_index??0,item.delivery_album_total??0].every(n => Number.isSafeInteger(n) && n >= 0)
    && [item.delivery_updated_at,item.delivery_retry_at].every(s => s === null || typeof s === 'string' && Number.isFinite(Date.parse(s))));
}
export function deliveryAlbumLabel(event:ContractTelegramEvent) {
  const index=event.delivery_album_index,total=event.delivery_album_total;
  if(event.status!=='sending' || !index || !total || index>total || (event.delivery_batch_count??0)<2)return '';
  // The remaining plan can change if a large album splits by bytes or a cached file is rejected.
  return `Đang gửi album ${index}/${total}${index<total?' (dự kiến)':''}`;
}
export function trackingDelivery(state?: ContractTelegramState | null) {
  return !!state?.events.some(e => e.notice_id && (e.status === 'pending' || e.status === 'sending'))
    && !state.events.some(e => e.status === 'retracting' || e.deliveries?.some(d => ['pending','processing'].includes(d.retraction_state || '')));
}
// Keep the original preview during an active send. A new or completed notice
// needs a fresh full review, including the current permissions and actions.
export function mergeDelivery(state: ContractTelegramState, snapshot: DeliverySnapshot): ContractTelegramState | null {
  const active = new Map(snapshot.active.map(item => [item.notice_id,item]));
  const pending = state.events.filter(e => e.status === 'pending' || e.status === 'sending');
  if (!pending.length || pending.length !== active.size || pending.some(e => !active.has(e.notice_id || ''))) return null;
  return { ...state, events: state.events.map(e => {
    const update = active.get(e.notice_id || '');
    return update && (e.status === 'pending' || e.status === 'sending') ? { ...e, ...update } : e;
  }) };
}

export interface ContractTelegramState {auto_enabled:boolean;events:ContractTelegramEvent[];next_renewal_version:number}
