import 'server-only';
import type { PoolClient } from 'pg';
import { ownerDatabase } from './himoto-database';
import { openIntegrationSecret } from './integration-secrets';
import {
  telegramCall, telegramMediaBatches, canUploadRejectedTelegramMedia, requireTelegramTime,
  TelegramContinuation, TelegramDeliveryError,
  TELEGRAM_DISPATCH_BUDGET_MS, TELEGRAM_MEDIA_TIMEOUT_MS, TELEGRAM_TEXT_TIMEOUT_MS, TELEGRAM_VIDEO_TIMEOUT_MS,
  type Media,
} from './telegram-delivery';
import type {Attachment} from './contract-notification-content';
import {SHIFT_STOCK_CATEGORY} from '../../../shared/shift-stock-check';
import {OWNERSHIP_SHIFT_HEADING} from '../../../shared/shift-telegram-text';
import {telegramBotIdentity,type DeliveryTarget} from './telegram-retractions';

type Database=Pick<PoolClient,'query'>;
export type ReportTelegramRoute = 'store' | 'ownership_new' | 'ownership_renewal';
export async function queueReportTelegram(db:Database,key:string,store:number,text:string,route:ReportTelegramRoute,attachments:Attachment[]=[]) {
  if(!text.trim()||text.length>4000)throw new Error('Báo cáo vượt giới hạn Telegram.');
  await db.query(`INSERT INTO himoto.management_report_deliveries(delivery_key,store_id,route,text,attachments)
    VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT(delivery_key) DO NOTHING`,[key,store,route,text,JSON.stringify(attachments)]);
}
export async function shiftTelegramAttachments(
  db:Database,id:number,stage:'pgd'|'audit',stockPlatePhotoIds:string[] = [],
):Promise<Attachment[]>{
  return(await db.query(`SELECT 'shift-'||stage||'-'||id::text AS slot,mime_type,encode(data,'base64') AS bytes,
    cloudinary_public_id,cloudinary_cloud_name,cloudinary_version,object_bucket,object_key,object_etag
    FROM himoto.management_shift_media WHERE report_id=$1 AND stage=$2
      AND (category<>$3 OR ($2='pgd' AND id=ANY($4::uuid[])))
    UNION ALL SELECT 'shift-legacy-'||slot,mime_type,encode(data,'base64'),NULL::text,NULL::text,NULL::integer,object_bucket,object_key,object_etag
    FROM himoto.management_shift_photos WHERE report_id=$1 AND $2='pgd' ORDER BY slot`,
    [id,stage,SHIFT_STOCK_CATEGORY,stockPlatePhotoIds])).rows;
}
export async function reportTelegramSettings(db:Database,route:string,store:number) {
  const settings=(await db.query('SELECT bot_cipher,updated_at FROM himoto.management_telegram_settings WHERE singleton=true')).rows[0];
  const isOwnership=route==='ownership_new'||route==='ownership_renewal';
  const target=(await db.query(isOwnership
    ?'SELECT chat_id,thread_id,enabled,updated_at FROM himoto.management_ownership_telegram WHERE route=$1'
    :'SELECT chat_id,thread_id,enabled,updated_at FROM himoto.management_store_telegram WHERE store_id=$1',
    isOwnership?[route]:[store])).rows[0];
  return {settings,target};
}
const MAX_INLINE_RATE_WAIT_SECONDS = 65;
const MAX_INLINE_RATE_RETRIES = 4;
const RATE_LIMIT_COOLDOWN_SECONDS = 30;
const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** A committed outbox entry is claimed once. Ambiguous sends never retry. */
export async function deliverReportTelegram(
  key:string,
  db:Database=ownerDatabase,
  send:typeof fetch=fetch,
  deadline=Date.now()+TELEGRAM_DISPATCH_BUDGET_MS,
  sleep:(ms:number)=>Promise<void>=defaultSleep,
) {
  await db.query(`UPDATE himoto.management_report_deliveries SET status='unknown',error_code='INTERRUPTED',updated_at=now()
    WHERE delivery_key=$1 AND suppressed_at IS NULL AND status='sending' AND updated_at<now()-interval '3 minutes'`,[key]);
  const row=(await db.query(`UPDATE himoto.management_report_deliveries SET status='sending',updated_at=now(),error_code=NULL
    WHERE delivery_key=$1 AND suppressed_at IS NULL AND status IN ('pending','failed','awaiting_config') RETURNING *`,[key])).rows[0];
  if(!row)return;
  let attempted=false;
  let rateRetries=0;
  try {
    const {settings,target:configured}=await reportTelegramSettings(db,row.route,Number(row.store_id));
    if(!settings?.bot_cipher||!configured?.chat_id||configured.enabled===false){
      await db.query("UPDATE himoto.management_report_deliveries SET status='awaiting_config',updated_at=now() WHERE delivery_key=$1",[key]);return;
    }
    const {token}=openIntegrationSecret<{token:string}>(settings.bot_cipher);
    const ids:number[]=Array.isArray(row.media_ids)?[...row.media_ids]:[],photos:Attachment[]=Array.isArray(row.attachments)?row.attachments:[];
    if(ids.length>photos.length||ids.some(id=>!Number.isSafeInteger(id)||id<1))throw new TelegramDeliveryError('INVALID_REPORT_RECEIPT');
    const botId=telegramBotIdentity(token);
    const target:DeliveryTarget=row.delivery_target||{chat_id:configured.chat_id,thread_id:configured.thread_id,
      bot_id:botId,started_at:new Date().toISOString()};
    if(target.bot_id!==botId)throw new TelegramDeliveryError('BOT_CHANGED');
    if(target.chat_id!==configured.chat_id||String(target.thread_id??'')!==String(configured.thread_id??'')){
      throw new TelegramDeliveryError('REPORT_TARGET_CHANGED');
    }
    if(!row.delivery_target){
      if((ids.length||row.text_sent)&&[settings.updated_at,configured.updated_at].some(at=>Date.parse(at)>Date.parse(row.created_at))){
        throw new TelegramDeliveryError('REPORT_TARGET_UNCERTAIN');
      }
      if(ids.length||row.text_sent)target.started_at=new Date(row.created_at).toISOString();
      await db.query('UPDATE himoto.management_report_deliveries SET delivery_target=$2::jsonb WHERE delivery_key=$1',[key,JSON.stringify(target)]);
    }
    let stopped=false;
    const ensureStillActive=async()=>{
      const current=(await db.query(
        'SELECT status,suppressed_at FROM himoto.management_report_deliveries WHERE delivery_key=$1',
        [key],
      )).rows[0];
      return Boolean(current&&current.status==='sending'&&!current.suppressed_at);
    };
    // Confirmed 429 sent zero messages in this call; wait out retry_after or yield back to pending.
    const withRateLimit=async<T>(workMs:number,action:()=>Promise<T>):Promise<T|null>=>{
      while(true){
        requireTelegramTime(deadline,workMs);
        try{return await action();}catch(error){
          if(!(error instanceof TelegramDeliveryError&&error.definiteFailure&&error.message==='TELEGRAM_429'))throw error;
          attempted=false;
          const waitSeconds=error.retryAfterSeconds;
          if(waitSeconds&&waitSeconds<=MAX_INLINE_RATE_WAIT_SECONDS&&rateRetries<MAX_INLINE_RATE_RETRIES
            &&Date.now()+(waitSeconds+1)*1000+workMs+10_000<=deadline){
            rateRetries++;
            await db.query("UPDATE himoto.management_report_deliveries SET error_code='DELIVERY_RATE_LIMIT',updated_at=now() WHERE delivery_key=$1 AND suppressed_at IS NULL",[key]);
            await sleep((waitSeconds+1)*1000);
            if(!await ensureStillActive()){stopped=true;return null;}
            await db.query("UPDATE himoto.management_report_deliveries SET updated_at=now() WHERE delivery_key=$1 AND status='sending' AND suppressed_at IS NULL",[key]);
            continue;
          }
          throw new TelegramContinuation('DELIVERY_RATE_LIMIT');
        }
      }
    };
    const sendBatch=async(batch:Media[])=>{
      const video=batch.length===1&&batch[0].type==='video/mp4';
      const workMs=video?TELEGRAM_VIDEO_TIMEOUT_MS:TELEGRAM_MEDIA_TIMEOUT_MS;
      const sentIds=await withRateLimit(workMs,async()=>{
        const form=new FormData();form.append('chat_id',target.chat_id);if(target.thread_id)form.append('message_thread_id',String(target.thread_id));
        if(batch.length===1){if(batch[0].url)form.append(video?'video':'photo',batch[0].url);else form.append(video?'video':'photo',new Blob([new Uint8Array(batch[0].data!)],{type:batch[0].type}),video?'video-ca.mp4':'anh-ca.jpg');if(video)form.append('supports_streaming','true');}
        else{form.append('media',JSON.stringify(batch.map((file,index)=>({type:'photo',media:file.url||`attach://image${index}`}))));batch.forEach((file,index)=>{if(file.data)form.append(`image${index}`,new Blob([new Uint8Array(file.data)],{type:file.type}),`anh-${index+1}.jpg`);});}
        await db.query("UPDATE himoto.management_report_deliveries SET error_code='DELIVERY_IN_FLIGHT',updated_at=now() WHERE delivery_key=$1",[key]);attempted=true;
        return telegramCall(token,batch.length>1?'sendMediaGroup':video?'sendVideo':'sendPhoto',form,send,batch.length);
      });
      if(!sentIds)return;
      ids.push(...sentIds);
      await db.query("UPDATE himoto.management_report_deliveries SET media_ids=$2::jsonb,error_code=NULL,updated_at=now() WHERE delivery_key=$1",[key,JSON.stringify(ids)]);attempted=false;
    };
    for await(const batch of telegramMediaBatches(photos,ids.length,deadline)){
      const offset=ids.length;
      try{await sendBatch(batch);}catch(error){
        if(!canUploadRejectedTelegramMedia(error))throw error;
        // Telegram explicitly rejected this request; only this unsent group may fall back to bytes.
        attempted=false;for await(const upload of telegramMediaBatches(photos.slice(offset,offset+batch.length),0,deadline,true)){await sendBatch(upload);if(stopped)return;}
      }
      if(stopped)return;
    }
    if(!row.text_sent){
      const textIds=await withRateLimit(TELEGRAM_TEXT_TIMEOUT_MS,async()=>{
        await db.query("UPDATE himoto.management_report_deliveries SET error_code='DELIVERY_IN_FLIGHT',updated_at=now() WHERE delivery_key=$1",[key]);attempted=true;
        const entities = row.text.startsWith(`${OWNERSHIP_SHIFT_HEADING}\n`)
          ? [{type:'bold',offset:0,length:OWNERSHIP_SHIFT_HEADING.length}] : undefined;
        return telegramCall(token,'sendMessage',{chat_id:target.chat_id,...(target.thread_id?{message_thread_id:Number(target.thread_id)}:{}),text:row.text,entities},send);
      });
      if(!textIds)return;
      await db.query(`UPDATE himoto.management_report_deliveries SET status='sent',
        delivery_target=CASE WHEN message_id IS NULL THEN delivery_target ELSE
          jsonb_set(delivery_target,'{prior_text_ids}',COALESCE(delivery_target->'prior_text_ids','[]'::jsonb)||jsonb_build_array(message_id)) END,
        message_id=$2,text_sent=true,error_code=NULL,updated_at=now() WHERE delivery_key=$1`,[key,textIds[0]]);attempted=false;
    }else await db.query("UPDATE himoto.management_report_deliveries SET status='sent',error_code=NULL,updated_at=now() WHERE delivery_key=$1",[key]);
  }catch(error){
    if(error instanceof TelegramContinuation&&!attempted){
      const code=error.message==='DELIVERY_RATE_LIMIT'?'DELIVERY_RATE_LIMIT':'DELIVERY_CONTINUE';
      await db.query("UPDATE himoto.management_report_deliveries SET status='pending',error_code=$2,updated_at=now() WHERE delivery_key=$1 AND suppressed_at IS NULL",[key,code]);
      return;
    }
    const definite=!attempted||error instanceof TelegramDeliveryError&&error.definiteFailure;
    await db.query('UPDATE himoto.management_report_deliveries SET status=$2,error_code=$3,updated_at=now() WHERE delivery_key=$1',
      [key,definite?'failed':'unknown',error instanceof TelegramDeliveryError?error.message:'DELIVERY_FAILED']);
  }
}

