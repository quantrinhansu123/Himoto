import { photoDeadline, slowUplink, transferPhoto, transferLabel, type ReportTransfer } from '../../../shared/photo-transfer';
import type { BrowserVideoReceipt, VideoProgressCallback } from './video-media';
import { abortTimeout } from '@/lib/abort-signal';
import { withRequestDeadline } from '@/lib/request-deadline';
import { isSupplementalPhotoSlot,photoBaseSlot } from './photo-slot-groups';
import { VEHICLE_DOCUMENT_SLOTS } from '../../../shared/vehicle-profile-fields';
export { VEHICLE_DOCUMENT_SLOTS };
export { MAX_VIDEO_BYTES } from './video-media';
export type MediaUploadReceipt = CloudUploadReceipt | BrowserVideoReceipt;
export type PhotoEntity = 'customers' | 'contracts' | 'vehicles';
type VehicleDocumentBaseSlot = typeof VEHICLE_DOCUMENT_SLOTS[number]['key'];
export type VehicleDocumentSlot = VehicleDocumentBaseSlot | `${VehicleDocumentBaseSlot}-extra-${number}`;
export const isVehicleDocumentSlot = (slot: string): slot is VehicleDocumentSlot => VEHICLE_DOCUMENT_SLOTS.some(item => item.key === slot || isSupplementalPhotoSlot(slot)&&item.key===photoBaseSlot(slot));
export const VEHICLE_TRANSFER_PHOTO_SLOT = (eventId: number, kind: 'transfer' | 'receive' = 'transfer') => `${kind}-${eventId}-1`;
export const vehicleTransferPhotoSlots = (eventId: number, kind: 'transfer' | 'receive' = 'transfer') =>
  [{ key: VEHICLE_TRANSFER_PHOTO_SLOT(eventId, kind), label: kind === 'receive' ? 'Ảnh nhận xe' : 'Ảnh chuyển xe' }];
export interface PhotoSlot { key: string; label: string }
export interface SavedPhoto { slot: string; upload_id?: string|null; updated_at: string; mime_type?: string }
export type PendingPhotos = Record<string, File>;
export const CUSTOMER_PHOTO_SLOTS: PhotoSlot[] = [{ key: 'id_front', label: 'CCCD mặt trước' }, { key: 'id_back', label: 'CCCD mặt sau' }];
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
import { MAX_VIDEO_BYTES, normalizeVideoFile } from './video-media';
export const isVideoSlot = (slot:string) => /-video-[1-3]$/.test(slot);
export interface CloudUploadReceipt { public_id: string; version: number; signature: string; resource_type?: 'video' }
const uploads = new WeakMap<File, { id: string; promise: Promise<CloudUploadReceipt> }>();
// Session-scoped SHA-256 content dedup avoids re-uploading identical bytes if re-selected.
const contentReceipts = new Map<string, CloudUploadReceipt>();
async function fileSha256(file: File): Promise<string | null> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return null;
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}
function rememberContentReceipt(hash: string | null, receipt: CloudUploadReceipt) {
  if (!hash) return;
  if (contentReceipts.has(hash)) contentReceipts.delete(hash);
  contentReceipts.set(hash, receipt);
  while (contentReceipts.size > 120) {
    const oldest = contentReceipts.keys().next().value;
    if (!oldest) break;
    contentReceipts.delete(oldest);
  }
}
// Bind draft operations to the actual File, never a slot that a user can replace.
const draftIds=new WeakMap<File,string>();
const draftCleanup=new WeakMap<File,()=>Promise<void>>();
export function trackDraftPhoto(file:File,cleanup:()=>Promise<void>,receipt?:CloudUploadReceipt,draftId?:string){
  if(draftId)draftIds.set(file,draftId);
  draftCleanup.set(file,cleanup);
  if(receipt)uploads.set(file,{id:receipt.public_id.split('/').at(-1)!,promise:Promise.resolve(receipt)});
}
export async function releaseDraftPhoto(file:File){
  const cleanup=draftCleanup.get(file);
  if(cleanup){draftCleanup.delete(file);await cleanup().catch(()=>{});}
}
let cachedCloudFlyPhotoProvider = false;
const PHOTO_UPLOAD_LIMIT = 2;
let activePhotoUploads = 0;
const waitingPhotoUploads: (() => void)[] = [];

