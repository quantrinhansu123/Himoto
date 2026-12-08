import {createHash} from 'node:crypto';
import type {MobileNotificationKind} from './mobile-notifications';
export function notificationPushPolicy(group:{kind:MobileNotificationKind;rows:{id:number}[]},previous:Record<string,string>){
  const memberKey=`${group.kind}:members`;
  const members=group.rows.map(r=>createHash('sha256').update(String(r.id)).digest('hex').slice(0,16)).sort();
  let old:string[]|null=null;try{const parsed=JSON.parse(previous[memberKey]);if(Array.isArray(parsed)&&parsed.every(v=>typeof v==='string'))old=parsed;}catch{}
  const added=old===null||members.some(m=>!old!.includes(m));
  return {members:JSON.stringify(members),memberKey,added};
}
