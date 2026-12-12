'use client';
import {useEffect,useState,type ReactNode} from 'react';
import {OWNERSHIP_END_SHIFT_FIELDS,OWNERSHIP_PHOTO_NOTICE,type OwnershipBalanceSlot,OWNERSHIP_REPORT_GROUPS,reconciliation,type OwnershipReport,type OwnershipReportKey} from '@/lib/management/ownership-report';
import {shiftTelegramText} from '@/lib/management/shift-telegram-text';
import {shiftApi} from '@/lib/management/shift-report-client';
import type {ShiftAutofillResult} from '@/lib/management/shift-autofill';
import type {ShiftInput} from '@/lib/management/shift-reports';

export function OwnershipReportFields({report,input,transfers,onChange,readonly,compact,renderBalancePhoto}:{renderBalancePhoto:(slot:OwnershipBalanceSlot)=>ReactNode;report:OwnershipReport;input:ShiftInput;transfers?:ShiftAutofillResult;onChange:(value:OwnershipReport)=>void;readonly:boolean;compact:boolean}){
  const {store_id:store,date,report_type:type}=input;
  const [preview,setPreview]=useState<{key:string;result?:ShiftAutofillResult;error?:boolean}>();
  const [attempt,setAttempt]=useState(0);
  const key=`${store}:${date}`;
  const provided=transfers?.store_id===store&&transfers.date===date?transfers:undefined;
  const active=preview?.key===key?preview:undefined;
  const routes=(provided??active?.result)?.transfers;
  const showRoutes=type!=='mid_shift'&&store>0&&Boolean(date);
  useEffect(()=>{
    if(!showRoutes||provided)return;
    const controller=new AbortController();
    const query=new URLSearchParams({store_id:String(store),date,section:'transfers'});
    void shiftApi<ShiftAutofillResult>(`/api/auth/shift-reports/autofill?${query}`,{signal:controller.signal})
      .then(result=>{
        if(result?.store_id!==store||result.date!==date||!Array.isArray(result.transfers))throw Error('Danh sách điều chuyển không hợp lệ.');
        if(!controller.signal.aborted)setPreview({key,result});
      }).catch(()=>{if(!controller.signal.aborted)setPreview({key,error:true});});
    return ()=>controller.abort();
  },[showRoutes,provided,store,date,key,attempt]);
  function change(key:OwnershipReportKey,value:string){
    onChange({...report,values:{...report.values,[key]:value===''?null:Number(value)},manual:[...new Set([...report.manual,key])]});
  }
  return <div className="mg-ownership-report">
    {compact ? <div className="mg-form-grid">
      {OWNERSHIP_END_SHIFT_FIELDS.map(([field,label,max,slot])=>(
        <div className={slot ? 'shift-balance-field' : 'mg-field-wide'} key={field}>
          <label className="mg-field" htmlFor={`ownership-${field}`}>{label}
            <input id={`ownership-${field}`} type="number" min="0" max={max} step="1" value={report.values[field]??''} readOnly={readonly} onChange={e=>change(field,e.target.value)}/>
            {!slot&&<small>Đang cho thuê app: {report.app.running?.toLocaleString('vi-VN')??'Chưa có nguồn'}</small>}
          </label>
          {slot ? renderBalancePhoto(slot) : <small>Xe điều chuyển được lấy tự động theo PGD và ngày báo cáo.</small>}
        </div>
      ))}
      {!readonly&&<p className="mg-field-wide">{OWNERSHIP_PHOTO_NOTICE}</p>}
    </div> : <><p>Số liệu có nguồn được tự thống kê. Ô trống cần nhập số thực tế; nhập 0 nếu đã kiểm tra không phát sinh. Số trong mẫu không được dùng làm dữ liệu.</p>
    {report.read_at&&<small>Đọc số liệu: {new Date(report.read_at).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'})}</small>}
    {OWNERSHIP_REPORT_GROUPS.map((group,index)=><details key={group.title} open><summary>{group.title}</summary><div className="mg-form-grid">{group.fields.map(([key,label])=><label className="mg-field" key={key} htmlFor={`ownership-${key}`}>{label}{index>0?' (đồng)':''}<input id={`ownership-${key}`} type="number" step="1" min={index===0?0:undefined} max={index===0?100000:1e12} value={report.values[key]??''} placeholder="Chưa có nguồn / nhập thực tế" readOnly={readonly} onChange={e=>change(key,e.target.value)}/><small>{report.manual.includes(key)?'Đã nhập / điều chỉnh thực tế':report.app[key]===null?'Cần nhập thực tế':'Tự thống kê từ app'}{report.manual.includes(key)&&report.app[key]!==null?` · App: ${report.app[key]!.toLocaleString('vi-VN')}`:''}</small></label>)}</div></details>)}
    <div className="mg-ownership-reconciliation"><p>TK THU: {reconciliation(report.values.thu_actual,report.thu_balance)} · Sổ app: {report.thu_balance?.toLocaleString('vi-VN')??'Chưa có tài khoản được phân công'}</p><p>TK CTY: {reconciliation(report.values.company_actual,report.company_balance)} · Sổ app: {report.company_balance?.toLocaleString('vi-VN')??'Chưa có tài khoản được phân công'}</p><p>APP / Sổ: {reconciliation(report.values.book_income,report.app.income_day)}</p></div>
    <details><summary>Nguồn số liệu và mục cần đối chiếu</summary><ul>{report.sources.map(s=><li key={s}>{s}</li>)}</ul></details></>}
    <details open><summary>Xem trước tin báo cáo Telegram</summary>
      {showRoutes&&!routes&&<p role="status">{active?.error?'Chưa tải được chi tiết điều chuyển.':'Đang tải chi tiết điều chuyển…'}</p>}
      {showRoutes&&!routes&&active?.error&&<button type="button" className="mg-button" onClick={()=>{setPreview(undefined);setAttempt(n=>n+1);}}>Tải lại xe điều chuyển</button>}
      {(!compact||routes)&&<pre className="mg-report-preview">{shiftTelegramText(input,routes)}</pre>}
      <p>Chốt báo cáo sẽ tự gửi một lần vào nhóm Báo cáo thuê sở hữu (Thuê sở hữu · Gia hạn) đang cấu hình. Kiểm tra nội dung trước khi chốt.</p>
    </details>
  </div>;
}
