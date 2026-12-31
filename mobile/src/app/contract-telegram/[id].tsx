import { pendingDelay } from '@/lib/poll-delay';
import { ContractDeliveryProgress } from '@/components/contract-delivery-progress';
import {useCallback,useState} from 'react';
import {Text,View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {router,useFocusEffect,useLocalSearchParams} from 'expo-router';
import {useQuery} from '@tanstack/react-query';
import {NOTICE_STATUS_LABELS} from '../../../../shared/contract-telegram';
import {contractIssuedEditBlockReason} from '../../../../shared/access-permissions';
import type {ContractTelegramEvent,MobileTelegramCommand} from '../../../../shared/mobile-telegram';
import {contractTelegramMediaParams,contractTelegramReturnItemId,contractTelegramSwapId} from '@/lib/contract-telegram-actions';
import {useSession} from '@/providers/session';
import {useTelegramWrite} from '@/hooks/use-telegram-write';
import {dateTime,useTheme} from '@/theme';
import {haptics} from '@/lib/haptics';
import {toast} from '@/components/toast';
import {Button,Card,InlineError,KeyValueRow,StateView,StatusBadge} from '@/components/ui';
import {ChoiceField,FormField} from '@/components/form-fields';
import {ConfirmEdit} from '@/components/editor-sheet';
import {KeyboardFormScrollView} from '@/components/keyboard-form-scroll-view';
import {TelegramAttachments} from '@/components/telegram-attachments';
function Telegram({id,initialEvent,preferredKind,returnItemId,onlyEvent}:{id:string;initialEvent:string;preferredKind?:string;returnItemId?:string;onlyEvent:boolean}){
  const {api,session}=useSession(),theme=useTheme(),write=useTelegramWrite(`telegram.contract:${id}`),[selected,setSelected]=useState(initialEvent),[focused,setFocused]=useState(false),[confirm,setConfirm]=useState<{command:MobileTelegramCommand;message:string}|null>(null),[resolving,setResolving]=useState(false);
  useFocusEffect(useCallback(()=>{setFocused(true);return()=>setFocused(false);},[]));
  const query=useQuery({queryKey:['telegram','contract',api!.origin,session!.user.id,session!.user.storeId,session!.user.allStores,id],queryFn:({signal,client,queryKey})=>api!.contractTelegram(id,signal,client.getQueryData(queryKey)),enabled:write.checked&&!write.key&&focused,retry:false,refetchInterval:q=>focused&&!write.busy&&q.state.data?.events.some(e=>['pending','sending','retracting'].includes(e.status||'')||e.deliveries?.some(d=>['pending','retracting','processing'].includes(d.retraction_state||'')))?pendingDelay(q.state):false,refetchIntervalInBackground:false});
  const available=query.data?.events||[];
  const events=onlyEvent?available.filter(e=>e.key===initialEvent)
    :returnItemId?available.filter(e=>e.kind==='return'&&e.phases.includes(`return-${returnItemId}`)):available;
  const event=events.find(e=>e.key===selected)||(preferredKind?events.find(e=>e.kind===preferredKind):undefined)||events[0],locked=write.busy||!!write.key||!write.checked,muted={color:theme.muted,fontSize:14,lineHeight:21};
  function submitCommand(command:MobileTelegramCommand){
    haptics.light();
    void write.submit(key=>api!.saveContractTelegram(id,command,key),()=>{
      haptics.success();
      toast.success(command.action==='retract'?'Đã gửi yêu cầu thu hồi Telegram.':'Đã xếp gửi Telegram.');
    });
  }
  return <SafeAreaView edges={['left','right','bottom']} style={{flex:1,backgroundColor:theme.background}}><KeyboardFormScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{padding:16,paddingBottom:40,gap:14,maxWidth:760,width:'100%',alignSelf:'center'}}>
    <Text style={muted}>Kiểm tra giao dịch, nội dung, nhóm nhận và toàn bộ ảnh/video đã lưu trước khi gửi.</Text>
    {!!write.error&&<InlineError message={write.error}/>}
    {!!write.notice&&<Text style={muted}>{write.notice}</Text>}
    {write.key?<Card style={{gap:14}}><Text style={{color:theme.text,fontSize:18,fontWeight:'700'}}>Thao tác Telegram cần đối chiếu</Text><Text style={muted}>Giữ mã gốc để biết máy chủ đã nhận yêu cầu hay chưa. Chưa gửi lại trong lúc chưa rõ kết quả.</Text><Button label="Đối chiếu thao tác Telegram" loading={write.busy} onPress={()=>setResolving(true)}/><Button secondary label="Mở xác nhận Telegram" disabled={write.busy} onPress={write.openResult}/></Card>:<>
      {query.isPending?<StateView title="Đang đọc nội dung Telegram" loading/>:query.isError&&!query.data?<StateView title="Chưa đọc được nội dung Telegram" message={query.error.message} retry={()=>void query.refetch()}/>:<>
        {!!events.length&&<ChoiceField label="Giao dịch cần gửi Telegram" value={event?.key||''} choices={events.map(e=>({value:e.key,label:`${e.label} · ${e.photo_count} ảnh · ${e.video_count||0} video · ${e.can_resume?'Gửi chưa hoàn tất':e.status?NOTICE_STATUS_LABELS[e.status]||e.status:'Chưa gửi'}`}))} searchable disabled={locked} onChange={setSelected}/>}
        {event?<Event key={`${event.key}:${event.notice_id||''}`} id={id} event={event} locked={locked||query.isFetching||query.isError} onDirect={submitCommand} onReview={(command,message)=>setConfirm({command,message})} onRefresh={()=>void query.refetch()}/>:<Text style={muted}>{returnItemId
          ? 'Chưa có nội dung Telegram cho lượt trả xe này. Kiểm tra lượt trả và minh chứng đã lưu.'
          : 'Chưa có giao dịch hoàn tất để gửi. Hoàn tất giao dịch và lưu minh chứng trong hồ sơ trước.'}</Text>}
      </>}
      {query.isError && !!query.data && <Text style={muted}>Chưa đọc được tiến độ mới. Đang giữ kết quả gần nhất, không cần gửi lại.</Text>}
      <Button secondary label="Làm mới nội dung và ảnh Telegram" loading={query.isPending} disabled={locked || query.isFetching} onPress={()=>void query.refetch()}/>
      {!write.checked&&<Button secondary label="Đọc lại mã Telegram" loading={write.busy} onPress={()=>void write.check()}/>}
    </>}
    {confirm&&<ConfirmEdit title={confirm.command.action==='retract'?'Thu hồi lần gửi Telegram?':'Xác nhận thao tác Telegram?'} message={confirm.message} confirmLabel={confirm.command.action==='retract'?'Xác nhận thu hồi Telegram':'Xác nhận xếp gửi Telegram'} onCancel={()=>setConfirm(null)} onConfirm={()=>{const command=confirm.command;setConfirm(null);submitCommand(command);}}/>}
    {resolving&&<ConfirmEdit title="Đối chiếu yêu cầu Telegram?" message="Nếu đã ghi, mở xác nhận gốc. Nếu chưa ghi, khóa mã cũ trước khi rà soát lại. Xác nhận đã xếp hàng chưa có nghĩa Telegram đã nhận tin." confirmLabel="Đối chiếu với máy chủ" onCancel={()=>setResolving(false)} onConfirm={()=>{setResolving(false);void write.resolve().then(cancelled=>{if(cancelled)void query.refetch();});}}/>}
    {write.exit&&<ConfirmEdit title="Rời Telegram hợp đồng?" busy={write.busy} message="Mã đã gửi vẫn được giữ trong Tài khoản để đối chiếu. Việc rời màn hình không hủy yêu cầu đã xếp hàng." confirmLabel="Rời Telegram hợp đồng" onCancel={write.dismissExit} onConfirm={write.leave}/>}
  </KeyboardFormScrollView></SafeAreaView>;
}
function Event({id,event:e,locked,onDirect,onReview,onRefresh}:{id:string;event:ContractTelegramEvent;locked:boolean;onDirect:(command:MobileTelegramCommand)=>void;onReview:(command:MobileTelegramCommand,message:string)=>void;onRefresh:()=>void}){
  const theme=useTheme(),{session}=useSession(),[gallery,setGallery]=useState(true),[history,setHistory]=useState(false),[absent,setAbsent]=useState(false),[resumeChecked,setResumeChecked]=useState(false),[reason,setReason]=useState('');
  const text={color:theme.text,fontSize:15,lineHeight:23},muted={color:theme.muted,fontSize:14,lineHeight:21},stored=e.deliveries?.find(d=>d.id===e.notice_id);
  const uncertainResume=['TELEGRAM_TIMEOUT','TELEGRAM_NETWORK','TELEGRAM_INVALID_RESPONSE','SEND_UNCERTAIN'].includes(e.delivery_error||'');
  function command(action:'send'|'resume'|'retry_confirmed_absent'){
    const input:MobileTelegramCommand={action,event_key:e.key,hash:e.hash,...(action==='send'?{}:{notice_id:e.notice_id}),...(action==='retry_confirmed_absent'?{confirmed_absent:true as const}:{})};
    onDirect(input);
  }
  return <View style={{gap:14}}>
    <Card style={{gap:10}}>
      <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',gap:8}}>
        <Text accessibilityRole="header" style={{...text,fontSize:18,fontWeight:'800',flex:1}}>{e.label}</Text>
        <StatusBadge status={e.status==='sent'?'completed':e.status==='failed'?'danger':e.status||'pending'} label={e.status?NOTICE_STATUS_LABELS[e.status]||e.status:'Chưa gửi'}/>
      </View>
      <KeyValueRow label="Nơi nhận" value={e.destination_label||'Theo cấu hình giao dịch'}/>
      <KeyValueRow label="Tệp đính kèm" value={`${e.photo_count} ảnh · ${e.video_count||0} video`}/>
      <ContractDeliveryProgress event={e}/>
      {!!e.sent_at&&<KeyValueRow label="Thời điểm gửi" value={dateTime(e.sent_at)}/>}
      {!!e.preparation_error&&<InlineError message={e.preparation_error}/>}
      {!!e.permission_error&&<InlineError message={e.permission_error}/>}
      {e.renewal_receipts_cancelled&&<InlineError message="Phiếu thu kỳ này đã hủy. Chọn kỳ có phiếu thu đang có hiệu lực."/>}
      {e.archived_renewal&&<Text style={muted}>Kỳ này đã được đưa vào lịch sử. Phiếu thu và tin Telegram trước đó được giữ để đối soát.</Text>}
      {!!e.delivery_contract_code&&<Text style={muted}>Mã hợp đồng ở lần gửi trước: {e.delivery_contract_code}</Text>}
      {!e.preparation_error && <Text selectable style={text}>{e.text}</Text>}
    </Card>
    {e.kind==='renewal'&&!e.archived_renewal&&session!.user.permissions.some(p=>p==='finance.write'||p==='contracts.renew')&&<Button secondary label="Sửa thời gian, phí / thanh toán gia hạn" disabled={locked} onPress={()=>router.push({pathname:'/contract-correction/[kind]/[id]',params:{kind:'renewal',id,eventKey:e.key,...(e.renewal_receipt_ids?.length?{receiptIds:e.renewal_receipt_ids.join(',')}:{}),returnTo:'telegram'}})}/>}
    {e.kind==='return'&&session!.user.permissions.includes('contracts.return')&&(()=>{const returnItemId=contractTelegramReturnItemId(e);return <Button secondary label="Sửa hồ sơ trả xe" disabled={locked} onPress={()=>router.push({pathname:'/return-correction/[id]',params:{id,...(returnItemId?{itemId:returnItemId}:{}),returnTo:'telegram',eventKey:e.key}})}/>;})()}
    {e.kind==='vehicle_swap'&&session!.user.permissions.includes('contracts.return')&&(()=>{const swapId=contractTelegramSwapId(e);return swapId&&<Button secondary label="Thu phí thêm cho lượt đổi xe" disabled={locked} onPress={()=>router.push({pathname:'/payment/[id]',params:{id,fromSwap:'1',purpose:'extra',swap:swapId}})}/>;})()}
    {contractIssuedEditBlockReason(session!.user)===null&&<Button secondary label="Sửa hợp đồng" disabled={locked} onPress={()=>router.push({pathname:'/contract-edit/[id]',params:{id}})}/>}
    {e.can_resume?<Card style={{gap:12}}><Text style={{...text,fontWeight:'700'}}>Gửi chưa hoàn tất</Text><Text style={muted}>Telegram đã nhận {e.delivery_message_count||0}/{e.delivery_attachment_count||0} tệp. Gửi tiếp dùng nội dung, tệp và nhóm đã lưu; không dựng lại từ hồ sơ hiện tại.</Text>{uncertainResume&&<><InlineError message="Kiểm tra nhóm trước: phần album vừa mất phản hồi có thể đã tới nhóm và bị trùng một phần khi gửi tiếp."/><ChoiceField label="Xác nhận kiểm tra nhóm trước khi gửi tiếp" value={resumeChecked?'yes':'no'} disabled={locked} choices={[{value:'no',label:'Chưa kiểm tra nhóm'},{value:'yes',label:'Đã kiểm tra nhóm, đồng ý gửi tiếp phần còn thiếu'}]} onChange={v=>setResumeChecked(v==='yes')}/></>}{stored&&<Text selectable style={text}>{stored.text}</Text>}<Button label={(e.delivery_attachment_count||0)===(e.delivery_message_count||0)?'Gửi tiếp nội dung Telegram':'Gửi tiếp phần Telegram còn thiếu'} disabled={locked||(uncertainResume&&!resumeChecked)} onPress={()=>command('resume')}/></Card>:e.status==='unknown'?<Card style={{gap:12}}><InlineError message="Chưa xác định Telegram đã nhận hay chưa. Kiểm tra nhóm bằng mã hợp đồng trước khi xử lý."/>{e.can_retry_confirmed_absent?<><ChoiceField label="Đối chiếu tin trong nhóm Telegram" value={absent?'yes':'no'} disabled={locked} choices={[{value:'no',label:'Chưa đối chiếu'},{value:'yes',label:'Đã kiểm tra nhóm: chưa có tin này'}]} onChange={v=>setAbsent(v==='yes')}/><Button label="Gửi lại Telegram sau đối chiếu" disabled={locked||!absent} onPress={()=>command('retry_confirmed_absent')}/></>:<Text style={muted}>Chưa đủ điều kiện gửi lại. Kiểm tra lịch sử lần gửi và tải lại trạng thái.</Text>}</Card>:null}
    {!!e.delivery_error&&!e.delivery_error.startsWith('DELIVERY_')&&<Text style={{...muted,color:theme.danger}}>Lỗi lần trước: {e.delivery_error}{e.delivery_error_description?` · ${e.delivery_error_description}`:''}</Text>}
    {e.unchanged&&['sent','pending','sending'].includes(e.status||'')&&<Text style={muted}>{e.status==='sent'?'Telegram đã nhận nội dung và tệp này. Nút gửi được khóa để tránh gửi trùng.':'Nội dung và tệp đã vào hàng đợi. Chờ Telegram trả kết quả.'}</Text>}
    <Button secondary label={gallery?'Ẩn ảnh và video sẽ gửi':'Xem toàn bộ ảnh và video sẽ gửi'} disabled={locked} onPress={()=>setGallery(!gallery)}/>
    {!e.archived_renewal && <Button secondary label={e.kind==='renewal'?'Bổ sung ảnh gia hạn':'Bổ sung ảnh / video'} disabled={locked}
      onPress={() => router.push({ pathname: '/record-media/[entity]/[id]', params: contractTelegramMediaParams(id, e) })} />}
    {gallery&&<TelegramAttachments key={`${e.key}:${e.hash}`} id={Number(id)} attachments={e.attachments||[]} version={e.hash} disabled={locked} onDeleted={onRefresh}/>}
    {e.can_update_summary&&<Button label="Cập nhật nội dung tin đã gửi" disabled={locked} onPress={()=>onDirect({action:'update_summary',event_key:e.key,hash:e.hash,notice_id:e.notice_id})}/>}
    {!e.preparation_error&&!e.archived_renewal&&!e.can_update_summary&&!e.can_resume&&e.status!=='unknown'&&<Button label={e.unchanged&&e.status==='sent'?'Đã gửi Telegram':e.status==='pending'||e.status==='sending'?'Đang gửi Telegram':`Gửi toàn bộ Telegram · ${e.photo_count} ảnh · ${e.video_count||0} video`} disabled={locked||!e.can_send} onPress={()=>command('send')}/>}
    {!!e.deliveries?.length&&<><Button secondary label={history?'Ẩn lịch sử gửi và thu hồi':'Lịch sử gửi và thu hồi Telegram'} disabled={locked} onPress={()=>setHistory(!history)}/>{history&&<View style={{gap:14}}><FormField label="Lý do thu hồi Telegram" value={reason} maxLength={500} multiline editable={!locked} onChangeText={setReason}/>{e.deliveries.map(delivery=><Card key={delivery.id} style={{gap:12}}><Text style={{...text,fontWeight:'700'}}>{delivery.sent_at?dateTime(delivery.sent_at):'Lần gửi đã lưu'} · {delivery.message_count} tin/tệp</Text><Text selectable style={text}>{delivery.text}</Text>{!!delivery.expires_at&&<Text style={muted}>Hạn thu hồi: {dateTime(delivery.expires_at)}</Text>}<Text style={muted}>{delivery.retraction_state==='done'?'Đã thu hồi lần gửi này.':delivery.blocked_reason}</Text><Button secondary danger label={`Thu hồi lần gửi ${delivery.id.slice(0,8)}`} disabled={locked||!delivery.can_retract} onPress={()=>onReview({action:'retract',event_key:e.key,notice_id:delivery.id,confirmed:true,reason},`${e.label}\nLần gửi: ${delivery.sent_at?dateTime(delivery.sent_at):delivery.id}\n${delivery.message_count} tin/tệp\nLý do: ${reason.trim()||'Không ghi lý do'}\nThu hồi đúng lần gửi đã chọn. Hồ sơ hợp đồng vẫn được giữ.`)}/></Card>)}</View>}</>}
  </View>;
}
export default function Screen(){
  const{id,event,eventKind,returnItemId,onlyEvent}=useLocalSearchParams<{id:string;event?:string;eventKind?:string;returnItemId?:string;onlyEvent?:string}>(),{api,session}=useSession();
  const identifier=/^[1-9]\d{0,14}$/;
  if(!api||!session||typeof id!=='string'||!identifier.test(id)||returnItemId!==undefined&&(typeof returnItemId!=='string'||!identifier.test(returnItemId))||!session.user.permissions.includes('contracts.read'))return <StateView title="Không mở được Telegram hợp đồng"/>;
  return <Telegram key={[api.origin,session.token,session.user.storeId,session.user.allStores,session.user.permissions.join(','),id,event??'',eventKind??'',returnItemId??'',onlyEvent??''].join('|')}
    id={id} initialEvent={typeof event==='string'?event:''} preferredKind={typeof eventKind==='string'?eventKind:undefined} returnItemId={returnItemId} onlyEvent={onlyEvent==='1'}/>;
}
