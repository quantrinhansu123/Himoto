import { pendingDelay } from '@/lib/poll-delay';
import {useScreenActive} from '@/hooks/use-screen-active';
import {useState} from 'react';
import {Text,View} from 'react-native';
import {useQuery} from '@tanstack/react-query';
import {useSession} from '@/providers/session';
import {haptics} from '@/lib/haptics';
import {useTheme} from '@/theme';
import {Button,Card,InlineError,KeyValueRow,StatusBadge} from './ui';
import {ConfirmEdit} from './editor-sheet';
import {toast} from './toast';
const labels:Record<string,string>={pending:'Chờ gửi',sending:'Đang gửi',sent:'Đã gửi',failed:'Gửi thất bại',unknown:'Chưa rõ kết quả gửi',awaiting_config:'Chưa cấu hình nhóm / bot'};
export function ShiftTelegramStatus({id,stage='pgd'}:{id:string;stage?:'pgd'|'audit'}){
  const{api,session}=useSession(),theme=useTheme(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[confirmMode,setConfirmMode]=useState<'unknown'|'resend'|null>(null);
  const active=useScreenActive();
  const query=useQuery({queryKey:['shift-telegram',session!.user.id,id,stage],queryFn:({signal})=>api!.shiftTelegram(id,signal,stage),enabled:active,refetchIntervalInBackground:false,refetchInterval:q=>active&&q.state.data&&!q.state.data.suppressed&&['pending','sending'].includes(q.state.data.status)?pendingDelay(q.state):false});
  const canSend=stage==='audit'?session!.user.permissions.includes('shift.review'):session!.user.permissions.some(p=>p==='contracts.draft'||p==='finance.write');
  async function retry(options?:{confirmUnknown?:boolean;resend?:boolean}){if(busy||!api)return;setBusy(true);setError('');haptics.light();try{await api.retryShiftTelegram(id,stage,options);haptics.success();toast.success(options?.confirmUnknown?'Đã xác nhận và xếp gửi lại báo cáo ca lên Telegram.':options?.resend?'Đã xếp gửi lại nội dung báo cáo ca lên Telegram.':'Đã xếp gửi tiếp báo cáo ca lên Telegram.');void query.refetch();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  const st=query.data?.status||'pending';
  return <Card style={{gap:8,padding:14}}>
    <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',gap:8}}>
      <Text style={{color:theme.text,fontSize:15.5,fontWeight:'800',flex:1}}>Telegram {stage==='audit'?'KTNB':'PGD'}</Text>
      <StatusBadge status={st==='sent'?'completed':st==='failed'?'danger':st} label={query.isPending?'Đang kiểm tra':query.data?labels[st]||st:'Chưa chốt'}/>
    </View>
    {query.data&&<KeyValueRow label="Tiến độ / Mã tin" value={`Đã gửi ${query.data.media_count??0}/${query.data.attachment_count??0} ảnh/video · #${query.data.message_id??'chờ'}`}/>}
    {query.data&&!query.data.suppressed&&['pending','sending'].includes(query.data.status)&&(query.data.error_code==='DELIVERY_RATE_LIMIT'||query.data.error_code==='TELEGRAM_429')&&<Text style={{color:theme.muted,fontSize:13,lineHeight:19}}>Telegram đang giới hạn tốc độ gửi nhóm (20 ảnh/phút). Hệ thống sẽ tự động gửi tiếp phần còn lại.</Text>}
    {query.data&&!query.data.suppressed&&query.data.status==='pending'&&query.data.error_code==='DELIVERY_CONTINUE'&&<Text style={{color:theme.muted,fontSize:13,lineHeight:19}}>Đang tiếp tục gửi đợt ảnh / video kế tiếp…</Text>}
    {query.data?.status==='failed'&&query.data.error_code&&<Text style={{color:theme.muted,fontSize:13}}>Mã lỗi Telegram: {query.data.error_code}</Text>}
    {query.data?.suppressed&&<Text style={{color:theme.muted,fontSize:13}}>Đã tạm dừng gửi Telegram để xử lý thu hồi.</Text>}
    {query.data?.status==='unknown'&&<Text style={{color:theme.muted,fontSize:13,lineHeight:19}}>Kiểm tra nhóm trước khi gửi thêm. Báo cáo được giữ; hệ thống không tự gửi lại tin chưa rõ kết quả.</Text>}
    <View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
      {canSend&&query.data&&!query.data.suppressed&&['pending','failed','awaiting_config'].includes(query.data.status)&&<Button size="sm" equalWidth secondary label="Thử gửi tiếp Telegram" loading={busy} onPress={()=>{void retry();}}/>}
      {canSend&&query.data&&!query.data.suppressed&&query.data.status==='unknown'&&<Button size="sm" equalWidth secondary label="Xác nhận chưa có trên nhóm & gửi lại" loading={busy} onPress={()=>setConfirmMode('unknown')}/>}
      {canSend&&query.data&&!query.data.suppressed&&query.data.status==='sent'&&<Button size="sm" equalWidth secondary label="Gửi lại Telegram" loading={busy} onPress={()=>setConfirmMode('resend')}/>}
      <Button size="sm" equalWidth secondary label="Kiểm tra Telegram" loading={query.isFetching} onPress={()=>{void query.refetch();}}/>
    </View>
    {!!(error||query.error?.message)&&<InlineError message={error||query.error!.message}/>}
    {confirmMode==='unknown'&&<ConfirmEdit title="Xác nhận gửi lại báo cáo ca?" message="Hãy kiểm tra nhóm Telegram trước. Gửi lại có thể tạo tin hoặc ảnh trùng nếu lần trước đã đến nhóm." confirmLabel="Đã kiểm tra & gửi lại" busy={busy} onCancel={()=>setConfirmMode(null)} onConfirm={()=>{setConfirmMode(null);void retry({confirmUnknown:true});}}/>}
    {confirmMode==='resend'&&<ConfirmEdit title="Gửi lại nội dung báo cáo ca?" message="Gửi lại nội dung báo cáo vào nhóm Telegram? Các ảnh và video đã gửi sẽ được giữ nguyên." confirmLabel="Xác nhận gửi lại" busy={busy} onCancel={()=>setConfirmMode(null)} onConfirm={()=>{setConfirmMode(null);void retry({resend:true});}}/>}
  </Card>;
}
