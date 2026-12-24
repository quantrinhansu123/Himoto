import { gpsPositionAge,gpsPositionOld } from '@/lib/management/gps';
import { formatDateTime } from '@/lib/formatters';
export function GpsEvidence({syncedAt,heartbeatAt,positionAt,compact=false,now}:{syncedAt?:string|null;heartbeatAt?:string|null;positionAt?:string|null;compact?:boolean;now?:number}) {
  if(!syncedAt&&!heartbeatAt&&!positionAt)return null;
  const old=gpsPositionOld(positionAt,now);
  const age=now===undefined?'':gpsPositionAge(positionAt,now);
  const items=[syncedAt?`HIMOTO đọc: ${formatDateTime(syncedAt)}`:'Chưa có thời điểm đồng bộ',heartbeatAt?`Tín hiệu thiết bị: ${formatDateTime(heartbeatAt)}`:'Chưa có thời điểm tín hiệu',positionAt?`${old?'Vị trí GPS cũ':'Vị trí GPS'}: ${formatDateTime(positionAt)}`:'Chưa có thời điểm vị trí'];
  return <small className={`mg-gps-evidence${compact?' is-compact':''}`} title={items.join(' · ')}>
    {age&&<strong className={old?'mg-gps-old':undefined}>Vị trí · {age}</strong>}
    {compact?<><span>{items[1]}</span><span>{items[2]}</span></>:items.map(item=><span key={item}>{item}<br/></span>)}
  </small>;
}
