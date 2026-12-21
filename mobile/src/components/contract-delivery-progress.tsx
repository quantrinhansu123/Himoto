import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import type { ContractTelegramEvent } from '../../../shared/mobile-telegram';
import { dateTime, useTheme } from '@/theme';

export function ContractDeliveryProgress({event}:{event:ContractTelegramEvent}) {
  const theme=useTheme();
  const [now,setNow]=useState(Date.now);
  const active=event.status==='pending'||event.status==='sending';
  useEffect(()=>{
    if(!active)return;
    const timer=setInterval(()=>setNow(Date.now()),10000);
    return ()=>clearInterval(timer);
  },[active]);
  if(!['pending','sending','sent'].includes(event.status||''))return null;
  const total=event.delivery_attachment_count??0;
  // The final text also has a message ID. It must not inflate the media count.
  const done=Math.min(total,event.delivery_message_count??0);
  const last=Date.parse(event.delivery_updated_at||event.delivery_started_at||'');
  const retry=event.delivery_retry_at && Date.parse(event.delivery_retry_at)>now?event.delivery_retry_at:null;
  const slow=!retry && event.status!=='sent' && now-last>=120000;
  const label=event.status==='sent'?'Đã gửi nội dung':
    retry?`Tự thử lại lúc ${dateTime(retry)}`:
    slow?'Đã chờ hơn 2 phút. Kiểm tra nhóm trước khi thử lại.':
    event.status==='pending'?'Đang chờ gửi':done===total?'Đang gửi nội dung':'Đang gửi tệp';
  return <Text accessibilityLiveRegion="polite" style={{color:slow?theme.warning:theme.muted,fontSize:13.5,lineHeight:20}}>
    {total?`Telegram đã nhận ${done}/${total} tệp · ${label}`:label}
  </Text>;
}
