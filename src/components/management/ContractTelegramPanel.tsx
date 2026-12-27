'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { LoaderCircle, Pencil, Send } from 'lucide-react';
import { contractTelegramRequest, NOTICE_STATUS_LABELS, type ContractTelegramState } from '@/lib/management/contract-telegram';
import { ContractTelegramRetraction } from './ContractTelegramRetraction';
import { ContractPhotoCard } from './ContractPhotoCard';
import { RenewalPaymentEditor } from './RenewalPaymentEditor';
import { ContractTelegramProgress } from './ContractTelegramProgress';
import { ContractPaymentDialog } from './ContractPaymentDialog';
import { useManagement } from './ManagementProvider';
import { ContractTransactionPhotos } from './ContractTransactionPhotos';

export function ContractTelegramPanel({id,eventKind,eventKey,returnItemIds,onlyEventKey=false,onEdit}:{id:number;eventKind?:string;eventKey?:string;returnItemIds?:number[];onlyEventKey?:boolean;onEdit?:()=>void}) {
  const {can}=useManagement();
  const [feeSwapId,setFeeSwapId]=useState<number|null>(null);
  const [data,setData]=useState<ContractTelegramState|null>(null),[selected,setSelected]=useState(''),[loading,setLoading]=useState(false),[actionBusy,setBusy]=useState(false),[photoBusy,setPhotoBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [paymentBusy,setPaymentBusy]=useState(false);
  const busy=actionBusy||photoBusy||paymentBusy;
  const returnItems=returnItemIds?.join(',')||'';
  const [confirmedAbsent,setConfirmedAbsent]=useState(false);
  const latest=useRef<ContractTelegramState|null>(null);
  const refresh=useCallback(async(signal?:AbortSignal,background=false)=>{
    if(!background)setLoading(true);
    try {
      const state=await contractTelegramRequest(id,undefined,signal,background?latest.current:null);
      if(returnItems)state.events=state.events.filter(e=>e.kind==='return'&&e.phases.some(phase=>returnItems.split(',').some(item=>phase===`return-${item}`)));
      if(!signal?.aborted){
        setError('');
        setData(state);
        setSelected(old=>state.events.some(e=>e.key===old)?old:
          (eventKey?state.events.find(e=>e.key===eventKey):eventKind?state.events.find(e=>e.kind===eventKind):state.events[0])?.key||'');
      }
    }
    catch(cause){if(!signal?.aborted)setError(cause instanceof Error?cause.message:'Không tải được thông báo.');}
    finally{if(!background&&!signal?.aborted)setLoading(false);}
  },[id,eventKind,eventKey,returnItems]);
  useEffect(()=>{const controller=new AbortController();void refresh(controller.signal);return()=>controller.abort();},[refresh]);
  useEffect(()=>{latest.current=data;},[data]);
  const events=data?.events.filter(e=>(!onlyEventKey||e.key===eventKey)&&(!returnItems||e.kind==='return'&&e.phases.some(phase=>returnItems.split(',').some(item=>phase===`return-${item}`))))||[];
  const event=events.find(e=>e.key===selected);
  const swapId=event?.kind==='vehicle_swap'?Number(event.phases[0]?.match(/^vehicle-swap-([1-9]\d{0,14})$/)?.[1]):NaN;
  const renewalVersion=event?.kind==='renewal' ? event.key.match(new RegExp(`^renewal:${id}:([1-9]\\d{0,14})$`))?.[1] : undefined;
  useEffect(()=>setConfirmedAbsent(false),[selected,event?.notice_id,event?.status]);
  const ambiguous=['TELEGRAM_TIMEOUT','TELEGRAM_NETWORK','TELEGRAM_INVALID_RESPONSE','SEND_UNCERTAIN'].includes(event?.delivery_error||'');
  const active=Boolean(event&&(event.status==='pending'||event.status==='sending'||event.deliveries?.some(delivery=>['pending','processing'].includes(delivery.retraction_state||''))));
  useEffect(()=>{
    if(!active||busy||loading)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    let attempts=0,running=false;
    const poll=async()=>{
      if(running||document.visibilityState!=='visible'||controller.signal.aborted)return;
      running=true;
      try {await refresh(controller.signal,true);}
      finally {
        running=false;
        if(!controller.signal.aborted && document.visibilityState==='visible' && attempts<24)
          timer=setTimeout(()=>void poll(),++attempts<3?4000:attempts<7?8000:15000);
      }
    };
    const visible=()=>{clearTimeout(timer);if(document.visibilityState==='visible')void poll();};
    document.addEventListener('visibilitychange',visible);
    timer=setTimeout(()=>void poll(),3000);
    return()=>{clearTimeout(timer);controller.abort();document.removeEventListener('visibilitychange',visible);};
  },[active,busy,loading,refresh]);
  return <section className="mg-contract-telegram">
    <p>Bước cuối · Kiểm tra nội dung, ảnh và video đã lưu trước khi gửi vào nhóm nhận của giao dịch.</p>
    <div className="mg-contract-history-toolbar"><button className="mg-button" type="button" disabled={loading||busy} onClick={()=>void refresh()}>{loading?<LoaderCircle size={15} className="mg-spin"/>:null}Làm mới nội dung và ảnh</button>{onEdit&&<button className="mg-button" type="button" disabled={busy||loading} onClick={onEdit}><Pencil size={15}/>Sửa</button>}</div>
    {events.some(item=>item.preparation_error)&&<p role="status">Có giao dịch cần kiểm tra hồ sơ. Những giao dịch hợp lệ khác vẫn có thể gửi.</p>}
    {data&&!events.length&&<p>Chưa có giao dịch hoàn tất. Ảnh đã lưu sẽ tập hợp tại đây sau khi xác nhận giao dịch.</p>}
    {data&&events.length>0&&!event&&eventKind==='return'&&<p role="status">Chưa tìm thấy lượt trả xe đã lưu. Chọn giao dịch nếu cần xem hồ sơ khác.</p>}
    {data&&events.length>0&&!event&&eventKey&&<p role="status">Không tìm thấy lượt đã chọn. Tải lại để đối chiếu hồ sơ.</p>}
    {Boolean(events.length)&&<label className="mg-telegram-event-label">Giao dịch cần gửi<select aria-label="Giao dịch cần gửi Telegram" value={selected} disabled={busy} onChange={e=>{setSelected(e.target.value);setMessage('');}}>{!selected&&<option value="" disabled>Chọn giao dịch</option>}{events.map(e=><option key={e.key} value={e.key}>{e.label}{e.preparation_error?'':` · ${e.photo_count} ảnh · ${e.video_count||0} video · ${e.can_resume?'Gửi chưa hoàn tất':e.status?NOTICE_STATUS_LABELS[e.status]:'Chưa gửi'}`}</option>)}</select></label>}
    {event&&<div key={event.key}>
      {event.destination_label&&<p><strong>Nơi nhận: {event.destination_label}</strong></p>}
      {!onlyEventKey&&!event.permission_error&&Number.isSafeInteger(swapId)&&can('contracts.return')&&
        <button type="button" className="mg-button" disabled={busy||loading||feeSwapId!==null} onClick={()=>setFeeSwapId(swapId)}>Phí thêm cho lượt đổi xe</button>}
      {event.renewal_receipts_cancelled&&<p className="mg-field-error" role="status">Phiếu thu của kỳ này đã hủy. Kiểm tra và chọn kỳ có phiếu thu đang có hiệu lực trong “Giao dịch cần gửi”.</p>}
      {!event.preparation_error&&<pre className="mg-telegram-preview">{event.text}</pre>}
      {event.text.includes('SỬA LẠI HỢP ĐỒNG:')&&event.deliveries?.some(delivery=>delivery.can_retract)&&<p role="status">Bản sửa mới nhất đã sẵn sàng. Bấm Gửi toàn bộ để thu hồi tin cũ còn trong 24 giờ trước; khi thu hồi xong, kiểm tra và bấm gửi bản mới. Tin quá 24 giờ được giữ trong lịch sử.</p>}
      {event.archived_renewal&&<p role="status">Kỳ này đã được đưa vào lịch sử. Phiếu thu và tin Telegram trước đó được giữ để đối soát.</p>}
      {event.kind==='renewal'&&!event.archived_renewal&&<RenewalPaymentEditor orderId={id} eventKey={event.key} receiptIds={event.renewal_receipt_ids} disabled={actionBusy||photoBusy||loading} onBusyChange={setPaymentBusy} onSaved={()=>{void refresh();}}/>}
      {renewalVersion&&!event.archived_renewal&&<details className="mg-extra-documents"><summary>Bổ sung ảnh gia hạn</summary><ContractTransactionPhotos id={id} phase={`renewal-${Number(renewalVersion)}`} title="Ảnh gia hạn" onPendingChange={setPhotoBusy} onSaved={()=>{void refresh();}}/></details>}
      {event.delivery_contract_code&&!event.text.split('\n').some(line=>line===`Hợp đồng: ${event.delivery_contract_code}`||line===`HĐ: ${event.delivery_contract_code}`)&&<p>Lần gửi trước dùng mã hợp đồng {event.delivery_contract_code}. Bản cập nhật bên trên dùng số hợp đồng hiện tại.</p>}
      {!event.preparation_error&&<p role="status">{event.photo_count} ảnh · {event.video_count||0} video đã lưu · {event.can_resume?'Gửi chưa hoàn tất':event.status?NOTICE_STATUS_LABELS[event.status]:'Chưa gửi'}{event.sent_at?` · ${new Date(event.sent_at).toLocaleString('vi-VN')}`:''}</p>}
      {event.unchanged&&['sent','pending','sending'].includes(event.status||'')&&<p>{event.status==='sent'?'Telegram đã nhận đủ nội dung và tệp này. Nút gửi được khóa để tránh gửi trùng.':'Nội dung và tệp này đã vào hàng đợi. Chờ kết quả từ Telegram.'} Bổ sung ảnh trong Hồ sơ ảnh rồi làm mới nếu cần gửi bản cập nhật.</p>}
      {event.status==='retracted'&&<p role="status">Tin đã được thu hồi. Hồ sơ hợp đồng vẫn được giữ.{event.can_send?' Kiểm tra nội dung và ảnh, rồi chủ động bấm Gửi toàn bộ Telegram khi cần gửi bản đúng.':''}</p>}
      {event.status==='retracting'&&<p role="status">Đang thu hồi các tin đã chọn. Chờ kết quả trước khi gửi bản đúng.</p>}
      {event.permission_error&&<p role="status">{event.permission_error}</p>}
      {!event.permission_error&&!event.preparation_error&&!event.can_send&&!event.can_update_summary&&!event.can_resume&&!event.unchanged&&!['unknown','retracting','retraction_failed'].includes(event.status||'')&&<p role="status">{event.status==='pending'||event.status==='sending'?'Đang chờ Telegram xác nhận. Trạng thái tự cập nhật, chưa thể gửi thêm lượt.':event.delivery_message_count?'Lượt gửi đang dở; cần đối chiếu trước khi gửi thêm.':'Tài khoản chưa có quyền gửi giao dịch này.'}</p>}
      {event.status==='retraction_failed'&&<p role="status">Chưa thu hồi đủ tin. Mở mục thu hồi để xem kết quả và thử lại trước khi gửi bản đúng.</p>}
      {Boolean(event.deliveries?.length)&&<ContractTelegramRetraction key={event.key} deliveries={event.deliveries!} busy={busy||loading} onRetract={async(noticeId,reason)=>{
        setBusy(true);setError('');setMessage('');
        try{const state=await contractTelegramRequest(id,{action:'retract',event_key:event.key,notice_id:noticeId,request_id:crypto.randomUUID(),reason,confirmed:true});setData(state);setMessage('Đã nhận yêu cầu thu hồi. Trạng thái sẽ cập nhật khi Telegram xác nhận.');}
        catch(cause){setError(cause instanceof Error?cause.message:'Chưa yêu cầu thu hồi được.');}finally{setBusy(false);}
      }}/>}
      <div className="mg-transaction-photo-gallery" aria-label="Toàn bộ ảnh và video sẽ gửi">{event.attachments?.map(photo=><ContractPhotoCard key={photo.slot} id={id} slot={photo.slot} label={photo.label} mimeType={photo.mime_type} version={event.hash} disabled={busy||loading||Boolean(active)} onBusyChange={setPhotoBusy} onDeleted={async()=>{setData(null);setMessage('');await refresh();}}/>)}</div>
      <ContractTelegramProgress event={event}/>
      {event.preparation_error?null:event.can_resume?<div className="mg-billing-reminder mg-telegram-recovery" role="alert">
        <p>Telegram đã nhận {event.delivery_message_count}/{event.delivery_attachment_count} tệp. Còn {(event.delivery_attachment_count||0)-(event.delivery_message_count||0)} tệp và phần nội dung chưa gửi.</p>
        <p>Gửi tiếp dùng đúng nội dung, tệp và nhóm của lần đã lưu; bỏ qua các tệp Telegram đã nhận.</p>
        {ambiguous&&<><p>Đối chiếu nhóm trước: album mất phản hồi có thể đã xuất hiện trong nhóm.</p><label className="mg-checkbox"><input type="checkbox" checked={confirmedAbsent} onChange={e=>setConfirmedAbsent(e.target.checked)}/>Đã kiểm tra nhóm; phần chưa được xác nhận chưa có trong nhóm</label></>}
        <details><summary>Nội dung sẽ gửi tiếp</summary><pre className="mg-telegram-preview">{event.deliveries?.find(delivery=>delivery.id===event.notice_id)?.text}</pre></details>
        <button type="button" className="mg-button mg-button-primary" disabled={busy||loading||ambiguous&&!confirmedAbsent} onClick={async()=>{
          setBusy(true);setError('');setMessage('');
          try{const state=await contractTelegramRequest(id,{action:'resume',event_key:event.key,hash:event.hash,notice_id:event.notice_id,request_id:crypto.randomUUID()});setData(state);setMessage('Đã xếp gửi tiếp phần còn thiếu. Các tệp đã nhận được giữ nguyên.');}
          catch(cause){setError(cause instanceof Error?cause.message:'Chưa gửi tiếp được.');}finally{setBusy(false);}
        }}>{busy?<LoaderCircle size={16} className="mg-spin"/>:null}{(event.delivery_attachment_count||0)===(event.delivery_message_count||0)?'Gửi tiếp nội dung':'Gửi tiếp phần còn thiếu'}</button>
      </div>:event.status==='unknown'?<div className="mg-billing-reminder mg-telegram-recovery" role="alert"><p>Lần gửi bị mất phản hồi. Kiểm tra nhóm bằng mã hợp đồng trước khi xử lý.</p>{event.can_retry_confirmed_absent?<><label className="mg-checkbox"><input type="checkbox" checked={confirmedAbsent} onChange={e=>setConfirmedAbsent(e.target.checked)}/>Đã kiểm tra nhóm, chưa có tin và ảnh của giao dịch này</label><button type="button" className="mg-button mg-button-primary" disabled={!confirmedAbsent||busy||loading} onClick={async()=>{setBusy(true);setError('');try{const value=await contractTelegramRequest(id,{action:'retry_confirmed_absent',event_key:event.key,hash:event.hash,notice_id:event.notice_id,confirmed_absent:true,request_id:crypto.randomUUID()});setData(value);setConfirmedAbsent(false);setMessage('Đã ghi nhận đối chiếu và xếp gửi lại. Chờ Telegram xác nhận.');}catch(cause){setError(cause instanceof Error?cause.message:'Không gửi lại được.');}finally{setBusy(false);}}}>Gửi lại sau khi đối chiếu</button></>:<p>Tài khoản chưa thể xử lý lượt gửi này. Báo quản trị kèm mã hợp đồng và đối chiếu nhóm trước khi gửi thêm.</p>}</div>:event.status==='failed'&&<div className="mg-billing-reminder mg-telegram-recovery" role="alert"><p>Gửi thất bại{event.delivery_error?` (${event.delivery_error})`:''}.{event.delivery_error_description?` ${event.delivery_error_description}`:''} Hồ sơ vẫn được giữ; kiểm tra nguyên nhân rồi thử lại.</p></div>}
      {event.can_update_summary&&<button type="button" className="mg-button mg-button-primary" disabled={busy||loading} onClick={async()=>{
        setBusy(true);setError('');setMessage('');
        try{const state=await contractTelegramRequest(id,{action:'update_summary',event_key:event.key,hash:event.hash,notice_id:event.notice_id,request_id:crypto.randomUUID()});setData(state);setMessage('Đã cập nhật nội dung tin Telegram.');}
        catch(cause){setError(cause instanceof Error?cause.message:'Chưa cập nhật được tin Telegram.');}finally{setBusy(false);}
      }}>{actionBusy?'Đang cập nhật…':'Cập nhật nội dung tin đã gửi'}</button>}
      {!event.archived_renewal&&!event.can_update_summary&&!event.preparation_error&&!event.can_resume&&event.status!=='unknown'&&<button type="button" className="mg-button mg-button-primary" disabled={!event.can_send||busy||loading} onClick={async()=>{
        setBusy(true);setError('');setMessage('');
        try{const state=await contractTelegramRequest(id,{action:'send',event_key:event.key,hash:event.hash,request_id:crypto.randomUUID()});setData(state);setMessage(state.events.find(item=>item.key===event.key)?.status==='retracting'?'Đang thu hồi tin cũ trong 24 giờ. Khi thu hồi xong, kiểm tra và bấm gửi bản mới.':'Đã xếp thông báo vào hàng đợi. Trạng thái bên trên cập nhật sau khi Telegram trả kết quả.');}
        catch(cause){setError(cause instanceof Error?cause.message:'Chưa gửi được Telegram.');}finally{setBusy(false);}
      }}>{busy||event.status==='pending'||event.status==='sending'?<LoaderCircle size={16} className="mg-spin"/>:<Send size={16}/>} {busy?'Đang xử lý…':event.unchanged&&event.status==='sent'?'Đã gửi Telegram':event.status==='pending'||event.status==='sending'?'Đang gửi Telegram':event.status==='failed'?'Gửi lại Telegram':'Gửi toàn bộ Telegram'} · {event.photo_count} ảnh · {event.video_count||0} video</button>}
      <button type="button" className="mg-button" disabled={busy||loading} onClick={()=>void refresh()}>{loading?<LoaderCircle size={15} className="mg-spin"/>:null}Kiểm tra trạng thái Telegram</button>
    </div>}
    {feeSwapId!==null&&<ContractPaymentDialog id={id} initialPurpose="extra" swapId={feeSwapId} onClose={()=>{setFeeSwapId(null);void refresh();}}/>}
    {message&&<p role="status">{message}</p>}{error&&<p className="mg-field-error" role="alert">{error}</p>}
  </section>;
}
