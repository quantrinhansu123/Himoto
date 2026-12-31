import 'server-only';
import { requireTelegramTimestamp } from './telegram-time';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { hasPermission,type PermissionAccount } from '@/lib/management/permissions';
import type { VehicleTransferTelegramState } from '@/lib/management/vehicle-transfer-telegram';
import { contractNotificationText,type NotificationPayload } from './contract-notification-content';
import { OWNERSHIP_ORDER_SQL, vehicleTransferTelegramDestinations } from './contract-telegram-routing';

type Database=Pick<PoolClient,'query'>;
type User=PermissionAccount&{store_id?:number|null;scope_all?:boolean};
export class VehicleTransferTelegramError extends Error {constructor(message:string,public status=400){super(message);}}

function noticeStatus(rows:{status:string;message_ids?:unknown}[]) {
  if(!rows.length)return {status:null as string|null,message_count:0,can_requeue:true};
  const statuses=rows.map(row=>row.status);
  const message_count=rows.reduce((sum,row)=>sum+(Array.isArray(row.message_ids)?row.message_ids.length:0),0);
  if(statuses.some(status=>status==='unknown'))return {status:'unknown',message_count,can_requeue:false};
  if(statuses.some(status=>status==='sending'||status==='pending'))return {status:statuses.find(status=>status==='sending')||'pending',message_count,can_requeue:false};
  if(statuses.every(status=>status==='sent'))return {status:'sent',message_count,can_requeue:false};
  if(statuses.some(status=>status==='failed'||status==='awaiting_config'))return {status:statuses.find(status=>'failed'===status)||'awaiting_config',message_count,can_requeue:true};
  return {status:statuses[0]||null,message_count,can_requeue:false};
}

