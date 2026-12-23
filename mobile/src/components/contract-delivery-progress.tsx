import { useEffect, useState } from 'react';
import { View, Text } from 'react-native';
import { deliveryAlbumLabel } from '../../../shared/contract-telegram';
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
  if(!['pending','sending','sent','unknown','failed'].includes(event.status||''))return null;
  const total=event.delivery_attachment_count??(event.photo_count+(event.video_count||0));
  // The final text also has a message ID. It must not inflate the media count.
  const sent=event.status==='sent';
  const done=sent?total:Math.min(total,event.delivery_message_count??0);
  const percent=Math.floor((sent?total+1:done)*100/(total+1));
  const last=Date.parse(event.delivery_updated_at||event.delivery_started_at||'');
  const retry=event.delivery_retry_at && Date.parse(event.delivery_retry_at)>now?event.delivery_retry_at:null;
  const slow=!retry && event.status!=='sent' && now-last>=120000;
  const label=sent?'Đã gửi đủ tệp và nội dung':
    event.status==='unknown'?'Chưa nhận xác nhận. Kiểm tra nhóm trước khi gửi tiếp.':
    event.status==='failed'?'Đã dừng gửi. Kiểm tra thông báo bên dưới.':
    retry?`Tự thử lại lúc ${dateTime(retry)}`:
    slow?'Đã chờ hơn 2 phút. Kiểm tra nhóm trước khi thử lại.':
    event.status==='pending'?'Đang chờ gửi':done===total?'Đang gửi nội dung':event.delivery_batch_count?`Đang chờ xác nhận ${event.delivery_batch_count} tệp tiếp theo`:'Đang chuẩn bị tệp';
  return <View style={{gap:6,paddingVertical:5}}>
    <View accessibilityRole="progressbar" accessibilityLabel="Tệp và nội dung Telegram" accessibilityValue={{min:0,max:100,now:percent}}
      style={{height:7,borderRadius:4,overflow:'hidden',backgroundColor:theme.border}}>
      <View style={{height:7,width:`${percent}%`,backgroundColor:sent?theme.success:active?theme.primary:theme.warning}} />
    </View>
    <Text accessibilityLiveRegion="polite" style={{color:slow?theme.warning:theme.muted,fontSize:13.5,lineHeight:20}}>
    {total?`Telegram đã nhận ${done}/${total} tệp · ${label}`:label}
  </Text>
    {!retry&&!!deliveryAlbumLabel(event)&&<Text style={{color:theme.text,fontSize:14,fontWeight:'600'}}>{deliveryAlbumLabel(event)}</Text>}
    {active&&<Text style={{color:theme.muted,fontSize:13}}>Máy chủ tiếp tục gửi khi bạn đóng màn hình. Không cần bấm làm mới.</Text>}
  </View>;
}
