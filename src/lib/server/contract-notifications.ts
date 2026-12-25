import 'server-only';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { ownerDatabase } from './himoto-database';
import { openIntegrationSecret } from './integration-secrets';
import { telegramCall, telegramMediaBatches, remainingAlbums, canUploadRejectedTelegramMedia, canReplaceRejectedTelegramFile, requireTelegramTime, TelegramContinuation, TelegramDeliveryError, TELEGRAM_DISPATCH_BUDGET_MS, TELEGRAM_MEDIA_TIMEOUT_MS, TELEGRAM_TEXT_TIMEOUT_MS, TELEGRAM_VIDEO_TIMEOUT_MS, type Media,type TelegramMediaReceipt } from './telegram-delivery';
import { cachedTelegramMedia,rememberTelegramMedia,forgetTelegramMedia } from './telegram-media-cache';
import { copyContractCustomerPhotos } from './contract-customer-photos';
import { CONTRACT_TELEGRAM_ROUTE_SQL } from './contract-telegram-routing';
import { VEHICLE_ORDER_SQL } from './contract-classification';
import { dispatchTelegramRetractions,telegramBotIdentity } from './telegram-retractions';
import { TelegramPreparationError } from './telegram-time';
import { TelegramAlbumPace } from './telegram-delivery';
import { reserveTelegramMessages, shareTelegramCooldown, TelegramGroupWait } from './telegram-pacing';

