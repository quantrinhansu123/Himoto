import 'server-only';
import sharp from 'sharp';
import { isTelegramVehicleView } from './telegram-media-cache';
import { preparedVideoUrl } from './telegram-video-cache';
import { cloudinaryPhotoUrl, readCloudinaryPhoto } from './cloudinary-photos';
import { objectMediaUrl, readObjectMedia, boundedObjectBytes, legacyMediaObject } from './object-media';
import { objectVideoByteLength, objectVideoUrl, readObjectVideo } from './cloudfly-videos';
import { MAX_VIDEO_BYTES } from '@/lib/management/record-photos';
import type { Attachment } from './contract-notification-content';

export const TELEGRAM_MEDIA_TIMEOUT_MS = 120_000;
/** Multipart sendVideo of large files often needs longer than album URL posts. */
export const TELEGRAM_VIDEO_TIMEOUT_MS = 180_000;
export const TELEGRAM_TEXT_TIMEOUT_MS = 30_000;
export const TELEGRAM_DISPATCH_BUDGET_MS = 240_000;
export const TELEGRAM_ALBUM_BYTES = 4 * 1024 * 1024;
export const TELEGRAM_PHOTO_PASSTHROUGH_BYTES = 512 * 1024;
/** Telegram downloads URL media itself; non-photo URL payloads cap at 20 MB. */
export const TELEGRAM_URL_VIDEO_BYTES = 20 * 1024 * 1024;
const CLEANUP_MS = 10_000;

export class TelegramContinuation extends Error {}
export class TelegramDeliveryError extends Error {
  constructor(message: string, public definiteFailure = false, public description?: string, public method?: string,
    public retryAfterSeconds?: number, public durationMs?: number, public migrateToChatId?: string) { super(message); }
}
/** Telegram's migration ID is a signed 52-bit integer; retain it as text for PostgreSQL bigint. */
export function migratedTelegramChatId(value: unknown): string | undefined {
  const id=typeof value==='number'&&Number.isSafeInteger(value)?String(value):typeof value==='string'?value:undefined;
  return id&&/^-\d{5,18}$/.test(id)&&Number.isSafeInteger(Number(id))?id:undefined;
}
export function telegramErrorDescription(value: unknown) {
  if (typeof value !== 'string') return undefined;
  const clean=Array.from(value,character=>character.charCodeAt(0)<32||character.charCodeAt(0)===127?' ':character).join('');
  return clean.replace(/https?:\/\/[^\s"<>]+/gi, '[URL]').replace(/\b\d{5,20}:[A-Za-z0-9_-]{20,100}\b/g, '[TOKEN]').slice(0, 500);
}
/** Only a confirmed URL/media rejection permits replacing that request with an upload. */
export function canUploadRejectedTelegramMedia(error: unknown) {
  return error instanceof TelegramDeliveryError && error.definiteFailure && error.message === 'TELEGRAM_400'
    && /HTTP|URL|WEBPAGE|web page|remote file|wrong file|photo|image|media|content type/i.test(error.description || '');
}
export function canReplaceRejectedTelegramFile(error:unknown) {
  return error instanceof TelegramDeliveryError&&error.definiteFailure&&error.message==='TELEGRAM_400'
    &&/file[_ ](?:id|identifier|reference)|wrong.*file|FILE_REFERENCE/i.test(error.description||'');
}
export function requireTelegramTime(deadline: number, workMs: number) {
  if (Date.now() + workMs + CLEANUP_MS > deadline) throw new TelegramContinuation();
}

function telegramCallTimeoutMs(method: string) {
  if (method === 'sendMessage') return TELEGRAM_TEXT_TIMEOUT_MS;
  if (method === 'editMessageText') return 10_000;
  if (method === 'sendVideo') return TELEGRAM_VIDEO_TIMEOUT_MS;
  return TELEGRAM_MEDIA_TIMEOUT_MS;
}
/** A success includes valid message IDs and a fully consumed response body. Never retry an ambiguous POST. */
export interface TelegramMediaReceipt {file_id:string;kind:'photo'|'video'}
export async function telegramCall(token: string, method: string, body: FormData | Record<string, unknown>, send: typeof fetch, expectedMessages = 1,acceptedMedia?:(TelegramMediaReceipt|null)[]) {
  const form = body instanceof FormData;
  const started = Date.now();
  try {
    const response = await send(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', ...(form ? {} : { headers: { 'Content-Type': 'application/json' } }),
      body: form ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(telegramCallTimeoutMs(method)),
      redirect: 'error', cache: 'no-store',
    });
    const result = await response.json();
    if (result?.ok === false && Number.isInteger(result.error_code)) {
      const retry = result.parameters?.retry_after;
      const migrated=migratedTelegramChatId(result.parameters?.migrate_to_chat_id);
      throw new TelegramDeliveryError(`TELEGRAM_${result.error_code}`, true, telegramErrorDescription(result.description), method,
        Number.isSafeInteger(retry) && retry > 0 && retry <= 86400 ? retry : undefined, undefined, migrated);
    }
    if (!response.ok || result?.ok !== true) throw new TelegramDeliveryError('TELEGRAM_INVALID_RESPONSE');
    const messages = method === 'sendMediaGroup' ? result.result : [result.result];
    if (!Array.isArray(messages) || messages.length !== expectedMessages || messages.some(message => !Number.isSafeInteger(message?.message_id) || message.message_id <= 0)) throw new TelegramDeliveryError('TELEGRAM_INVALID_RESPONSE');
    if(acceptedMedia)for(const message of messages){
      const valid=(id:unknown):id is string=>typeof id==='string'&&id.length>0&&id.length<=4096;
      const photo=Array.isArray(message.photo)?message.photo.filter((p:{file_id?:unknown})=>valid(p?.file_id))
        .sort((a:{width?:number;height?:number},b:{width?:number;height?:number})=>Number(b.width||0)*Number(b.height||0)-Number(a.width||0)*Number(a.height||0))[0]:null;
      acceptedMedia.push(valid(message.video?.file_id)?{kind:'video',file_id:message.video.file_id}:photo?{kind:'photo',file_id:photo.file_id}:null);
    }
    return messages.map(message => Number(message.message_id)) as number[];
  } catch (error) {
    if (error instanceof TelegramDeliveryError) { error.method ??= method; error.durationMs = Date.now() - started; throw error; }
    throw new TelegramDeliveryError(error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name) ? 'TELEGRAM_TIMEOUT' : 'TELEGRAM_NETWORK', false, undefined, method, undefined, Date.now() - started);
  }
}