async function withPhotoUploadSlot<T>(upload: () => Promise<T>, priority=false): Promise<T> {
  if (activePhotoUploads < (slowUplink()?1:PHOTO_UPLOAD_LIMIT)) activePhotoUploads++;
  else await new Promise<void>(resolve => priority?waitingPhotoUploads.unshift(resolve):waitingPhotoUploads.push(resolve));
  try { return await upload(); }
  finally {
    activePhotoUploads--;
    while(waitingPhotoUploads.length && activePhotoUploads<(slowUplink()?1:PHOTO_UPLOAD_LIMIT)){
      activePhotoUploads++;
      waitingPhotoUploads.shift()!();
    }
  }
}

async function postCloudFlyImage(file: File, id: string, report:ReportTransfer): Promise<CloudUploadReceipt> {
  return withRequestDeadline(async signal=>{
    const response=await transferPhoto('/api/auth/photo-uploads/image',{method:'POST',credentials:'same-origin',signal,
      headers:{'Content-Type':file.type,'x-upload-id':id},body:file},file.size,report);
    if(response.status===503)cachedCloudFlyPhotoProvider=false;
    const result=await response.json().catch(()=>null);
    if(!response.ok||result?.status!=='success'||result.data?.public_id?.split('/').at(-1)!==id||result.data?.version!==1||!/^[a-f0-9]{64}$/.test(result.data?.signature||''))throw new Error(result?.message||'Chưa tải được ảnh lên CloudFly. Ảnh vẫn được giữ trong form.');
    return result.data as CloudUploadReceipt;
  },photoDeadline(file.size),'Tải ảnh quá lâu. Giữ form và thử tải lại.');
}

export function uploadRecordPhoto(file: File, retry = false, progress?: VideoProgressCallback): Promise<CloudUploadReceipt> {
  const previous = uploads.get(file);
  if (previous && !retry) return previous.promise;
  const video = file.type.startsWith('video/');
  const id = video && retry ? crypto.randomUUID() : previous?.id || draftIds.get(file) || crypto.randomUUID();
  const report:ReportTransfer=sample=>progress?.({
    message:transferLabel(sample),percent:Math.floor(100*sample.loaded/sample.total)
  });
  const upload = async () => {
    const contentHash = !video && !retry ? await fileSha256(file) : null;
    if (contentHash) {
      const existing = contentReceipts.get(contentHash);
      if (existing) return existing;
    }
    if (!video && cachedCloudFlyPhotoProvider) {
      const receipt = await postCloudFlyImage(file, id, report);
      rememberContentReceipt(contentHash, receipt);
      return receipt;
    }
    if(!video)progress?.({message:'Đang kết nối kho ảnh'});
    const waiting=!video && progress ? setTimeout(()=>progress({message:'Kho ảnh phản hồi chậm. Kiểm tra kết nối mạng.'}),8000) : null;
    const {signed,envelope}=await withRequestDeadline(async signal=>{
      const signed = await fetch('/api/auth/photo-uploads/sign', { method: 'POST', credentials: 'same-origin',signal, headers: { 'Content-Type': 'application/json',...(!video?{'x-photo-storage':'cloudfly'}:{}) }, body: JSON.stringify({ upload_id: id, ...(video?{resource_type:'video'}:{}) }) });
      return {signed,envelope:await signed.json().catch(() => null)};
    },45000,'Khởi tạo tải ảnh quá lâu. Ảnh vẫn được giữ trong form.').finally(()=>{if(waiting!==null)clearTimeout(waiting);});
    if (!signed.ok || envelope?.status !== 'success') throw new Error(envelope?.message || 'Không khởi tạo được tải ảnh.');
    const settings = envelope.data;
    if (!video && settings?.provider === 'cloudfly') {
      cachedCloudFlyPhotoProvider = true;
      const receipt = await postCloudFlyImage(file, id, report);
      rememberContentReceipt(contentHash, receipt);
      return receipt;
    }
    if (!/^[a-z0-9_-]+$/i.test(settings?.cloud_name || '') || !settings.api_key || !settings.signature || !settings.params) throw new Error('Cấu hình tải ảnh chưa hợp lệ.');
    const body = new FormData(); body.append('file', file);
    for (const [key, value] of Object.entries(settings.params)) body.append(key, String(value));
    body.append('api_key', settings.api_key); body.append('signature', settings.signature);
    const url=`https://api.cloudinary.com/v1_1/${settings.cloud_name}/${video?'video':'image'}/upload`;
    const init={method:'POST',body,signal:abortTimeout(video?180_000:photoDeadline(file.size))};
    const response=video?await fetch(url,init):await transferPhoto(url,init,file.size,report);
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.public_id !== settings.params.public_id || !Number.isSafeInteger(result?.version) || typeof result?.signature !== 'string') throw new Error('Chưa tải được ảnh lên Cloudinary. Ảnh vẫn được giữ trong form để thử lại.');
    return { public_id: result.public_id, version: result.version, signature: result.signature, ...(video?{resource_type:'video' as const}:{}) };
  };
  const promise = video ? upload() : withPhotoUploadSlot(upload);
  uploads.set(file, { id, promise }); void promise.catch(() => {});
  return promise;
}
export function uploadRecordMedia(file: File, retry = false, options: { maxDuration?: number; onProgress?: VideoProgressCallback } = {}): Promise<MediaUploadReceipt> {
  if (!file.type.startsWith('video/')) return uploadRecordPhoto(file, retry, options.onProgress);
  return import('./video-upload').then(module => module.uploadBrowserVideo(file, retry, options.maxDuration || 60, options.onProgress));
}
export function photoEndpoint(entity: PhotoEntity, id: number, slot?: string) {
  return `/api/auth/record-photos/${entity}/${id}${slot ? `/${encodeURIComponent(slot)}` : ''}`;
}
export async function copyCustomerPhotosToContract(id:number) {
  return withRequestDeadline(async signal => {
    const response = await fetch(photoEndpoint('contracts',id), { method:'POST', credentials:'same-origin', signal });
    const body = await response.json();
    if (!response.ok || body.status !== 'success') throw new Error(body.message || 'Không lấy được giấy tờ từ hồ sơ khách.');
    return body.data as {copied:number};
  }, 45_000, 'Chưa xác nhận đồng bộ giấy tờ khách. Giữ form và thử lưu lại.');
}