export async function readVehicleTransferTelegram(db:Database,vehicleId:number,eventId:number,user:User) {
  const e=(await db.query(`SELECT e.id,e.vehicle_id,e.event_type,e.from_store_id,e.to_store_id,e.notes,e.created_by,
    e.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh' AS at,
    COALESCE(e.audit_snapshot->>'license',v.license) AS license,COALESCE(e.audit_snapshot->>'vehicle_name',v.name) AS vehicle_name,
    COALESCE(e.audit_snapshot->>'actor_name',u.name) AS actor,
    COALESCE(e.audit_snapshot->>'from_store_name',fs.store_name) AS from_name,COALESCE(e.audit_snapshot->>'to_store_name',ts.store_name) AS to_name,
    fs.kind AS from_kind,ts.kind AS to_kind,
    (fs.kind='lease_to_own' OR ts.kind='lease_to_own' OR COALESCE(r.ownership,false)) AS ownership
    FROM himoto.vehicle_location_events e JOIN himoto.vehicles v ON v.id=e.vehicle_id
    LEFT JOIN himoto.stores fs ON fs.id=e.from_store_id LEFT JOIN himoto.stores ts ON ts.id=e.to_store_id
    LEFT JOIN himoto.users u ON u.id=e.created_by
    LEFT JOIN LATERAL (SELECT ${OWNERSHIP_ORDER_SQL} AS ownership FROM himoto.order_vehicle_details d
      JOIN himoto.orders o ON o.id=d.order_id LEFT JOIN himoto.stores s ON s.id=o.store_id
      WHERE d.vehicle_id=e.vehicle_id AND d.deleted_at IS NULL AND o.deleted_at IS NULL
        AND o.order_status NOT IN ('draft','cancelled') AND o.created_at<=(e.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')
      ORDER BY o.id DESC LIMIT 1) r ON true
    WHERE e.id=$1 AND e.vehicle_id=$2 AND e.event_type IN ('manual_transfer','manual_transfer_receive')`,[eventId,vehicleId])).rows[0];
  if(!e)throw new VehicleTransferTelegramError('Không tìm thấy lượt chuyển/nhận xe.',404);
  const all=user.scope_all===true||user.access_role==='admin';
  if(!all&&![Number(e.from_store_id),Number(e.to_store_id)].includes(Number(user.store_id))&&Number(e.created_by)!==Number(user.id))throw new VehicleTransferTelegramError('Không có quyền xem lượt chuyển xe của cơ sở khác.',403);
  const received=e.event_type==='manual_transfer_receive',storeId=Number(received?e.to_store_id:e.from_store_id);
  const allowed=hasPermission(user,received?'vehicles.receive':'vehicles.transfer')&&(all||storeId===Number(user.store_id)||Number(e.created_by)===Number(user.id));
  const photoPrefix=`${received?'receive':'transfer'}-${e.id}-`;
  const photos=(await db.query(`SELECT slot,mime_type,encode(data,'base64') AS bytes,cloudinary_public_id,cloudinary_cloud_name,cloudinary_version,
    object_bucket,object_key,object_etag
    FROM himoto.management_record_photos WHERE entity_type='vehicles' AND entity_id=$1 AND slot ~ $2 ORDER BY length(slot),slot`,[vehicleId,`^${photoPrefix}[1-9][0-9]{0,14}(-extra-([2-9]|[1-9][0-9]{1,14}))?$`])).rows;
  // actor = tài khoản đang đăng nhập (xuất tin Telegram); fallback người tạo lượt chuyển.
  const senderName=String((user as {name?:string}).name||'').trim()||e.actor||'Chưa ghi nhận';
  const payload:NotificationPayload={code:`DC-${e.id}`,customer:'',phone:'',store:e.from_name,actor:senderName,vehicles:e.license||'',vehicle_names:e.vehicle_name||'',total:'0',at:requireTelegramTimestamp(e.at),photos,transfer:{from:e.from_name||'',to:e.to_name||'',note:e.notes||'',received,ownership:e.ownership===true}};
  const destinations=vehicleTransferTelegramDestinations(e.from_kind,e.to_kind,Number(e.from_store_id),Number(e.to_store_id),String(e.from_name||''),String(e.to_name||''),storeId,e.ownership===true);
  const notices=(await db.query('SELECT status,message_ids,event_key FROM himoto.management_contract_notifications WHERE vehicle_event_id=$1 ORDER BY event_key',[eventId])).rows;
  const aggregate=noticeStatus(notices);
  const eligible=destinations.targets.length>0;
  const state:VehicleTransferTelegramState={eligible,event_id:eventId,vehicle_id:vehicleId,destination_label:destinations.labels.join(' · '),
    text:contractNotificationText(received?'vehicle_receive':'vehicle_transfer',payload),status:aggregate.status,message_count:aggregate.message_count,
    can_send:eligible&&allowed&&(aggregate.can_requeue||!notices.length)};
  return {state,payload,store_id:storeId,allowed,kind:received?'vehicle_receive':'vehicle_transfer' as const,destinations};
}
export async function saveVehicleTransferTelegram(db:Database,vehicleId:number,eventId:number,user:User,preloaded?:Awaited<ReturnType<typeof readVehicleTransferTelegram>>,options?:{confirmUnknown?:boolean}) {
  if(!preloaded)await db.query('SELECT id FROM himoto.vehicle_location_events WHERE id=$1 AND vehicle_id=$2 FOR UPDATE',[eventId,vehicleId]);
  const read=preloaded??await readVehicleTransferTelegram(db,vehicleId,eventId,user);
  if(!read.allowed)throw new VehicleTransferTelegramError('Chỉ người có quyền chuyển/nhận tại cơ sở thực hiện được gửi lượt này.',403);
  if(!read.state.eligible)throw new VehicleTransferTelegramError('Không xác định đủ cơ sở chuyển đi và cơ sở nhận của lượt này.');
  if(read.state.status==='unknown'&&options?.confirmUnknown){
    const review=JSON.stringify([{outcome:'operator_confirmed_absent',at:new Date().toISOString()}]);
    await db.query(`UPDATE himoto.management_contract_notifications SET status='pending',
      error_code=CASE WHEN COALESCE(jsonb_array_length(message_ids),0)>0 THEN 'DELIVERY_CONTINUE' ELSE NULL END,
      delivery_review=COALESCE(delivery_review,'[]'::jsonb)||$2::jsonb
      WHERE vehicle_event_id=$1 AND status='unknown'`,[eventId,review]);
    const notices=(await db.query('SELECT status,message_ids,event_key FROM himoto.management_contract_notifications WHERE vehicle_event_id=$1 ORDER BY event_key',[eventId])).rows;
    const aggregate=noticeStatus(notices);
    return {...read.state,status:aggregate.status,message_count:aggregate.message_count,can_send:read.state.eligible&&read.allowed&&(aggregate.can_requeue||!notices.length)};
  }
  if(!read.state.can_send){if(['sent','pending','sending'].includes(read.state.status||''))return read.state;throw new VehicleTransferTelegramError('Không được gửi lại lượt chưa rõ kết quả hoặc thao tác ngoài cơ sở được phân quyền.',403);}
  for(const target of read.destinations.targets) {
    const eventKey=`vehicle-event:${eventId}:${target.event_key_suffix}`;
    await db.query(`INSERT INTO himoto.management_contract_notifications(id,order_id,store_id,event_key,root_event_key,event_type,payload,delivery_mode,status,vehicle_event_id)
      VALUES ($1,NULL,$2,$3,$4,$5,$6,'manual','pending',$7)
      ON CONFLICT(event_key) DO UPDATE SET status='pending',
        error_code=CASE WHEN COALESCE(jsonb_array_length(management_contract_notifications.message_ids),0)>0 THEN 'DELIVERY_CONTINUE' ELSE NULL END,
        store_id=EXCLUDED.store_id,payload=EXCLUDED.payload
        WHERE management_contract_notifications.status IN ('failed','awaiting_config')`,
    [randomUUID(),target.store_id,eventKey,`vehicle-event:${eventId}`,read.kind,JSON.stringify(read.payload),eventId]);
  }
  const notices=(await db.query('SELECT status,message_ids,event_key FROM himoto.management_contract_notifications WHERE vehicle_event_id=$1 ORDER BY event_key',[eventId])).rows;
  const aggregate=noticeStatus(notices);
  return {...read.state,status:aggregate.status,message_count:aggregate.message_count,can_send:read.state.eligible&&read.allowed&&(aggregate.can_requeue||!notices.length)};
}
