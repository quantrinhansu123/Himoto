export type GpsProvider='protrack'|'iopgps';
export type GpsState='online'|'stopped'|'offline'|'warning';
/** Foreground reads and the shared server account claim use the same minute cadence. */
export const GPS_POLL_INTERVAL_MS=60_000;
export const GPS_LONG_STOP_MS=3*24*60*60_000;
export const GPS_SYNC_STALE_MS=10*60_000;
export const GPS_STATE_LABELS:Record<GpsState|string,string>={online:'ON · Đang di chuyển',stopped:'ON · Đang dừng',long_stopped:'Xe dừng trên 3 ngày',offline:'OFF · Mất kết nối',warning:'Cần kiểm tra',stale:'Chưa cập nhật',none:'Chưa gắn GPS',unavailable:'Không còn trong tài khoản GPS'};
export interface GpsObservation {
  external_id:string;provider_device_id?:string;name:string;license:string;state:GpsState;provider_status:string;
  latitude:number|null;longitude:number|null;speed:number|null;ignition:boolean|null;
  recorded_at:string|null;heartbeat_at:string|null;reported_at?:string|null;
  provider_stopped_since?:string|null;
}
export interface GpsVehicle {
  id:number;vehicle_id:number|null;provider:GpsProvider|null;external_device_id:string;provider_device_name:string;
  license:string|null;store_id:number|null;store_name:string|null;management_status:GpsState|'unavailable'|'none'|null;
  sync_received_at:string|null;heartbeat_at:string|null;last_latitude:number|null;last_longitude:number|null;last_speed:number|null;
  mapping_status:string;
  vehicle_status?:string|null;
  position_recorded_at?:string|null;provider_reported_at?:string|null;last_ignition?:boolean|null;
  stopped_since?:string|null;
  provider_stopped_since?:string|null;
}
export const normalizeGpsPlate=(value:string)=>value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[^A-Z0-9]/g,'');
// Keep the search key identical to the SQL expression in mobile-gps-page.
// Store names and IMEIs still use a literal substring match.
const compactPlate=(value:string)=>value.replace(/[^a-z0-9]/gi,'').toUpperCase();
export function gpsPlateSearchKey(value:string) {
  return /\d/.test(value)?compactPlate(value):'';
}
export function matchesGpsSearch(row:Pick<GpsVehicle,'license'|'provider_device_name'|'external_device_id'|'store_name'>,search:string) {
  const literal=search.toLowerCase();
  if([row.license,row.provider_device_name,row.external_device_id,row.store_name].some(v=>(v||'').toLowerCase().includes(literal)))return true;
  const key=gpsPlateSearchKey(search);
  return !!key && [row.license,row.provider_device_name].some(v=>compactPlate(v||'').includes(key));
}
export function gpsMappingWarning(row:Pick<GpsVehicle,'license'|'provider_device_name'|'mapping_status'|'management_status'>) {
  if(row.management_status==='unavailable'||row.management_status==='none')return '';
  if(!row.license)return row.mapping_status==='ambiguous'?'Có nhiều hồ sơ trùng biển số. Cần đối chiếu IMEI trước khi ghép.':'';
  const license=normalizeGpsPlate(row.license);
  const plates=row.provider_device_name?.toUpperCase().match(/\b\d{2}[A-Z]{1,2}\d?[- .]?\d{3}[. ,-]?\d{2}\b/g);
  return plates?.length && !plates.some(p=>normalizeGpsPlate(p)===license)
    ? 'Biển số trên thiết bị khác hồ sơ xe. Cần đối chiếu IMEI trước khi dùng vị trí.' : '';
}
export function gpsPositionOld(at:string|null|undefined,now=Date.now()){
  return !!at && Number.isFinite(Date.parse(at)) && now-Date.parse(at)>GPS_SYNC_STALE_MS;
}
export function gpsPositionAge(at:string|null|undefined,now=Date.now()){
  const elapsed=now-Date.parse(at||'');
  if(!Number.isFinite(elapsed)||elapsed < -60_000)return '';
  const minutes=Math.floor(elapsed/60_000);
  if(minutes<1)return 'Vừa cập nhật';
  if(minutes<60)return `${minutes} phút trước`;
  const hours=Math.floor(minutes/60);
  if(hours>=24)return `${Math.floor(hours/24)} ngày trước`;
  return `${hours} giờ${minutes%60?` ${minutes%60} phút`:''} trước`;
}
// Unassigned devices are independent, even when their provider labels match.
export function gpsGroupId(row:Pick<GpsVehicle,'vehicle_id'|'id'>){
  return row.vehicle_id??-row.id;
}
export function groupGpsDevices<T extends GpsVehicle>(rows:T[],now:number) {
  const groups=new Map<number,T[]>();
  for(const row of [...rows].sort((a,b)=>compareGpsDevices(a,b,now))){
    const key=gpsGroupId(row),group=groups.get(key);
    if(group)group.push(row);
    else groups.set(key,[row]);
  }
  return [...groups.values()];
}
// Sort before pagination. A disconnected tracker must not hide a connected
// tracker just because its account completed a later poll.
export function compareGpsDevices(a:GpsVehicle,b:GpsVehicle,now:number) {
  const rank=(r:GpsVehicle)=>{
    const state=displayedGpsState(r.management_status,r.sync_received_at,now);
    return state==='online'||state==='stopped'?0:state==='unavailable'?2:state==='none'?3:1;
  };
  const time=(at:string|null)=>Date.parse(at||'')||0;
  return rank(a)-rank(b)||time(b.sync_received_at)-time(a.sync_received_at)||time(b.heartbeat_at)-time(a.heartbeat_at)||b.id-a.id;
}
export function matchingGpsVehicles(name:string,license:string,vehicles:{id:number;license:string}[]) {
  const keys=new Set([normalizeGpsPlate(name),normalizeGpsPlate(license),...(name.toUpperCase().match(/\b\d{2}[A-Z]{1,2}\d?[- .]?\d{3}[. -]?\d{2}\b/g)||[]).map(normalizeGpsPlate)]);
  return vehicles.filter(vehicle=>vehicle.license&&keys.has(normalizeGpsPlate(vehicle.license)));
}
export function displayedGpsState(state:string|null,syncedAt:string|null,now=Date.now()) {
  if(state==='unavailable')return 'unavailable';
  if(state==='none')return 'none';
  if(!syncedAt||!Number.isFinite(Date.parse(syncedAt))||now-Date.parse(syncedAt)>GPS_SYNC_STALE_MS)return 'stale';
  return state||'warning';
}
export function gpsStopEvidence(row:GpsVehicle,now=Date.now()):{since:string;source:'protrack'|'observed'}|null {
  if(displayedGpsState(row.management_status,row.sync_received_at,now)!=='stopped')return null;
  const synced=Date.parse(row.sync_received_at||'');
  const valid=(value:string|null|undefined)=>Boolean(value&&Number.isFinite(Date.parse(value))&&Date.parse(value)>=Date.UTC(2000,0,1)&&Date.parse(value)<=now&&Date.parse(value)<=synced);
  if(row.provider==='protrack'&&valid(row.provider_stopped_since))return {since:row.provider_stopped_since!,source:'protrack'};
  return valid(row.stopped_since)?{since:row.stopped_since!,source:'observed'}:null;
}
export function gpsStoppedDurationMs(row:GpsVehicle,now=Date.now()):number|null {
  const evidence=gpsStopEvidence(row,now);
  return evidence?now-Date.parse(evidence.since):null;
}
/** One vehicle is flagged only when all of its currently available devices agree. */
export function longStoppedVehicleIds(rows:GpsVehicle[],now=Date.now()):Set<number> {
  const groups=new Map<number,GpsVehicle[]>();
  for(const row of rows)if(row.vehicle_id!==null&&row.management_status!=='unavailable'&&row.management_status!=='none'){
    const devices=groups.get(row.vehicle_id)||[];devices.push(row);groups.set(row.vehicle_id,devices);
  }
  return new Set([...groups].filter(([,devices])=>devices.every(row=>(gpsStoppedDurationMs(row,now)??0)>GPS_LONG_STOP_MS)).map(([id])=>id));
}
export function gpsMapLink(latitude:number|null,longitude:number|null) {
  if(latitude===null||longitude===null||!Number.isFinite(latitude)||!Number.isFinite(longitude)||Math.abs(latitude)>90||Math.abs(longitude)>180)return null;
  return `https://www.google.com/maps?q=${latitude},${longitude}`;
}