export interface TelegramAttachment extends Attachment {telegram_file_id?:string;telegram_cache_key?:string;shift_category?:string|null}
export interface Media { data?: Buffer; url?: string; file_id?:string; cache_key?:string; type: string; source_bytes?:number; url_bytes?:number; compact_video?:boolean }
const mediaBytes = (file: Media) => file.data?.length || 0;
async function videoByUrl(photo: Attachment): Promise<Media | null> {
  try {
    if (photo.object_key && photo.object_bucket && photo.object_etag) {
      const ref = { object_bucket: photo.object_bucket, object_key: photo.object_key, object_etag: photo.object_etag };
      const size = await objectVideoByteLength(ref);
      // Validate the original and its ETag before using a prepared compact derivative
      // (benefits both contracts and shift reports so >20 MB videos send via URL instead of 45 MB multipart).
      const copy = await preparedVideoUrl(ref, size).catch(() => null);
      if (copy) return {url:copy.url,type:'video/mp4',url_bytes:copy.size,source_bytes:size,compact_video:true};
      if (size > TELEGRAM_URL_VIDEO_BYTES) return null;
      return { url: await objectVideoUrl(ref), type: 'video/mp4', url_bytes:size, source_bytes:size };
    }
    if (photo.cloudinary_public_id && photo.cloudinary_cloud_name) {
      const source={cloudinary_public_id:photo.cloudinary_public_id,cloudinary_cloud_name:photo.cloudinary_cloud_name,cloudinary_version:Number(photo.cloudinary_version),mime_type:'video/mp4'};
      const archived=await legacyMediaObject(source);
      if(archived)return Number(archived.storage_bytes)>0&&Number(archived.storage_bytes)<=TELEGRAM_URL_VIDEO_BYTES
        ?{url:await objectMediaUrl(archived,'video/mp4',600),type:'video/mp4'}:null;
      const url = cloudinaryPhotoUrl(source,600);
      const head = await fetch(url, { method: 'HEAD', cache: 'no-store', redirect: 'follow', signal: AbortSignal.timeout(10_000) });
      const size = Number(head.headers.get('content-length'));
      if (!head.ok || !Number.isFinite(size) || size <= 0 || size > TELEGRAM_URL_VIDEO_BYTES) return null;
      return { url, type: 'video/mp4' };
    }
  } catch { return null; }
  return null;
}
async function loadMedia(photo: TelegramAttachment, upload: boolean, lighter = false): Promise<Media> {
  if(!upload&&photo.telegram_file_id)return {file_id:photo.telegram_file_id,type:photo.mime_type};
  // New photos use bounded multipart uploads. Telegram no longer has to fetch
  // private photo URLs; acknowledged file IDs still avoid reading the source.
  if (!upload && photo.mime_type === 'video/mp4') {
    const remote = await videoByUrl(photo);
    if (remote) return remote;
  }
  let data: Buffer | undefined;
  // Source GETs are idempotent. Retry a failed read once, before any Telegram POST.
  for (let attempt = 0; attempt < 2; attempt++) {
    try { data = photo.object_key
    ? photo.mime_type==='video/mp4'?await readObjectVideo({ object_bucket: photo.object_bucket!, object_key: photo.object_key, object_etag: photo.object_etag! })
      :await boundedObjectBytes((await readObjectMedia({ object_bucket: photo.object_bucket!, object_key: photo.object_key, object_etag: photo.object_etag! },photo.mime_type)).body!,2*1024*1024)
    : photo.cloudinary_public_id
    ? Buffer.from(await (await readCloudinaryPhoto({ cloudinary_public_id: photo.cloudinary_public_id, cloudinary_cloud_name: photo.cloudinary_cloud_name!, cloudinary_version: Number(photo.cloudinary_version), mime_type: photo.mime_type })).arrayBuffer())
    : Buffer.from(photo.bytes || '', 'base64');
      break;
    } catch { if (attempt === 1) throw new TelegramDeliveryError('MEDIA_FETCH_FAILED', true); }
  }
  if (!data) throw new TelegramDeliveryError('MEDIA_FETCH_FAILED', true);
  if (!data.length || data.length > (photo.mime_type === 'video/mp4' ? MAX_VIDEO_BYTES : 2 * 1024 * 1024)) throw new TelegramDeliveryError('PHOTO_SIZE', true);
  const sourceBytes = data.length;
  // Only server-classified shift photos get a smaller derivative. Inventory
  // evidence keeps its original pixel dimensions, including plate detail.
  const stock = photo.shift_category === 'vehicle_stock';
  const scene = photo.shift_category === 'vehicles' || photo.shift_category === 'door';
  if ((stock || scene) && photo.mime_type === 'image/jpeg' && data.length > 256 * 1024) {
    try {
      const image = sharp(data, {limitInputPixels: 40_000_000, animated: false}).rotate();
      if (scene) image.resize({width:1440,height:1440,fit:'inside',withoutEnlargement:true});
      const copy = await image.jpeg({quality:stock ? 85 : 76,chromaSubsampling:stock ? '4:4:4' : '4:2:0'}).toBuffer();
      if (copy.length < data.length) data = copy;
    } catch { /* Optional preparation must never drop an attachment. */ }
    return {data,type:'image/jpeg',source_bytes:sourceBytes};
  }
  // Only known vehicle views may be reduced further. Never change a document or its stored original.
  const vehicleCopy = lighter && isTelegramVehicleView(photo)
    && data.length > 70 * 1024 && (photo.mime_type !== 'image/jpeg' ||
      (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff));
  if (photo.mime_type !== 'video/mp4' && (vehicleCopy || photo.mime_type !== 'image/jpeg' || data.length > TELEGRAM_PHOTO_PASSTHROUGH_BYTES)) {
    // Preserve document resolution and colour detail. Originals are never modified.
    const document = /identity|passport|license|registration|document|receipt|bill/i.test(photo.slot);
    const maxEdge = document ? 1800 : vehicleCopy ? 960 : 1600;
    try {
      const meta = !vehicleCopy && photo.mime_type === 'image/jpeg' && data.length <= 1_400_000
        ? await sharp(data, { limitInputPixels: 40_000_000, animated: false }).metadata()
        : null;
      const alreadySized = meta?.format === 'jpeg' && (meta.orientation || 1) === 1
        && (meta.width || 0) > 0 && (meta.height || 0) > 0
        && (meta.width || 0) <= maxEdge && (meta.height || 0) <= maxEdge;
      if (!alreadySized) {
        const prepared = await sharp(data, { limitInputPixels: 40_000_000, animated: false }).rotate()
          .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
          .flatten({ background: '#fff' }).jpeg({ quality: document ? 84 : vehicleCopy ? 63 : 80, chromaSubsampling: document ? '4:4:4' : '4:2:0' }).toBuffer();
        if (photo.mime_type !== 'image/jpeg' || prepared.length < data.length) data = prepared;
      }
    } catch {
      // The optional smaller copy must not block a previously pass-through JPEG.
      if (!vehicleCopy || photo.mime_type !== 'image/jpeg' || data.length > TELEGRAM_PHOTO_PASSTHROUGH_BYTES)
        throw new TelegramDeliveryError('MEDIA_FETCH_FAILED', true);
    }
  }
  if (photo.mime_type !== 'video/mp4' && data.length > TELEGRAM_ALBUM_BYTES) throw new TelegramDeliveryError('PHOTO_SIZE', true);
  return { data, type: photo.mime_type === 'video/mp4' ? 'video/mp4' : 'image/jpeg', source_bytes: sourceBytes };
}
// Count albums only. Videos and one-photo messages are independent sends.
const LIGHT_ALBUM_BYTES = 1536 * 1024;

