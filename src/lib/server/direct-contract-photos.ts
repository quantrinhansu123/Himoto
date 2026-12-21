import 'server-only';
import { createHash } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import sharp from 'sharp';
import { cloudflyVideoClient, cloudflyVideoSettings } from './cloudfly-videos';
import { boundedObjectBytes, type StoredPhoto } from './object-media';
import { validatePhotoBytes } from './record-photos';
import { MobileError } from './mobile-session';
import type { DraftPhotoUpload, DraftPhotoTicket } from '../../../shared/mobile-photo-batch';

// Re-signing the same immutable slot after a disconnect reuses its private object.
// No bucket, storage key, URL or actor is taken from the client's request.
function location(actor:number, contract:number, file:DraftPhotoUpload) {
  const raw = createHash('sha256').update(JSON.stringify(['draft-photo-v1',actor,contract,file.slot,file.photoId,file.sha256])).digest('hex');
  const objectId = [raw.slice(0,8),raw.slice(8,12),'4'+raw.slice(13,16),'a'+raw.slice(17,20),raw.slice(20,32)].join('-');
  return { objectId, Bucket:cloudflyVideoSettings().bucket, Key:`himoto/photos/${actor}/${objectId}/v1.jpg` };
}
export async function signContractPhoto(actor:number, contract:number, file:DraftPhotoUpload):Promise<DraftPhotoTicket> {
  const {objectId,Bucket,Key}=location(actor,contract,file);
  const headers={'Content-Type':'image/jpeg','If-None-Match':'*','x-amz-acl':'private','x-amz-meta-sha256':file.sha256};
  const command=new PutObjectCommand({Bucket,Key,ContentType:'image/jpeg',ContentLength:file.bytes,
    IfNoneMatch:'*',ACL:'private',Metadata:{sha256:file.sha256}});
  const url=await getSignedUrl(cloudflyVideoClient(),command,{expiresIn:600,
    signableHeaders:new Set(['content-type','content-length','if-none-match']),
    unhoistableHeaders:new Set(['x-amz-acl','x-amz-meta-sha256'])});
  return {url,headers,photoId:file.photoId,objectId};
}
export async function verifyContractPhoto(actor:number,contract:number,file:DraftPhotoUpload) {
  const {Bucket,Key}=location(actor,contract,file);
  const mismatch=()=>new MobileError('Tệp trên kho chưa khớp ảnh đã chọn. Giữ bản gốc và thử lại.',409,'PHOTO_MISMATCH');
  const remote=await cloudflyVideoClient().send(new GetObjectCommand({Bucket,Key}),{abortSignal:AbortSignal.timeout(30000)});
  if(!remote.Body)throw mismatch();
  const stream=remote.Body.transformToWebStream() as ReadableStream<Uint8Array>;
  if(!remote.ETag||remote.ContentLength!==file.bytes||remote.Metadata?.sha256!==file.sha256||remote.ContentType!=='image/jpeg'){
    await stream.cancel().catch(()=>{});throw mismatch();
  }
  const data=await boundedObjectBytes(stream,file.bytes);
  if(data.length!==file.bytes||createHash('sha256').update(data).digest('hex')!==file.sha256)throw mismatch();
  try {
    validatePhotoBytes('image/jpeg',data);
    const meta=await sharp(data,{limitInputPixels:40_000_000,animated:false}).metadata();
    if(meta.format!=='jpeg'||!meta.width||!meta.height||(meta.pages||1)>1)throw mismatch();
  } catch { throw new MobileError('Ảnh JPEG không hợp lệ.',415,'INVALID_MEDIA'); }
  const storedPhoto:StoredPhoto={object_key:Key,object_bucket:Bucket,object_etag:remote.ETag,
    storage_bytes:data.length,storage_sha256:file.sha256,mime_type:'image/jpeg'};
  return {data,storedPhoto};
}