import type { ContractEventType } from '@/lib/management/contract-telegram';
import { contractNotificationText, hydrateNotificationPhotos, notificationHash, notificationPayload, vehicleSwapFees, type NotificationPayload, type RenewalNotice } from './contract-notification-content';
export { contractNotificationText } from './contract-notification-content';
type Database=Pick<PoolClient,'query'>;
export async function queueContractNotification(client:Database,orderId:number,kind:ContractEventType,eventKey:string,actorId:number,phase:string|string[],renewal?:RenewalNotice) {
  const phases=Array.isArray(phase)?phase:[phase];
  if(phases.includes('rental'))await copyContractCustomerPhotos(client,orderId,actorId);
  const {store_id,...payload}=await notificationPayload(client,orderId,kind,actorId,phases,renewal);
  await client.query(`INSERT INTO himoto.management_contract_notifications(id,order_id,store_id,event_key,root_event_key,event_type,payload,photo_slots,photo_phases,content_hash,status)
    VALUES($1,$2,$3,$4,$4,$5,$6,$7,$8,$9,'manual') ON CONFLICT(event_key) DO NOTHING`,[randomUUID(),orderId,store_id,eventKey,kind,JSON.stringify(payload),JSON.stringify(payload.photos.map(photo=>photo.slot)),JSON.stringify(phases),notificationHash(kind,payload)]);
}
/** Claims are committed before calling Telegram. An uncertain send is never retried automatically. */
export async function dispatchContractNotifications(send:typeof fetch=fetch,limit=5,database:Database=ownerDatabase,orderIds?:number[],vehicleEventIds?:number[],deadline=Date.now()+TELEGRAM_DISPATCH_BUDGET_MS,batteryContractIds?:number[]) {
  if(!vehicleEventIds&&!batteryContractIds)await dispatchTelegramRetractions(send,Math.min(limit,3),database,orderIds,Math.min(deadline,Date.now()+90_000));
  const settings=(await database.query('SELECT bot_cipher FROM himoto.management_telegram_settings WHERE singleton=true')).rows[0];
  if(!settings?.bot_cipher){await database.query("UPDATE himoto.management_contract_notifications SET status='awaiting_config' WHERE status='pending' AND delivery_mode='manual'");return {sent:0,configured:false};}
  const {token}=openIntegrationSecret<{token:string}>(settings.bot_cipher);let sent=0;
  for(let index=0;index<limit;index++) {
    if(Date.now()+TELEGRAM_MEDIA_TIMEOUT_MS+55_000>deadline)break;
    const leaseId=randomUUID();
    // Resume a blocked topic's owner even when a refresh targets a different contract.
    // An atomic lease serializes complete media + summary blocks in the same Telegram topic.
    const row=(await database.query(`WITH routed AS MATERIALIZED (
      SELECT n.id,target.chat_id,target.thread_id FROM himoto.management_contract_notifications n
      LEFT JOIN himoto.orders o ON o.id=n.order_id
      LEFT JOIN himoto.stores s ON s.id=o.store_id
      LEFT JOIN LATERAL (
        SELECT chat_id,thread_id FROM himoto.management_store_telegram
          WHERE ${CONTRACT_TELEGRAM_ROUTE_SQL}='store' AND store_id=n.store_id AND enabled
        UNION ALL
        SELECT chat_id,thread_id FROM himoto.management_ownership_telegram
          WHERE route=${CONTRACT_TELEGRAM_ROUTE_SQL} AND enabled
      ) g ON true
      LEFT JOIN LATERAL (SELECT COALESCE(n.delivery_target->>'chat_id',g.chat_id) AS chat_id,
        CASE WHEN n.delivery_target IS NULL THEN g.thread_id ELSE (n.delivery_target->>'thread_id')::integer END AS thread_id) target ON true
      WHERE n.delivery_mode='manual' AND n.status IN ('pending','sending')
        AND (n.order_id IS NULL OR ${VEHICLE_ORDER_SQL})
    ), requested AS MATERIALIZED (
      SELECT target.* FROM routed target JOIN himoto.management_contract_notifications n ON n.id=target.id
      WHERE ($1::bigint[] IS NULL OR n.order_id=ANY($1))
        AND ($3::bigint[] IS NULL OR n.vehicle_event_id=ANY($3))
        AND ($4::bigint[] IS NULL OR n.battery_contract_id=ANY($4))
    ), candidate AS MATERIALIZED (
      SELECT n.id,target.chat_id,target.thread_id FROM himoto.management_contract_notifications n
      JOIN routed target ON target.id=n.id
      WHERE n.delivery_mode='manual' AND n.status IN ('pending','sending')
        AND (EXISTS(SELECT 1 FROM requested wanted WHERE wanted.id=n.id)
        OR EXISTS(SELECT 1 FROM himoto.management_telegram_delivery_leases dependency
          JOIN requested waiting ON waiting.chat_id=dependency.chat_id AND COALESCE(waiting.thread_id,0)=dependency.thread_id
          WHERE dependency.notice_id=n.id AND (n.status='sending' OR n.status='pending' AND n.error_code='DELIVERY_CONTINUE')))
        AND NOT EXISTS(SELECT 1 FROM himoto.management_telegram_delivery_leases live
          WHERE live.notice_id=n.id AND live.expires_at>clock_timestamp())
        AND (target.chat_id IS NULL OR NOT EXISTS(SELECT 1 FROM himoto.management_telegram_delivery_leases l
          WHERE l.chat_id=target.chat_id AND l.thread_id=COALESCE(target.thread_id,0) AND l.notice_id<>n.id
            AND (l.expires_at>clock_timestamp() OR EXISTS(SELECT 1 FROM himoto.management_contract_notifications held
              WHERE held.id=l.notice_id AND (held.status='sending' OR held.status='pending' AND held.error_code='DELIVERY_CONTINUE')))))
      ORDER BY n.created_at,n.id FOR UPDATE OF n SKIP LOCKED LIMIT 1
    ), lease AS (
      INSERT INTO himoto.management_telegram_delivery_leases(chat_id,thread_id,lease_id,notice_id,expires_at)
      SELECT chat_id,COALESCE(thread_id,0),$2::uuid,id,clock_timestamp()+interval '5 minutes' FROM candidate WHERE chat_id IS NOT NULL
      ON CONFLICT(chat_id,thread_id) DO UPDATE SET lease_id=EXCLUDED.lease_id,notice_id=EXCLUDED.notice_id,expires_at=EXCLUDED.expires_at
      WHERE management_telegram_delivery_leases.expires_at<=clock_timestamp() RETURNING lease_id
    ) UPDATE himoto.management_contract_notifications n SET status='sending' FROM candidate c
      WHERE n.id=c.id AND (c.chat_id IS NULL OR EXISTS(SELECT 1 FROM lease)) RETURNING n.*,c.chat_id,c.thread_id`,[orderIds||null,leaseId,vehicleEventIds||null,batteryContractIds||null])).rows[0];
    if(!row)break;
    if(!row.chat_id){await database.query("UPDATE himoto.management_contract_notifications SET status='awaiting_config' WHERE id=$1",[row.id]);continue;}
    const payload=row.payload as NotificationPayload,ids:number[]=Array.isArray(row.message_ids)?[...row.message_ids]:[];
    const target={chat_id:row.chat_id,...(row.thread_id?{message_thread_id:row.thread_id}:{})};
    let contacted=false,continued=false,migrated=false,retrySeconds=0,leaseReleased=false;
    const deliveryStarted=Date.now(),botId=telegramBotIdentity(token);
    const initialTarget=JSON.stringify({chat_id:row.chat_id,thread_id:row.thread_id||null,bot_id:botId,started_at:new Date().toISOString()});
    let targetSaved=Boolean(row.delivery_target);
    let mediaRequests=0,reusedMedia=0,sourceBytes=0,uploadedBytes=0;
    try {
      if(row.error_code==='DELIVERY_IN_FLIGHT'||ids.some(id=>!Number.isSafeInteger(id)||id<=0)||ids.length&&row.error_code!=='DELIVERY_CONTINUE')
        throw new TelegramDeliveryError('SEND_UNCERTAIN');
      if(row.delivery_target?.bot_id&&row.delivery_target.bot_id!==botId)throw new TelegramDeliveryError('BOT_CHANGED',true);
      const originalPhotos=await hydrateNotificationPhotos(database,row.order_id==null?null:Number(row.order_id),payload.photos||[]);
      // Cache failures cannot prevent delivery of the original verified source.
      const photos=await cachedTelegramMedia(database,botId,originalPhotos).catch(()=>{console.error('Telegram media cache read failed.');return originalPhotos;});
      if(ids.length>photos.length)throw new TelegramDeliveryError('SEND_UNCERTAIN');
      // The footer clock is when this message is delivered, not when the row was queued.
      let text=contractNotificationText(row.event_type,payload,new Date().toISOString());
      const upload=Array.isArray(row.delivery_review)&&row.delivery_review.some((review: {outcome?:string}) => ['media_upload_fallback','media_file_fallback','resume_remaining'].includes(review.outcome||''));
      let albums=Array.isArray(row.delivery_review) ? row.delivery_review.filter((step:{outcome?:string;media_count?:number})=>
        step.outcome==='media_received' && Number(step.media_count)>1).length : 0;
      const pace = row.order_id!=null && !upload && process.env.HIMOTO_ADAPTIVE_ALBUMS!=='0' ? new TelegramAlbumPace() : undefined;
      const sendBatch=async(batch:Media[],fallback=false)=>{
        const album=row.order_id!=null && batch.length>1 ? {
          album_index:albums+1,
          album_total:albums+1+remainingAlbums(photos,ids.length+batch.length,upload||fallback,pace),
        } : {};
        const video=batch.length===1&&batch[0].type==='video/mp4';
        const started=Date.now(),offset=ids.length,bytes=batch.reduce((sum,file)=>sum+(file.data?.length||0),0);
        requireTelegramTime(deadline,video?TELEGRAM_VIDEO_TIMEOUT_MS:TELEGRAM_MEDIA_TIMEOUT_MS);
        await reserveTelegramMessages(database,row.chat_id,batch.length);
        if(mediaRequests>0)await database.query("UPDATE himoto.management_telegram_delivery_leases SET expires_at=clock_timestamp()+interval '5 minutes' WHERE lease_id=$1",[leaseId]);
        const form=new FormData();form.append('chat_id',row.chat_id);if(row.thread_id)form.append('message_thread_id',String(row.thread_id));
        // Persist before the POST: a killed worker cannot turn an in-flight send into a replay.
        await database.query(targetSaved
          ?"UPDATE himoto.management_contract_notifications SET error_code='DELIVERY_IN_FLIGHT',delivery_review=delivery_review||$2::jsonb WHERE id=$1"
          :"UPDATE himoto.management_contract_notifications SET delivery_target=COALESCE(delivery_target,$3::jsonb),error_code='DELIVERY_IN_FLIGHT',delivery_review=delivery_review||$2::jsonb WHERE id=$1",
          targetSaved?[row.id,JSON.stringify([{outcome:'media_sending',at:new Date().toISOString(),media_offset:offset,media_count:batch.length,upload_bytes:bytes,...album}])]:[row.id,JSON.stringify([{outcome:'media_sending',at:new Date().toISOString(),media_offset:offset,media_count:batch.length,upload_bytes:bytes,...album}]),initialTarget]);
        targetSaved=true;
        contacted=true;
        const acceptedMedia:(TelegramMediaReceipt|null)[]=[];
        mediaRequests++;
        if(batch.length===1){
          if(batch[0].file_id||batch[0].url)form.append(video?'video':'photo',(batch[0].file_id||batch[0].url)!);
          else form.append(video?'video':'photo',new Blob([new Uint8Array(batch[0].data!)],{type:batch[0].type}),video?'video-hop-dong.mp4':'anh-hop-dong.jpg');
          if(video)form.append('supports_streaming','true');
          ids.push(...await telegramCall(token,video?'sendVideo':'sendPhoto',form,send,1,acceptedMedia));
        }
        else {
          form.append('media',JSON.stringify(batch.map((file,i)=>({type:'photo',media:file.file_id||file.url||`attach://photo${i}`}))));
          batch.forEach((file,i)=>{if(file.data)form.append(`photo${i}`,new Blob([new Uint8Array(file.data)],{type:file.type}),`anh-${i+1}.jpg`);});
          ids.push(...await telegramCall(token,'sendMediaGroup',form,send,batch.length,acceptedMedia));
        }
        contacted=false;
        pace?.record(batch.length,bytes,Date.now()-started);
        const preparedBytes=batch.reduce((sum,file)=>sum+(file.source_bytes||0),0);
        await database.query("UPDATE himoto.management_contract_notifications SET message_ids=$2,error_code='DELIVERY_CONTINUE',delivery_review=delivery_review||$3::jsonb WHERE id=$1",
          [row.id,JSON.stringify(ids),JSON.stringify([{outcome:'media_received',at:new Date().toISOString(),media_offset:offset,media_count:batch.length,
            duration_ms:Date.now()-started,source_bytes:preparedBytes,upload_bytes:bytes,
            ...(video&&batch[0].url_bytes?{url_bytes:batch[0].url_bytes,compact_video:!!batch[0].compact_video}:{}),cached_media:batch.filter(file=>file.file_id).length}])]);
        if(batch.length>1)albums++;
        reusedMedia+=batch.filter(file=>file.file_id).length;
        sourceBytes+=preparedBytes;uploadedBytes+=bytes;
        // Persist acknowledged IDs first. Cache bookkeeping never makes a successful POST replayable.
        await rememberTelegramMedia(database,botId,batch,acceptedMedia).catch(()=>console.error('Telegram media cache write failed.'));
      };
      // Only acknowledged media is skipped when the worker resumes a deliberate continuation.
      for await(const batch of telegramMediaBatches(photos,ids.length,deadline,upload,row.order_id!=null,pace)) {
        try { await sendBatch(batch); }
        catch(error) {
          const replaceFiles=batch.some(file=>file.file_id)&&canReplaceRejectedTelegramFile(error);
          if(!replaceFiles&&(!batch.some(file=>file.url)||!canUploadRejectedTelegramMedia(error)))throw error;
          contacted=false; // Telegram explicitly rejected this batch; it has no message IDs.
          if(replaceFiles)await forgetTelegramMedia(database,botId,batch).catch(()=>console.error('Telegram media cache eviction failed.'));
          const failure=error as TelegramDeliveryError;
          await database.query("UPDATE himoto.management_contract_notifications SET error_code='DELIVERY_CONTINUE',delivery_review=delivery_review||$2::jsonb WHERE id=$1",
            [row.id,JSON.stringify([{outcome:replaceFiles?'media_file_fallback':'media_upload_fallback',at:new Date().toISOString(),error_code:failure.message,description:failure.description,method:failure.method,media_offset:ids.length,media_count:batch.length}])]);
          const remaining=photos.slice(ids.length,ids.length+batch.length);
          // Download the rejected batch, split uploads by bytes, checkpoint each accepted part.
          for await(const files of telegramMediaBatches(remaining,0,deadline,true,row.order_id!=null))await sendBatch(files,true);
        }
      }
      // One closing message follows every photo/video, never between albums.
      requireTelegramTime(deadline,TELEGRAM_TEXT_TIMEOUT_MS);
      await reserveTelegramMessages(database,row.chat_id,1);
      // A swap receipt may be approved or cancelled while the albums are uploading.
      // Freeze the exact fee breakdown and hash before posting the closing text.
      if(row.event_type==='vehicle_swap'){
        const swapId=Number(/^vehicle-swap-([1-9]\d{0,14})$/.exec(row.photo_phases?.[0]||'')?.[1]);
        if(!payload.vehicle_swap||!row.order_id||!swapId||row.photo_phases.length!==1||row.root_event_key!==`vehicle-swap:${row.order_id}:${swapId}`)
          throw new TelegramPreparationError('Không xác định được lượt đổi xe để đối chiếu phí.');
        const fees=await vehicleSwapFees(database,Number(row.order_id),swapId);
        if(fees.length)payload.vehicle_swap.fees=fees;
        else delete payload.vehicle_swap.fees;
        text=contractNotificationText('vehicle_swap',payload,new Date().toISOString());
        const saved=await database.query(`UPDATE himoto.management_contract_notifications
          SET payload=jsonb_set(payload,'{vehicle_swap}',$2::jsonb),content_hash=$3
          WHERE id=$1 AND status='sending' AND EXISTS(SELECT 1 FROM himoto.management_telegram_delivery_leases WHERE lease_id=$4 AND notice_id=$1)
          RETURNING id`,[row.id,JSON.stringify(payload.vehicle_swap),notificationHash('vehicle_swap',payload),leaseId]);
        if(!saved.rows.length)throw new TelegramDeliveryError('SEND_UNCERTAIN');
      }
      await database.query(targetSaved
        ?"UPDATE himoto.management_contract_notifications SET error_code='DELIVERY_IN_FLIGHT',delivery_review=delivery_review||$2::jsonb WHERE id=$1"
        :"UPDATE himoto.management_contract_notifications SET delivery_target=COALESCE(delivery_target,$3::jsonb),error_code='DELIVERY_IN_FLIGHT',delivery_review=delivery_review||$2::jsonb WHERE id=$1",
        targetSaved?[row.id,JSON.stringify([{outcome:'summary_sending',at:new Date().toISOString(),media_offset:ids.length}])]:[row.id,JSON.stringify([{outcome:'summary_sending',at:new Date().toISOString(),media_offset:ids.length}]),initialTarget]);
      targetSaved=true;
      contacted=true;
      ids.push(...await telegramCall(token,'sendMessage',{...target,text,link_preview_options:{is_disabled:true}},send));
      contacted=false;
      const metrics={outcome:'delivery_metrics',at:new Date().toISOString(),media_count:photos.length,media_requests:mediaRequests,cached_media:reusedMedia,
        queue_ms:Math.max(deliveryStarted-new Date(row.created_at).getTime(),0),delivery_ms:Date.now()-deliveryStarted,source_bytes:sourceBytes,upload_bytes:uploadedBytes};
      await database.query("WITH done_lease AS (DELETE FROM himoto.management_telegram_delivery_leases WHERE lease_id=$4) UPDATE himoto.management_contract_notifications SET status='sent',message_ids=$2,sent_at=now(),error_code=NULL,delivery_review=delivery_review||$3::jsonb WHERE id=$1",[row.id,JSON.stringify(ids),JSON.stringify([metrics]),leaseId]);
      leaseReleased=true;sent++;
    }catch(error){
      // A migration response explicitly rejects this POST. With no acknowledged
      // messages, changing the destination and replaying is safe; never move a
      // partial delivery because its message IDs belong to the old chat.
      migrated=error instanceof TelegramDeliveryError&&error.definiteFailure&&error.message==='TELEGRAM_400'
        &&Boolean(error.migrateToChatId)&&ids.length===0&&targetSaved;
      if(migrated){
        const newChatId=(error as TelegramDeliveryError).migrateToChatId!;
        contacted=false;continued=true;
        await database.query(`WITH store_route AS (
          UPDATE himoto.management_store_telegram SET chat_id=$3,updated_at=now() WHERE chat_id=$2 RETURNING store_id
        ), ownership_route AS (
          UPDATE himoto.management_ownership_telegram SET chat_id=$3,updated_at=now() WHERE chat_id=$2 RETURNING route
        ) UPDATE himoto.management_contract_notifications SET
          delivery_target=jsonb_set(delivery_target,'{chat_id}',to_jsonb($3::text)),
          status='pending',error_code='DELIVERY_CONTINUE',delivery_review=delivery_review||$4::jsonb
          WHERE id=$1 AND delivery_target->>'chat_id'=$2`,
          [row.id,row.chat_id,newChatId,JSON.stringify([{outcome:'chat_migrated',at:new Date().toISOString(),
            from_chat_id:row.chat_id,to_chat_id:newChatId}])]);
      }else{
        const known=error instanceof TelegramDeliveryError&&error.definiteFailure||error instanceof TelegramPreparationError;
        // A confirmed flood rejection sent nothing. Honour Telegram's retry_after
        // through the existing topic lease; never replay a timed-out POST.
        const rateRetries=Array.isArray(row.delivery_review)?row.delivery_review.filter((review:{outcome?:string;media_offset?:number;error_code?:string})=>review.outcome==='delivery_retry_scheduled'&&review.error_code!=='GROUP_PACING'&&review.media_offset===ids.length).length:0;
        if (error instanceof TelegramGroupWait) retrySeconds=error.seconds;
        if(error instanceof TelegramDeliveryError&&error.definiteFailure&&error.message==='TELEGRAM_429'){
          await shareTelegramCooldown(database,row.chat_id,error.retryAfterSeconds||30);
          if(rateRetries<3){retrySeconds=error.retryAfterSeconds||30;contacted=false;}
        }
        // Only a failed source read is safe to retry without a delivery
        // receipt. Never replay a Telegram POST whose outcome is uncertain.
        const sourceFailure=!contacted && error instanceof TelegramDeliveryError &&
          error.definiteFailure && error.message==='MEDIA_FETCH_FAILED';
        if(sourceFailure && rateRetries<2)retrySeconds=rateRetries===0?5:20;
        continued=error instanceof TelegramContinuation&&!contacted||retrySeconds>0;
        const code=continued?'DELIVERY_CONTINUE':error instanceof TelegramPreparationError?error.code:error instanceof TelegramDeliveryError?error.message:contacted?'SEND_UNCERTAIN':'MEDIA_FETCH_FAILED';
        const review=retrySeconds?[{outcome:'delivery_retry_scheduled',at:new Date().toISOString(),error_code:error instanceof TelegramGroupWait?'GROUP_PACING':sourceFailure?'MEDIA_FETCH_FAILED':'TELEGRAM_429',retry_after:retrySeconds,
          retry_at:new Date(Date.now()+retrySeconds*1000).toISOString(),media_offset:ids.length}]:continued?[]:[{outcome:'delivery_failed',at:new Date().toISOString(),error_code:code,
          ...(error instanceof TelegramDeliveryError?{description:error.description,method:error.method,duration_ms:error.durationMs}:error instanceof TelegramPreparationError?{description:error.message}:{}),media_offset:Math.min(ids.length,payload.photos?.length||0)}];
        await database.query(targetSaved
          ?'UPDATE himoto.management_contract_notifications SET status=$2,message_ids=$3,error_code=$4,delivery_review=delivery_review||$5::jsonb WHERE id=$1'
          :'UPDATE himoto.management_contract_notifications SET delivery_target=COALESCE(delivery_target,$6::jsonb),status=$2,message_ids=$3,error_code=$4,delivery_review=delivery_review||$5::jsonb WHERE id=$1',
          targetSaved?[row.id,continued?'pending':known?'failed':code==='SEND_UNCERTAIN'||contacted||ids.length?'unknown':'failed',JSON.stringify(ids),code,JSON.stringify(review)]:[row.id,continued?'pending':known?'failed':code==='SEND_UNCERTAIN'||contacted||ids.length?'unknown':'failed',JSON.stringify(ids),code,JSON.stringify(review),initialTarget]);
      }
    }finally{
      // A checkpoint keeps the topic reserved, but lets the next worker resume immediately.
      if(continued)await database.query("UPDATE himoto.management_telegram_delivery_leases SET expires_at=clock_timestamp()+($2::integer*interval '1 second') WHERE lease_id=$1",[leaseId,retrySeconds]);
      else if(!leaseReleased)await database.query('DELETE FROM himoto.management_telegram_delivery_leases WHERE lease_id=$1',[leaseId]);
    }
    if(continued&&!migrated)break;
  }
  return {sent,configured:true};
}
