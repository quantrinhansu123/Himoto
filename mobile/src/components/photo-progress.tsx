import { useEffect, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { useTheme } from '@/theme';
import { transferLabel, type TransferSample } from '../../../shared/photo-transfer';

type ProgressProps = {
  done:number;total:number;label:string;transfer?:TransferSample|null;
  phase?:'local'|'check'|'library'|'prepare';
};
export function PhotoProgress(props:ProgressProps){
  return <ProgressContent key={[props.phase,props.done,props.total,!!props.transfer?.waiting].join('-')} {...props}/>;
}
function ProgressContent({done,total,label,transfer,phase}:ProgressProps){
  const theme=useTheme();
  const [delayed,setDelayed]=useState(false);
  useEffect(()=>{
    if(!phase && !transfer?.waiting)return;
    const timer=setTimeout(()=>setDelayed(true),8000);
    return ()=>clearTimeout(timer);
  },[phase,done,total,transfer?.waiting]);
  const percent=total ? Math.min(100,Math.floor(100*done/total)) : 0;
  const warning=transfer?.slow?'Kết nối chậm. Giữ màn hình mở hoặc đổi mạng nếu tiến độ không tăng.':
    !delayed?'':phase==='library' ? (Platform.OS==='ios'
      ? 'Đang chờ thư viện iPhone. Ảnh trên iCloud có thể cần mạng. Bạn có thể chọn ảnh có sẵn trên máy hoặc chụp mới.'
      : 'Thư viện chưa trả ảnh. Thử ảnh có sẵn trên máy hoặc chụp mới.'):
    phase==='check'?'Phản hồi chậm. Kiểm tra mạng trước khi thử lại.':
    phase?'Máy đang xử lý ảnh. Nếu chờ lâu, thử chọn ít ảnh hơn.':'Máy chủ chưa xác nhận. Không cần tải lại lúc này.';
  return <View style={{gap:5,flexShrink:1}}>
    <Text accessibilityLiveRegion="polite" style={{color:theme.text,fontSize:14,lineHeight:20,fontWeight:'600'}}>{label}</Text>
    {total>0&&<View accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{min:0,max:total,now:Math.min(done,total)}}
      style={{height:7,borderRadius:4,backgroundColor:theme.border,overflow:'hidden'}}>
      <View style={{height:7,width:`${percent}%`,backgroundColor:theme.primary}}/>
    </View>}
    {transfer&&<>
      <Text style={{color:theme.muted,fontSize:13}}>{transferLabel(transfer)}</Text>
      {!transfer.waiting&&<View style={{height:4,borderRadius:2,backgroundColor:theme.border}}>
        <View style={{height:4,width:`${Math.floor(100*transfer.loaded/transfer.total)}%`,backgroundColor:theme.info}}/>
      </View>}
    </>}
    {!!warning&&<Text accessibilityLiveRegion="polite" style={{color:theme.warning,fontSize:13,lineHeight:19}}>{warning}</Text>}
  </View>;
}
