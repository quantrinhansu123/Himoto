import 'server-only';
import type { NextRequest } from 'next/server';
import type { SessionUser } from './management-session';
import { MobileError } from './mobile-session';
import { mobileBody, mobileRequestKey } from './mobile-writes';
import { cloudflyPhotosEnabled } from './object-media';
import { signContractPhoto, verifyContractPhoto } from './direct-contract-photos';
import { parseMobileMediaTarget, requireMobileMediaWrite, reviewMobileDraftPhotos, withMobileMedia } from './mobile-record-media';
import { savePreparedMedia } from './mobile-record-media-write';
import { isDraftPhotoUpload, MAX_DIRECT_PHOTOS, type DraftPhotoUpload } from '../../../shared/mobile-photo-batch';
import { DRAFT_PHOTO_REVIEW_LIMIT, type MobileMediaReceipt } from '../../../shared/mobile-record-media';

export async function mobilePhotoBatch(user:SessionUser,id:string,request:NextRequest) {
  const {action,files}=await mobileBody(request,24576);
  if(request.nextUrl.search || (action!=='sign' && action!=='commit') || !Array.isArray(files) || !files.length ||
    files.length>(action==='sign'?DRAFT_PHOTO_REVIEW_LIMIT:MAX_DIRECT_PHOTOS) || !files.every(isDraftPhotoUpload) ||
    new Set(files.map(f=>f.slot)).size!==files.length || new Set(files.map(f=>f.photoId)).size!==files.length)
    throw new MobileError('Danh sách ảnh không hợp lệ.',400,'INVALID_MEDIA_TARGET');
  const targets=files.map((file:DraftPhotoUpload)=>{
    const plate=/^plate-([1-9]\d{0,14})(?:-extra-\d+)?$/.exec(file.slot);
    const target=parseMobileMediaTarget({entity:'contracts',id,kind:plate?'plate':'rental',referenceId:plate?.[1]??id});
    if(/-video-[1-3]$/.test(file.slot))throw new MobileError('Chỉ nhận ảnh hồ sơ.',400,'INVALID_MEDIA_TARGET');
    requireMobileMediaWrite(user,target,file.slot);
    return target;
  });
  if(!cloudflyPhotosEnabled()||process.env.HIMOTO_DIRECT_PHOTOS==='0')
    throw new MobileError('Dùng đường tải ảnh qua máy chủ.',409,'DIRECT_PHOTOS_DISABLED');

  if(action==='sign'){
    const rows=await reviewMobileDraftPhotos(user,id,files.map(f=>f.slot));
    if(rows.some(({review},i)=>review.photo || review.target.canWrite===false ||
       review.target.snapshot!==files[i].snapshot || review.target.revision!==files[i].revision ||
       review.target.referenceRevision!==files[i].referenceRevision))
      throw new MobileError('Hồ sơ đã thay đổi. Kiểm tra lại trước khi tải.',409,'MEDIA_REVIEW_REQUIRED');
    return Promise.all(files.map(f=>signContractPhoto(user.id,Number(id),f)));
  }

  const key=mobileRequestKey(request.headers.get('idempotency-key'));
  if(files.some(f=>f.photoId===key))throw new MobileError('Mã lưu trùng mã ảnh.',400,'INVALID_REQUEST_KEY');
  // Verify outside the transaction. The actor, contract, slot and digest determine
  // the only objects this request can use. Never wait on storage holding a row lock.
  const verified=await Promise.all(files.map(f=>verifyContractPhoto(user.id,Number(id),f)));
  const batch=JSON.stringify(files.map(f=>[f.photoId,f.slot,f.sha256,f.bytes,f.revision,f.referenceRevision,f.snapshot]));
  return withMobileMedia(user,targets[0],async db=>{
    const proofs:MobileMediaReceipt[]=[];
    // The first request key is the durable recovery point for the whole transaction.
    // If the response is lost, draft-photo-review recovers the other slot receipts.
    for(const [i,file] of files.entries()){
      const proof=await savePreparedMedia(db,user,{target:targets[i],key:i?file.photoId:key,slot:file.slot,
        revision:file.revision,referenceRevision:file.referenceRevision,expected:'0',snapshot:file.snapshot,
        ...verified[i],batch});
      if(!proof.current || !proof.photoCurrent)throw new MobileError('Ảnh đã thay đổi. Tải lại hồ sơ.',409,'MEDIA_REVIEW_REQUIRED');
      proofs.push(proof);
    }
    return proofs;
  },true);
}