export async function deleteRecordPhoto(entity: PhotoEntity, id: number, slot: string) {
  const response = await fetch(photoEndpoint(entity, id, slot), { method: 'DELETE', credentials: 'same-origin' });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.status !== 'success') throw new Error(result?.message || 'Không xóa được ảnh. Giữ form và thử lại.');
}
// An interrupted save must not replace an already acknowledged slot on retry.
const attemptedSlots = new WeakMap<File,string>();
async function currentPhotos(entity:PhotoEntity,id:number) {
  const message='Chưa đối chiếu được ảnh/video trong hồ sơ. Giữ form và bấm lưu lại.';
  return withRequestDeadline(async signal => {
    const response = await fetch(photoEndpoint(entity,id),{credentials:'same-origin',cache:'no-store',signal});
    const body=await response.json().catch(()=>null);
    if(!response.ok || body?.status!=='success' || !Array.isArray(body.data))throw Error(message);
    return body.data as SavedPhoto[];
  },30000,message);
}
export async function saveRecordPhotos(entity: PhotoEntity, id: number, photos: PendingPhotos, onAttached?: () => void) {
  const entries = Object.entries(photos);
  if (!entries.length) return;
  const expected=new Map<string,string>();
  const retrying=entries.some(([slot,file])=>attemptedSlots.get(file)===photoEndpoint(entity,id,slot));
  const before=retrying?await currentPhotos(entity,id):[];
  const attach = async ([slot, photo]: [string, File]) => {
    let receipt: MediaUploadReceipt | undefined;
    if (uploads.has(photo) || photo.type.startsWith('video/')) {
      try { receipt = await uploadRecordMedia(photo); }
      catch { receipt = await uploadRecordMedia(photo, true); }
    }
    if(receipt && 'public_id' in receipt && !photo.type.startsWith('video/') && receipt.version===1 && /^[a-f0-9]{64}$/.test(receipt.signature)){
      const fileId=receipt.public_id.split('/').at(-1)!;
      expected.set(slot,fileId);
      const endpoint=photoEndpoint(entity,id,slot);
      if(attemptedSlots.get(photo)===endpoint && before.some(row=>row.slot===slot && row.upload_id===fileId)){
        onAttached?.();return;
      }
      attemptedSlots.set(photo,endpoint);
    }
    await withPhotoUploadSlot(() => withRequestDeadline(async signal => {
      const response = await fetch(photoEndpoint(entity, id, slot), { method: 'PUT', credentials: 'same-origin', signal,
        headers: { 'Content-Type': receipt ? 'application/json' : photo.type,...(expected.has(slot)?{'x-upload-id':expected.get(slot)!}:{}) }, body: receipt ? JSON.stringify(receipt) : photo });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.status !== 'success') {
        throw new Error(result?.message || 'Chưa lưu được tệp. Giữ form và bấm lưu lại để thử lại.');
      }
    }, 120_000, 'Chưa xác nhận tệp đã lưu. Tệp vẫn được giữ để thử lại.'),Boolean(receipt));
    onAttached?.();
  };
  // Attach as soon as each receipt arrives. Both transfers and PUTs use the same limiter.
  const results = await Promise.allSettled(entries.map(attach));
  const failed = results.find((result,i) => result.status === 'rejected' && !expected.has(entries[i][0]));
  if (failed?.status==='rejected') throw failed.reason;
  const saved=await currentPhotos(entity,id);
  if (entries.some(([slot],i) => !saved.some(photo =>
    photo.slot===slot && (expected.has(slot)
      ? photo.upload_id===expected.get(slot) || (photo.upload_id===undefined && results[i].status==='fulfilled')
      : results[i].status==='fulfilled')))) {
    const rejected=results.find(result=>result.status==='rejected');
    if(rejected) throw rejected.reason;
    throw Error('Chưa xác nhận đủ ảnh/video trong hồ sơ. Tệp vẫn giữ trong form để thử lại.');
  }
  await Promise.all(entries.map(([,file])=>releaseDraftPhoto(file)));
}