export class TelegramAlbumPace {
  limit = 5;
  record(count:number, bytes:number, ms:number) {
    if (count < 2) return;
    this.limit = ms >= 12000 ? 4 : ms <= 8000 && bytes <= LIGHT_ALBUM_BYTES ? 7 : 5;
  }
}

function photoGroupSize(photos:TelegramAttachment[],start:number,upload:boolean,pace?:TelegramAlbumPace) {
  let n=0;
  while(n<10 && start+n<photos.length && photos[start+n].mime_type!=='video/mp4') n++;
  if(!upload && n>0 && photos.slice(start,start+n).every(p=>p.telegram_file_id))return n;
  if (pace && !upload && process.env.HIMOTO_SMALL_ALBUMS!=='0') {
    const limit = pace.limit;
    return n<=limit ? n : n===limit+1 ? n-2 : limit;
  }
  if(n<=5 || process.env.HIMOTO_SMALL_ALBUMS==='0')return n;
  return Math.ceil(n/2);
}
export function remainingAlbums(photos:TelegramAttachment[],offset:number,upload:boolean,pace?:TelegramAlbumPace) {
  let albums=0;
  while(offset<photos.length){
    const size=photoGroupSize(photos,offset,upload,pace);
    if(size>1)albums++;
    offset+=size||1;
  }
  return albums;
}
/** Preserve attachment order, cap uploaded photo albums by bytes/count and upload each video separately. */
export async function* telegramMediaBatches(photos: TelegramAttachment[], offset: number, deadline: number, upload = false, contract = false, pace?: TelegramAlbumPace): AsyncGenerator<Media[]> {
  const videoBatch = async (photo: TelegramAttachment) => {
    requireTelegramTime(deadline, TELEGRAM_MEDIA_TIMEOUT_MS + 5_000);
    const media = await loadMedia(photo, upload, contract);
    requireTelegramTime(deadline, TELEGRAM_VIDEO_TIMEOUT_MS);
    return [{ ...media, cache_key: photo.telegram_cache_key }];
  };
  if ((contract || pace) && process.env.HIMOTO_SMALL_ALBUMS !== '0') {
    // Prepare one bounded group ahead, never a video. Only the consumer issues
    // Telegram POSTs, in order, after persisting each preceding acknowledgement.
    const sizeAt = (start:number) => photoGroupSize(photos,start,upload,pace);
    const prepare = async (start:number,count:number) => {
      try {
        requireTelegramTime(deadline,TELEGRAM_MEDIA_TIMEOUT_MS+25_000);
        const media=await Promise.all(photos.slice(start,start+count).map(async photo=>({
          ...await loadMedia(photo,upload,contract),cache_key:photo.telegram_cache_key
        })));
        return {media} as const;
      } catch(error) { return {error} as const; }
    };
    // Fetch at most one group ahead. Decide its actual size only after the
    // previous POST is acknowledged. Keep any surplus in order without re-reading.
    let next: ReturnType<typeof prepare>|undefined;
    const ready: Media[] = [];
    const prefetch = () => {
      const start = offset + ready.length;
      if (!pace || upload) {
        const count = sizeAt(offset)-ready.length;
        return count>0 ? prepare(start,count) : undefined;
      }
      // A fully cached run needs no source fetch and can still fit ten IDs.
      const capacity = Math.max(7,sizeAt(offset));
      let count = 0;
      while (count+ready.length<capacity && start+count<photos.length && photos[start+count].mime_type!=='video/mp4') count++;
      return count ? prepare(start,count) : undefined;
    };
    while(offset<photos.length){
      let count=sizeAt(offset);
      if(!count){
        yield await videoBatch(photos[offset++]);
        continue;
      }
      if (next || ready.length<count) {
        const result=await (next ?? prepare(offset+ready.length,count-ready.length));
        if('error' in result) throw result.error;
        ready.push(...result.media);
      }
      if (pace && count>5 && ready.slice(0,count).reduce((sum,file)=>sum+mediaBytes(file),0)>LIGHT_ALBUM_BYTES) {
        count=count===6 ? 4 : 5;
      }
      let bytes=0, take=0;
      for (const file of ready.slice(0,count)) {
        if (take && bytes+mediaBytes(file)>TELEGRAM_ALBUM_BYTES) break;
        bytes+=mediaBytes(file); take++;
      }
      const part=ready.splice(0,take);
      offset+=take;
      next=prefetch();
      yield part;
    }
    return;
  }
  let batch: Media[] = [], bytes = 0;
  while (offset < photos.length) {
    const video = photos[offset].mime_type === 'video/mp4';
    if (video) {
      if (batch.length) { yield batch; batch = []; bytes = 0; }
      yield await videoBatch(photos[offset++]);
      continue;
    }
    if (batch.length === 10) { yield batch; batch = []; bytes = 0; }
    const chunk: TelegramAttachment[] = [];
    for (let i = offset; i < photos.length && chunk.length < Math.min(6, 10 - batch.length) && photos[i].mime_type !== 'video/mp4'; i++) chunk.push(photos[i]);
    try {
      requireTelegramTime(deadline, TELEGRAM_MEDIA_TIMEOUT_MS + (chunk.some(photo => !photo.telegram_file_id && (photo.object_key || photo.cloudinary_public_id)) ? 25_000 : 5_000));
    } catch (error) {
      // Slow source reads must not discard a prepared partial album and restart
      // it forever. Checkpoint that album before handing off to the next worker.
      if (batch.length) yield batch;
      throw error;
    }
    for (const file of await Promise.all(chunk.map(async photo => ({...await loadMedia(photo, upload,contract),cache_key:photo.telegram_cache_key})))) {
      if (batch.length && bytes + mediaBytes(file) > TELEGRAM_ALBUM_BYTES) { yield batch; batch = []; bytes = 0; }
      batch.push(file); bytes += mediaBytes(file);
      if (batch.length === 10) { yield batch; batch = []; bytes = 0; }
    }
    offset += chunk.length;
  }
  if (batch.length) yield batch;
}
