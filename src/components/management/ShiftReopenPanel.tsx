'use client';
import { useEffect,useRef,useState } from 'react';
import { shiftApi,UnconfirmedSaveError } from '@/lib/management/shift-report-client';
import type { ShiftReport } from '@/lib/management/shift-reports';
import { SHIFT_REOPEN_TELEGRAM_CHECK,type ShiftReopenState } from '../../../shared/mobile-shift-reports';
import { Dialog } from './Dialog';

type Status=ShiftReopenState & {report?:ShiftReport};
export function ShiftReopenPanel({id,onReopened}:{id:number;onReopened:(report:ShiftReport)=>void}) {
  const [open,setOpen]=useState(false),[status,setStatus]=useState<Status>(),[reason,setReason]=useState('');
  const [manual,setManual]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [reload,setReload]=useState(0);
  const attempt=useRef<{key:string;fingerprint:string}|null>(null);
  const lock=useRef(false);
  const complete=useRef(onReopened);complete.current=onReopened;
  const url=`/api/auth/shift-reports/${id}/reopen`;
  function accept(value:Status) {
    setStatus(value);
    if(value.status==='draft'&&value.report)complete.current(value.report);
  }

  useEffect(()=>{
    if(!open)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>,attempts=0,paused=false;
    const resume=()=>{if(paused&&document.visibilityState==='visible'){paused=false;void read();}};
    async function read(){
      if(document.visibilityState!=='visible'){paused=true;return;}
      try{
        const value=await shiftApi<Status>(url,{signal:controller.signal});
        if(controller.signal.aborted)return;
        setError('');
        accept(value);
        if(value.request&&value.request.state!=='failed'&&attempts<24){
          const delay=++attempts<4?4000:attempts<8?8000:15000;
          timer=setTimeout(()=>void read(),delay);
        }
      }catch(error){if(!controller.signal.aborted)setError((error as Error).message);}
    }
    document.addEventListener('visibilitychange',resume);
    void read();
    return()=>{controller.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',resume);};
  },[open,reload,url]);

  async function submit(){
    if(!status||status.blocked_reason||lock.current)return;
    const nextReason=reason.trim()||status.request?.reason||'';
    if(!nextReason){setError('Nhập lý do mở lại báo cáo.');return;}
    const manualRetraction=manual&&status.can_manual;
    if(status.requires_manual&&!inFlight&&!manualRetraction)return;
    const body={revision:status.revision,reason:nextReason,manual:manualRetraction};
    const fingerprint=JSON.stringify(body);
    if(attempt.current?.fingerprint!==fingerprint)attempt.current={key:crypto.randomUUID(),fingerprint};
    lock.current=true;setBusy(true);setError('');
    try{
      const value=await shiftApi<Status>(url,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...body,request_id:attempt.current.key})});
      accept(value);
      if(value.request&&value.request.state!=='failed')setReload(value=>value+1);
    }catch(error){
      setError((error as Error).message);
      if(error instanceof UnconfirmedSaveError)setReload(value=>value+1);
    }finally{lock.current=false;setBusy(false);}
  }
  const inFlight=status?.request&&status.request.state!=='failed';
  const recoverable=!inFlight||!status?.request?.retry_at||Date.parse(status.request.retry_at)<=Date.now();
  const needsCheck=status?.requires_manual&&!inFlight;
  const telegramCheck=<label className="mg-checkbox"><input type="checkbox" checked={manual} disabled={busy} onChange={event=>setManual(event.target.checked)}/>
    {SHIFT_REOPEN_TELEGRAM_CHECK}
  </label>;

  return <>
    <button type="button" className="mg-button" onClick={()=>{setError('');setManual(false);setOpen(true);}}>Thu hồi Telegram và mở lại báo cáo</button>
    {open&&<Dialog title="Thu hồi Telegram và mở lại báo cáo" dismissOnBackdrop={false} onClose={()=>{if(!busy)setOpen(false);}}>
      <div className="mg-dialog-body">
        <p>{needsCheck?'Telegram chưa trả kết quả gửi. Kiểm tra nhóm trước khi mở lại để tránh gửi trùng.':
          'Hệ thống thu hồi tin và tệp của phiên bản này. Sau khi mở lại, chỉnh nội dung và chốt lại để gửi bản mới.'}</p>
        {!status&&!error&&<p role="status">Đang đọc trạng thái báo cáo…</p>}
        {status?.blocked_reason&&<p role="status">{status.blocked_reason}</p>}
        {inFlight&&<p role="status">Đang xác nhận thu hồi với Telegram. Trạng thái sẽ tự cập nhật.</p>}
        {status?.request?.error&&<p role="alert" className="mg-field-error">{status.request.error}</p>}
        {error&&<p role="alert" className="mg-field-error">{error}</p>}
        {status&&!status.blocked_reason&&<>
          <label className="mg-field">Lý do mở lại
            <textarea maxLength={500} value={reason} placeholder={status.request?.reason||'Ví dụ: cần sửa số tiền đã kiểm kê'}
              onChange={event=>setReason(event.target.value)} disabled={busy||Boolean(inFlight)}/>
          </label>
          {status.can_manual&&needsCheck&&telegramCheck}
          {status.can_manual&&!inFlight&&!needsCheck&&<details><summary>Xác nhận đã xử lý trong nhóm Telegram</summary>
            {telegramCheck}
          </details>}
        </>}
        {!!status?.history.length&&<details><summary>Lịch sử mở lại ({status.history.length})</summary>
          <ul>{status.history.map(row=><li key={row.revision}>{new Date(row.reopened_at).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'})} · {row.actor} · {row.reason}</li>)}</ul>
        </details>}
      </div>
      <div className="mg-dialog-footer">
        <button type="button" className="mg-button" disabled={busy} onClick={()=>setOpen(false)}>Đóng</button>
        {(!status||inFlight||error)&&<button type="button" className="mg-button" disabled={busy} onClick={()=>setReload(value=>value+1)}>Kiểm tra tiến độ</button>}
        {status&&!status.blocked_reason&&<button type="button" className="mg-button mg-button-primary" disabled={busy||!recoverable||Boolean(needsCheck&&!manual)}
          title={!recoverable?'Đang chờ gửi kết quả thu hồi từ Telegram.':undefined} onClick={()=>void submit()}>
          {busy?'Đang xử lý…':needsCheck?'Mở lại báo cáo':manual?'Xác nhận đã gỡ tin và mở lại':status.request?'Thử lại thu hồi và mở báo cáo':'Thu hồi và mở lại'}
        </button>}
      </div>
    </Dialog>}
  </>;
}