export async function prepareRecordVideo(file:File):Promise<File> {
  if(!file.size)throw new Error('Video đang trống hoặc ứng dụng chưa cấp quyền đọc. Lưu video vào Ảnh/Tệp rồi chọn lại; nếu vẫn lỗi, mở web bằng Safari hoặc Chrome.');
  if(file.size>MAX_VIDEO_BYTES)throw new Error(`Video có dung lượng ${(file.size/1024/1024).toLocaleString('vi-VN',{maximumFractionDigits:1})} MB, vượt giới hạn 45 MB. Chọn video nhỏ hơn hoặc quay ngắn lại.`);
  try { file=await normalizeVideoFile(file); }
  catch { throw new Error('Không đọc được video từ ứng dụng này. Lưu video vào Ảnh/Tệp rồi chọn lại, hoặc mở web bằng Safari/Chrome.'); }
  if(!file.type.startsWith('video/'))throw new Error('Không nhận diện được video. Chọn tệp MP4/MOV/WebM từ Ảnh/Tệp; nếu đang mở trong ứng dụng khác, mở web bằng Safari hoặc Chrome rồi chọn lại.');
  const url=URL.createObjectURL(file);
  const video=document.createElement('video');video.preload='metadata';video.playsInline=true;
  try {
    // iPhone HEVC/MOV can be uploaded even when this browser cannot decode it.
    // Cloudinary converts it to H.264; the server verifies the real duration.
    const duration=await new Promise<number>(resolve=>{const timer=setTimeout(()=>resolve(NaN),10000);video.onloadedmetadata=()=>{clearTimeout(timer);resolve(video.duration);};video.onerror=()=>{clearTimeout(timer);resolve(NaN);};video.src=url;});
    if(Number.isFinite(duration)&&(duration<=0||duration>60))throw new Error('Mỗi video tối đa 60 giây; nên quay 10–30 giây.');
    return file;
  } finally {video.onloadedmetadata=null;video.onerror=null;video.removeAttribute('src');video.load();URL.revokeObjectURL(url);}
}

// A camera photo can exceed the hosting request limit. Resize locally before uploading.
export async function prepareRecordPhoto(file: File, { maxEdge = 1800, quality: initialQuality = 0.85, maxBytes = MAX_PHOTO_BYTES, targetBytes = MAX_PHOTO_BYTES } = {}): Promise<File> {
  if (!file.type.startsWith('image/')) throw new Error('Chọn một ảnh từ camera hoặc thư viện.');
  if (file.size > 30 * 1024 * 1024) throw new Error('Ảnh gốc tối đa 30 MB.');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await withRequestDeadline(() => image.decode(), 20_000, 'Xử lý ảnh quá lâu. Hãy chụp lại hoặc chọn ảnh nhỏ hơn.').catch(() => { throw new Error('Không đọc được ảnh. Hãy chụp lại hoặc chọn ảnh JPEG/PNG.'); });
    const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Không xử lý được ảnh trên thiết bị này.');
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    let blob: Blob | null = null;
    for (const quality of [initialQuality, 0.72, 0.58]) {
      blob = await withRequestDeadline(
        () => new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality)),
        20_000,
        'Nén ảnh quá lâu trên thiết bị. Hãy chụp lại ảnh.',
      );
      if (blob && blob.size <= Math.min(maxBytes,targetBytes)) break;
    }
    if (!blob || blob.size > maxBytes) throw new Error('Ảnh sau xử lý vẫn quá lớn. Hãy chụp gần hơn hoặc chọn ảnh nhỏ hơn.');
    return new File([blob], 'anh-ho-so.jpg', { type: 'image/jpeg' });
  } finally { URL.revokeObjectURL(url); }
}
