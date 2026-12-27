import { withRequestDeadline } from '@/lib/request-deadline';
import { slowUplink } from '../../../shared/photo-transfer';
import { prepareRecordPhoto,uploadRecordMedia,type MediaUploadReceipt } from './record-photos';
import { VideoValidationError } from './video-media';
import type { ShiftMedia } from './shift-audits';
import type { BrowserLocation } from './browser-geolocation';
export class UnconfirmedSaveError extends Error {}
export class ShiftApiError extends Error {
  constructor(message:string,public code?:string){super(message);}
}
export async function shiftApi<T>(url:string,options?:RequestInit,timeoutMs?:number):Promise<T>{
  const deadlineMs=timeoutMs??(options?.signal?120_000:60_000);
  const timeoutMessage='Hết thời gian chờ phản hồi từ máy chủ, chưa xác nhận được kết quả lưu.';
  let response:Response,result:{data?:T;message?:string;code?:string}|null;
  try{
    ({response,result}=await withRequestDeadline(async signal=>{
      const res=await fetch(url,{...options,signal,cache:'no-store',credentials:'same-origin'});
      const body=await res.json().catch(()=>null);
      return {response:res,result:body};
    },deadlineMs,timeoutMessage,options?.signal??undefined));
  }catch(error){
    if(options?.signal?.aborted)throw error;
    const message=error instanceof Error&&error.message===timeoutMessage?timeoutMessage:'Mất kết nối, chưa xác nhận được kết quả lưu.';
    throw new UnconfirmedSaveError(message);
  }
  if(response.status>=500||response.ok&&!result?.data)throw new UnconfirmedSaveError(result?.message || 'Chưa xác nhận được kết quả lưu.');
  if(!response.ok||!result?.data)throw new ShiftApiError(result?.message||'Không xử lý được báo cáo.',result?.code);
  return result.data;
}
export type PendingShiftFile={category:string;file:File;gps?:BrowserLocation|null};
export type ShiftUpload={slot:string;file:File;key:string;gps?:BrowserLocation|null;prepared?:File;cloud?:MediaUploadReceipt;saved:boolean};
export async function uploadShiftEvidence(
  id:number,
  revision:number,
  stage:'pgd'|'audit',
  item:ShiftUpload,
  onProgress?:(message:string)=>void,
):Promise<{revision:number;media:ShiftMedia}>{
  const video=item.file.type.startsWith('video/');
  if(video){
    if(!item.file.size||item.file.size>45*1024*1024)throw Error('Video kiểm kê tối đa 45 MB.');
    const reportProgress=(progress:{message:string;percent?:number})=>onProgress?.(progress.percent!=null?`${progress.message} (${progress.percent}%)`:progress.message);
    if(!item.cloud){
      try{item.cloud=await uploadRecordMedia(item.file,false,{maxDuration:180,onProgress:reportProgress});}
      catch(error){
        if(error instanceof VideoValidationError)throw error;
        item.cloud=await uploadRecordMedia(item.file,true,{maxDuration:180,onProgress:reportProgress});
      }
    }
  }else{
    if(!item.prepared){
      onProgress?.('Đang chuẩn bị ảnh…');
      const scene=item.slot==='vehicles'||item.slot==='door';
      item.prepared=await prepareRecordPhoto(item.file, scene
        ? (slowUplink()?{maxEdge:1200,quality:0.72,targetBytes:280*1024}:{maxEdge:1440,quality:0.76,targetBytes:400*1024})
        : { maxEdge: 1600, quality: 0.82 });
    }
  }
  onProgress?.('Đang tải tệp lên máy chủ…');
  const url=`/api/auth/shift-reports/${id}/media/${item.key}`;
  const data=await shiftApi<{revision:number}>(url,{method:'PUT',headers:{'Content-Type':video?'application/json':item.prepared!.type,
    'x-shift-request-id':item.key,'x-report-revision':String(revision),'x-shift-category':item.slot,'x-shift-stage':stage,'x-file-name':encodeURIComponent(item.file.name),
    ...(item.gps!==undefined?{'x-capture-gps':item.gps?JSON.stringify(item.gps):'unavailable'}:{})},
    body:video?JSON.stringify(item.cloud):item.prepared},90_000);
  return {...data,media:{id:item.key,category:item.slot,stage,mime_type:video?'video/mp4':item.prepared!.type,url,filename:item.file.name}};
}