/** Background scheduler entry: resume pending shift/report deliveries that hit budget or rate limits. */
export async function dispatchPendingReportTelegram(
  db:Database=ownerDatabase,
  send:typeof fetch=fetch,
  limit=2,
  deadline=Date.now()+TELEGRAM_DISPATCH_BUDGET_MS,
  sleep:(ms:number)=>Promise<void>=defaultSleep,
) {
  await db.query(`UPDATE himoto.management_report_deliveries SET status='unknown',error_code='INTERRUPTED',updated_at=now()
    WHERE suppressed_at IS NULL AND status='sending' AND updated_at<now()-interval '3 minutes'`);
  if(Date.now()+TELEGRAM_TEXT_TIMEOUT_MS+15_000>deadline)return {attempted:0};
  const rows=(await db.query<{delivery_key:string}>(`SELECT delivery_key FROM himoto.management_report_deliveries
    WHERE suppressed_at IS NULL AND status='pending'
      AND (error_code IS DISTINCT FROM 'DELIVERY_RATE_LIMIT' OR updated_at<=now()-($2::integer*interval '1 second'))
    ORDER BY created_at,delivery_key LIMIT $1`,[limit,RATE_LIMIT_COOLDOWN_SECONDS])).rows;
  let attempted=0;
  for(const item of rows){
    if(Date.now()+TELEGRAM_TEXT_TIMEOUT_MS+15_000>deadline)break;
    attempted++;
    await deliverReportTelegram(item.delivery_key,db,send,deadline,sleep);
  }
  return {attempted};
}
