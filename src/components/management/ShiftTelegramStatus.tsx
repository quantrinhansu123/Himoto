'use client';
import {useEffect,useState} from 'react';
import {shiftApi} from '@/lib/management/shift-report-client';
type State={status:string;text?:string;message_id:number|null;error_code:string|null;attachment_count?:number;media_count?:number;suppressed?:boolean}|null;
const labels:Record<string,string>={pending:'Chờ gửi',sending:'Đang gửi',sent:'Đã gửi',failed:'Gửi thất bại',unknown:'Chưa rõ kết quả gửi',awaiting_config:'Chưa cấu hình nhóm / bot'};
export function ShiftTelegramStatus({id,canSend,stage='pgd'}:{id:number;canSend:boolean;stage?:'pgd'|'audit'}){
  const [state,setState]=useState<State>(null),[error,setError]=useState(''),[version,setVersion]=useState(0),[busy,setBusy]=useState(false);
  const [checking,setChecking]=useState(true),[lastChecked,setLastChecked]=useState('');
  const url=`/api/auth/shift-reports/${id}/telegram${stage==='audit'?'?stage=audit':''}`;
  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    let paused=false,attempts=0;
    const resume=()=>{if(paused && document.visibilityState==='visible'){paused=false;void read(true);}};
    async function read(showFeedback=false,background=false){
      if(document.visibilityState!=='visible'){paused=true;return;}
      try{
        const targetUrl=background?`${url}${url.includes('?')?'&':'?'}progress=1`:url;
        const value=await shiftApi<State>(targetUrl,{signal:controller.signal});
        if(controller.signal.aborted)return;
        setState(prev=>background&&value&&prev?.text&&value.text===undefined?{...value,text:prev.text}:value);
        setError('');
        if(showFeedback)setLastChecked(new Date().toLocaleTimeString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'}));
        if(value&&!value.suppressed&&['pending','sending'].includes(value.status)&&attempts<24){
          timer=setTimeout(()=>void read(false,true),++attempts<4?4000:attempts<8?8000:15000);
        }
      }catch(e){
        if(!controller.signal.aborted)setError((e as Error).message);
      }finally{
        if(!controller.signal.aborted&&showFeedback)setChecking(false);
      }
    }
    document.addEventListener('visibilitychange',resume);
    void read(true);
    return()=>{controller.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',resume);};
  },[url,version]);

  function refresh(){
    setChecking(true);
    setVersion(v=>v+1);
  }
  async function retry(){
    const unknown=state?.status==='unknown';
    const resend=state?.status==='sent';
    if(resend&&!window.confirm('Gửi lại nội dung báo cáo vào nhóm Telegram? Các ảnh và video đã gửi sẽ được giữ nguyên.'))return;
    if(unknown&&!window.confirm('Hãy kiểm tra nhóm Telegram trước. Gửi lại có thể tạo tin hoặc ảnh trùng nếu lần trước đã đến nhóm. Bạn muốn tiếp tục?'))return;
    setBusy(true);
    setError('');
    const action=unknown?'confirm_unknown=1':resend?'resend=1':'';
    try{await shiftApi(action ? url + (stage==='audit'?'&':'?') + action : url,{method:'POST'});refresh();}
    catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }

  const status=state?.suppressed?'Tạm khóa gửi để mở lại báo cáo':state?labels[state.status]||state.status:
    error?'Chưa đọc được trạng thái':checking?'Đang kiểm tra…':'Chưa có lượt gửi';
  return <div className="shift-autofill">
    <div role="status">
      <strong>Telegram {stage==='audit'?'KTNB':'PGD'}: {status}</strong>
      {state?.message_id&&<small> · Mã tin {state.message_id}</small>}
      {state&&<p>Đã gửi {state.media_count??0}/{state.attachment_count??0} ảnh / video.</p>}
      {state&&!state.suppressed&&['pending','sending'].includes(state.status)&&(state.error_code==='DELIVERY_RATE_LIMIT'||state.error_code==='TELEGRAM_429')&&<p>Telegram đang giới hạn tốc độ gửi nhóm (20 ảnh/phút). Hệ thống đang chờ đúng thời gian rồi tự động gửi tiếp phần còn lại.</p>}
      {state&&!state.suppressed&&state.status==='pending'&&state.error_code==='DELIVERY_CONTINUE'&&<p>Đang tiếp tục gửi đợt ảnh / video kế tiếp…</p>}
      {state?.status==='failed'&&state.error_code&&<p>Mã lỗi Telegram: {state.error_code}.</p>}
      {state?.status==='unknown'&&<p>Kiểm tra nhóm trước khi gửi thêm; hệ thống giữ nguyên báo cáo và không tự gửi lại tin chưa rõ kết quả.</p>}
      {checking?state&&<p>Đang kiểm tra trạng thái…</p>:lastChecked&&!error&&<p>Đã kiểm tra lúc {lastChecked}.</p>}
    </div>
    {state?.text&&<details>
      <summary>Nội dung Telegram</summary>
      <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{state.text}</p>
    </details>}
    <div className="shift-actions">
      {canSend&&state&&!state.suppressed&&['pending','failed','awaiting_config','unknown','sent'].includes(state.status)&&
        <button type="button" className="mg-button mg-button-primary" disabled={busy||checking} onClick={()=>void retry()}>
          {busy?'Đang yêu cầu gửi…':'Gửi lại Telegram'}
        </button>}
      <button type="button" className="mg-button" disabled={checking||busy} onClick={refresh}>Kiểm tra trạng thái</button>
    </div>
    {error&&<p role="alert">{error}</p>}
  </div>;
}
