import { fetch } from 'expo/fetch';
import type { MobileApi } from './api';
import type { DraftWorkController } from './draft-work-controller';
import type { ContractPendingPhoto } from '../hooks/use-contract-photos';
import type { MobileMediaReceipt, MobileMediaSlotInfo } from '../../../shared/mobile-record-media';
import { MAX_DIRECT_PHOTOS, photoDeadline, slowUplink, transferPhoto, type ReportTransfer, validPhotoTicket, type DraftPhotoTicket, type DraftPhotoUpload } from '../../../shared/mobile-photo-batch';

export type PhotoReview = {review:MobileMediaSlotInfo;receipt:MobileMediaReceipt|null};
export function temporaryPhotoError(error: unknown) {
  const e=error as {status?:number;code?:string}|null;
  return e?.code==='NETWORK'||e?.status===408||e?.status===429||Number(e?.status)>=500;
}

export async function putDraftPhoto(file:DraftPhotoUpload,ticket:DraftPhotoTicket,actor:number,
  row:ContractPendingPhoto,signal:AbortSignal,report?:ReportTransfer) {
  if(!validPhotoTicket(ticket,actor,file)||signal.aborted)return false;
  const bytes=await row.photo.bytes();
  if(bytes.byteLength!==file.bytes||signal.aborted)return false;
  const controller=new AbortController();
  const stop=()=>controller.abort();
  signal.addEventListener('abort',stop,{once:true});
  const timer=setTimeout(stop,photoDeadline(file.bytes));
  try {
    // No session/cookies. A conditional PUT may already have completed on a prior attempt.
    const init:RequestInit={method:'PUT',headers:ticket.headers,body:bytes,
      credentials:'omit',redirect:'error',signal:controller.signal};
    const response=report && typeof XMLHttpRequest!=='undefined'
      ?await transferPhoto(ticket.url,init,file.bytes,report):await fetch(ticket.url,init);
    await response.body?.cancel().catch(()=>{});
    return response.ok||response.status===412;
  } finally { clearTimeout(timer); signal.removeEventListener('abort',stop); }
}

// Only durable new photos can take the direct path. Replacements always require
// review and the original conditional single-slot writer.
export async function prepareDirectPhotos(api:MobileApi,work:DraftWorkController,contract:number,actor:number,
  rows:ContractPendingPhoto[],reviews:PhotoReview[],signal:AbortSignal) {
  const local=work.getHead()?.work.photos;
  const files:DraftPhotoUpload[]=[];
  for(const [i,row] of rows.entries()){
    const photo=local?.find(p=>p.id===row.id&&!p.discarded&&p.slot===row.slot);
    const {review,receipt}=reviews[i],target=review.target;
    if(!photo||!row.durable||review.photo||receipt||target.canWrite===false||!target.snapshot)continue;
    files.push({slot:row.slot,photoId:row.id,bytes:photo.bytes,sha256:photo.sha256,
      snapshot:target.snapshot,revision:target.revision,referenceRevision:target.referenceRevision});
  }
  const ready=new Map<string,{file:DraftPhotoUpload;ticket:DraftPhotoTicket}>();
  if(files.length){
    const tickets=await api.signDraftPhotos(contract,actor,files,signal);
    files.forEach((file,i)=>ready.set(file.photoId,{file,ticket:tickets[i]}));
  }
  return ready;
}

export function initialPhotoWindow(bytes:number){
  return slowUplink() || bytes>=512*1024 ? 1 : 2;
}

export function photoWindow(ms:number,success:boolean) {
  return slowUplink()||!success||ms>8000?1:ms>3000?2:MAX_DIRECT_PHOTOS;
}

export async function stagePhotoWindow(
  items:{row:ContractPendingPhoto;file:DraftPhotoUpload;ticket:DraftPhotoTicket}[],
  actor:number,signal:AbortSignal,progress:(active:number)=>void,put=putDraftPhoto,report?:ReportTransfer
) {
  const start=Date.now();
  const samples=new Map<string,Parameters<ReportTransfer>[0]>();
  const total=items.reduce((sum,item)=>sum+item.file.bytes,0);
  let active=items.length;
  progress(active);
  const sent=await Promise.all(items.map(async ({file,ticket,row})=>{
    try {
      for(let n=0;n<2&&!signal.aborted;n++){
        if(n)await new Promise(resolve=>setTimeout(resolve,600));
        try {
          if(await put(file,ticket,actor,row,signal,report ? sample=>{
            samples.set(file.photoId,sample);
            const current=[...samples.values()];
            const bytes=current.reduce((sum,s)=>sum+s.loaded,0);
            report({total,loaded:bytes,waiting:bytes>=total,
              speed:current.reduce((sum,s)=>sum+(s.waiting?0:s.speed),0),
              slow:current.some(s=>s.slow)});
          }:undefined))return true;
        }
        catch { /* Safe to retry the same immutable private object. */ }
        if(items.length>1 && slowUplink())break;
      }
      return false;
    } finally { progress(--active); }
  }));
  return {sent,window:photoWindow(Date.now()-start,sent.every(Boolean))};
}
