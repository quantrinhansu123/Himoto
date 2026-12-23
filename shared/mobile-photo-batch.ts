import { isMediaRevision, isMobileMediaReceipt, type MobileMediaReceipt } from './mobile-record-media';

export { photoDeadline, slowUplink, transferPhoto, type ReportTransfer } from './photo-transfer';
export const MAX_DIRECT_PHOTOS = 3;
export interface DraftPhotoUpload {
  photoId: string;
  slot: string;
  sha256: string;
  bytes: number;
  revision: string;
  referenceRevision: string;
  snapshot: string;
}
export interface DraftPhotoTicket {
  url: string;
  headers: Record<string,string>;
  photoId: string;
  objectId: string;
}
const uuid = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
const hash = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
export function isDraftPhotoUpload(value: unknown): value is DraftPhotoUpload {
  const v = value as DraftPhotoUpload;
  return !!v && Object.keys(v).length === 7 && uuid(v.photoId) && typeof v.slot === 'string' && v.slot.length <= 100 &&
    Number.isSafeInteger(v.bytes) && v.bytes > 0 && v.bytes <= 2*1024*1024 && hash(v.sha256) &&
    isMediaRevision(v.revision) && isMediaRevision(v.referenceRevision) && hash(v.snapshot);
}
export function validPhotoTicket(value: unknown, actor: number, file: DraftPhotoUpload): value is DraftPhotoTicket {
  const v = value as DraftPhotoTicket;
  if (!v || !uuid(v.objectId) || v.photoId !== file.photoId || typeof v.url !== 'string' || v.url.length > 6000) return false;
  const h = v.headers;
  if (!h || Object.keys(h).length !== 4 || h['Content-Type'] !== 'image/jpeg' || h['If-None-Match'] !== '*' ||
      h['x-amz-acl'] !== 'private' || h['x-amz-meta-sha256'] !== file.sha256) return false;
  try {
    const url = new URL(v.url), params = url.searchParams;
    const signed = params.get('X-Amz-SignedHeaders')?.split(';') || [];
    return url.origin === 'https://s3.cloudfly.vn' && !url.username && !url.password && !url.hash &&
      /^\/[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]\/himoto\/photos\//.test(url.pathname) &&
      url.pathname.split('/').slice(2).join('/') === `himoto/photos/${actor}/${v.objectId}/v1.jpg` &&
      params.get('X-Amz-Algorithm') === 'AWS4-HMAC-SHA256' && hash(params.get('X-Amz-Signature')) &&
      Number(params.get('X-Amz-Expires')) > 0 && Number(params.get('X-Amz-Expires')) <= 900 &&
      ['host','content-length','content-type','if-none-match','x-amz-acl','x-amz-meta-sha256'].every(k => signed.includes(k)) &&
      [...params.keys()].every(k => params.getAll(k).length === 1);
  } catch { return false; }
}

export function validBatchReceipts(value:unknown, actor:number, id:number, files:DraftPhotoUpload[], key:string): value is MobileMediaReceipt[] {
  return Array.isArray(value) && value.length === files.length && files.every((file,index) => {
    const proof = value[index];
    return isMobileMediaReceipt(proof) && proof.requestId === (index ? file.photoId : key) && proof.id === id &&
      proof.actorId === actor && proof.target.entity === 'contracts' && proof.target.id === id &&
      proof.target.revision === file.revision && proof.target.referenceRevision === file.referenceRevision &&
      proof.target.snapshot === file.snapshot && proof.slot === file.slot && proof.bytes === file.bytes &&
      proof.sha256 === file.sha256 && proof.current && proof.photoCurrent;
  });
}
