'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {Dialog} from './Dialog';
import {formatMoney} from '@/lib/formatters';
import {depositDifference} from '@/lib/management/deposit-review';
import {PAYMENT_METHODS,paymentAccountMatchesMethod,vietnamPaymentTime,type PaymentMethod} from '@/lib/management/contract-payments';
import {RECEIPT_KIND_LABEL,receiptCorrectionsRequest,type ReceiptCorrectionState,type ReceiptReclassificationInput,type ReceiptSplit} from '@/lib/management/receipt-corrections';
export function ReceiptCorrectionsEditor({id,proposedDeposit,onClose,onSaved}:{id:number;proposedDeposit?:{amount:string;revision:string};onClose:()=>void;onSaved:(state:ReceiptCorrectionState)=>void}){
 const [state,setState]=useState<ReceiptCorrectionState|null>(null),[reason,setReason]=useState(''),[error,setError]=useState(''),[saving,setSaving]=useState(false);
 const [reclassifying,setReclassifying]=useState<{id:number;reason:string}|null>(null);
 const [saved,setSaved]=useState<ReceiptCorrectionState|null>(null);
 const savedBalances=saved?.balances;
 const [confirmedPartial,setConfirmedPartial]=useState('');
 const busy=useRef(false),request=useRef<{body:string;id:string}|null>(null),errorRef=useRef<HTMLParagraphElement>(null);
 const original=useRef<ReceiptCorrectionState|null>(null);
 const reasonRef=useRef<HTMLTextAreaElement>(null),resultRef=useRef<HTMLParagraphElement>(null);
 const proposedAmount=proposedDeposit?.amount, proposedRevision=proposedDeposit?.revision;
 useEffect(()=>{let active=true;void receiptCorrectionsRequest(id).then(value=>{
  if(!active)return;
  if(proposedRevision && proposedRevision!==value.revision){setError('Hợp đồng vừa thay đổi. Đóng và tải lại hợp đồng trước khi sửa cọc.');return;}
  original.current=value;
  setState(proposedAmount===undefined?value:{...value,deposit_amount:proposedAmount});
 }).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[id,proposedAmount,proposedRevision]);
 const selected=state?.receipts.find(r=>r.id===reclassifying?.id);
 const targetKind=selected?.deposit?'rental':'deposit';
 const hasEdits=state!==original.current&&(state?.deposit_amount!==original.current?.deposit_amount||JSON.stringify(state?.receipts)!==JSON.stringify(original.current?.receipts));
 function close(){if(!busy.current){if(saved)onSaved(saved);else onClose();}}
 function parts(index:number,next:ReceiptSplit[]){setState(s=>s&&({...s,receipts:s.receipts.map((r,i)=>i===index?{...r,parts:next.map(p=>{const accounts=s.accounts.filter(a=>paymentAccountMatchesMethod(a,p.method));return !p.account_id&&accounts.length===1?{...p,account_id:accounts[0].id}:p;})}:r)}));}
 async function submit(e:FormEvent){
  e.preventDefault();
  if(!state||busy.current||savedBalances)return;
  if(!selected&&partialKey&&confirmedPartial!==partialKey){setError('Xác nhận số cọc thực thu hoặc sửa số tiền trên phiếu trước khi lưu.');requestAnimationFrame(()=>errorRef.current?.focus());return;}
  const editReason=(reclassifying?.reason??reason).trim();
  if(!editReason){setError(selected?'Nhập lý do đổi loại phiếu.':'Nhập lý do sửa tiền cọc / khoản thu.');requestAnimationFrame(()=>errorRef.current?.focus());return;}
  const common={revision:state.revision,reason:editReason};
  const input=selected?{
   ...common,operation:'reclassify',receipt_id:selected.id,receipt_revision:selected.revision,to:targetKind,
  } satisfies Omit<ReceiptReclassificationInput,'request_id'>:{
   ...common,deposit_amount:state.deposit_amount,...(partialKey?{confirmed_deposit_paid:String(sums.deposit)}:{}),receipts:state.receipts.map(r=>{
    const positive=r.parts.filter(p=>Number(p.amount)>0);
    return {...r,parts:positive.length?positive:[{...r.parts[0],amount:'0'}]};
   }),
  };
  busy.current=true;setSaving(true);setError('');
  const body=JSON.stringify(input);
  if(request.current?.body!==body)request.current={body,id:crypto.randomUUID()};
  try{
   const result=await receiptCorrectionsRequest(id,{...input,request_id:request.current.id});
   if(selected){setSaved(result);requestAnimationFrame(()=>resultRef.current?.focus());}
   else onSaved(result);
  }catch(e){setError(e instanceof Error?e.message:'Chưa lưu được khoản thu.');requestAnimationFrame(()=>errorRef.current?.focus());}finally{busy.current=false;setSaving(false);}
 }
 function changePaidAt(id:number, paidAt:string) {
  setState(current=>current&&({...current,receipts:current.receipts.map(receipt=>receipt.id===id?{...receipt,paid_at:paidAt}:receipt)}));
 }
 const sums={deposit:0,rental:0,cash:0,transfer:0};state?.receipts.forEach(r=>r.parts.forEach(p=>{const n=Number(p.amount)||0;sums[r.deposit?'deposit':'rental']+=n;sums[p.method==='cash'?'cash':'transfer']+=n;}));
 const deposits=state?.receipts.filter(r=>r.deposit)??[];
 const single=deposits.length===1&&deposits[0].parts.length===1?deposits[0]:undefined;
 const difference=state?.deposit_amount?depositDifference(Number(state.deposit_amount),sums.deposit):'';
 const changedDeposit=state?.deposit_amount!==original.current?.deposit_amount||sums.deposit!==original.current?.receipts.filter(r=>r.deposit).reduce((sum,r)=>sum+Number(r.parts[0].amount),0);
 const partialKey=state&&changedDeposit&&sums.deposit<Number(state.deposit_amount)?`${state.deposit_amount}/${sums.deposit}`:'';
 return <Dialog title={selected?'Đổi loại phiếu thu':'Sửa tiền cọc / khoản đã thu'} subtitle={state?.code} className="mg-receipt-corrections-dialog" onClose={close}><form onSubmit={submit} noValidate><div className="mg-dialog-body">
 {!state&&!error&&<p role="status">Đang tải phiếu thu…</p>}
 {savedBalances&&selected&&<div className="mg-receipt-correction">
 <p ref={resultRef} tabIndex={-1} role="status">Đã đổi phiếu <strong>#{selected.id}</strong> sang <strong>{RECEIPT_KIND_LABEL[targetKind]}</strong>.</p>
 <p>Cọc còn giữ <strong>{formatMoney(savedBalances.deposit_held)}</strong></p>
 <p>Tiền thuê đã thu <strong>{savedBalances.rental_paid===null?'Chưa đối chiếu':formatMoney(savedBalances.rental_paid)}</strong></p>
 <p>Công nợ còn lại <strong>{savedBalances.remaining===null?'Chưa đối chiếu':formatMoney(savedBalances.remaining)}</strong></p>
 </div>}
 {!savedBalances&&selected&&reclassifying&&<fieldset className="mg-payment-fields" disabled={saving}>
 <legend>Phiếu #{selected.id} · {formatMoney(Number(selected.parts[0].amount))}</legend>
 <p className="mg-field-wide">{RECEIPT_KIND_LABEL[selected.deposit?'deposit':'rental']} → <strong>{RECEIPT_KIND_LABEL[targetKind]}</strong></p>
 <p className="mg-field-wide">Giữ nguyên số tiền, thời điểm thu và tài khoản nhận. Hệ thống tính lại cọc còn giữ, tiền thuê đã thu và công nợ.</p>
 <label className="mg-field-wide">Lý do đổi loại phiếu *<textarea ref={reasonRef} rows={3} maxLength={500} value={reclassifying.reason} onChange={e=>setReclassifying({...reclassifying,reason:e.target.value})} placeholder="Ví dụ: Khách chuyển tiền cọc, phiếu ban đầu ghi nhầm tiền thuê"/></label>
 </fieldset>}
 {state&&!selected&&<fieldset className="mg-payment-fields" disabled={saving}><legend>Đối chiếu tiền đã nhận</legend>
 <p className="mg-field-wide">Sửa lại phiếu đã ghi, có lưu lịch sử trước–sau. Chỉ nhập số tiền khách đã thực tế thanh toán; không cộng thêm một lần thu mới. Phí thuê hợp đồng và ngày thuê sửa ở mục Tiền / ngày thuê.</p>
 {hasEdits&&state.reclassifiable_receipt_ids?.length>0&&<small className="mg-field-wide">Lưu hoặc bỏ các thay đổi đang nhập trước khi đổi loại phiếu.</small>}
 <label className="mg-field-wide">Tiền cọc thỏa thuận (VNĐ)<input aria-label="Tiền cọc thỏa thuận" inputMode="numeric" value={state.deposit_amount} onChange={e=>setState({...state,deposit_amount:e.target.value.replace(/\D/g,'')})}/></label>
 {difference&&<div className="mg-field-wide mg-receipt-correction">
  <p role="alert"><strong>{difference}</strong> Khi trả xe, hệ thống tính theo phiếu thu, trừ cọc đã hoàn và đã khấu trừ.</p>
  {single&&<button type="button" className="mg-button" onClick={()=>{
   setError('');setConfirmedPartial('');
   setState({...state,receipts:state.receipts.map(r=>r.id===single.id?{...r,parts:[{...r.parts[0],amount:state.deposit_amount}]}:r)});
  }}>Đã thu đúng hợp đồng · Sửa phiếu #{single.id} thành {formatMoney(Number(state.deposit_amount))}</button>}
  {!single&&deposits.length>0&&<p>Đối chiếu từng khoản và sửa đúng phiếu đã ghi sai.</p>}
  {partialKey&&<label className="mg-checkbox"><input type="checkbox" checked={confirmedPartial===partialKey} onChange={e=>{setConfirmedPartial(e.target.checked?partialKey:'');setError('');}}/>Xác nhận thực thu {formatMoney(sums.deposit)}, còn thiếu {formatMoney(Number(state.deposit_amount)-sums.deposit)} so với hợp đồng.</label>}
 </div>}
 {state.receipts.map((r,index)=><section className="mg-field-wide mg-receipt-correction" key={r.id}><h3>Phiếu #{r.id} · {RECEIPT_KIND_LABEL[r.deposit?'deposit':'rental']}</h3>
 {state.other_store_receipt_ids?.includes(r.id)&&<p>Phiếu này được thu ở cơ sở khác. Khi tách, giữ nguyên tổng tiền trên phiếu. Khoản chuyển vào tài khoản công ty vẫn thuộc cơ sở thu ban đầu. Khoản vào tài khoản cá nhân hoặc két được ghi nhận tại cơ sở của tài khoản hoặc két đã chọn.</p>}
 {state.reclassifiable_receipt_ids?.includes(r.id)&&<button type="button" className="mg-button" disabled={hasEdits} onClick={()=>{setError('');setReclassifying({id:r.id,reason:''});requestAnimationFrame(()=>reasonRef.current?.focus());}}>Đổi loại phiếu</button>}
 <label>Ngày giờ thu (giờ Việt Nam)<input type="datetime-local" value={r.paid_at.includes('Z')||/[+-]\d\d:\d\d$/.test(r.paid_at)?vietnamPaymentTime(new Date(r.paid_at)):r.paid_at} onChange={e=>changePaidAt(r.id,e.target.value)}/></label>
 {r.parts.map((p,i)=><div className="mg-receipt-split" key={i}>
 <label>Số tiền (VNĐ)<input aria-label={`Số tiền phiếu ${r.id} khoản ${i+1}`} inputMode="numeric" value={p.amount} onChange={e=>parts(index,r.parts.map((v,j)=>j===i?{...v,amount:e.target.value.replace(/\D/g,'')}:v))}/></label>
 <label>Hình thức<select aria-label={`Hình thức phiếu ${r.id} khoản ${i+1}`} value={p.method} onChange={e=>parts(index,r.parts.map((v,j)=>j===i?{...v,method:e.target.value as PaymentMethod,account_id:0}:v))}>{PAYMENT_METHODS.map(m=><option value={m.value} key={m.value}>{m.label}</option>)}</select></label>
 <label className="mg-field-wide">Tài khoản / két nhận<select aria-label={`Tài khoản phiếu ${r.id} khoản ${i+1}`} value={p.account_id||''} onChange={e=>parts(index,r.parts.map((v,j)=>j===i?{...v,account_id:Number(e.target.value)}:v))}>
 <option value="">Chưa phân bổ tài khoản / két</option>
 {p.account_id>0&&!state.accounts.some(a=>a.id===p.account_id&&paymentAccountMatchesMethod(a,p.method))&&
  <option value={p.account_id}>{p.method==='cash'?'Két':'Tài khoản'} đã lưu #{p.account_id} (cần đối chiếu)</option>}
 {state.accounts.filter(a=>paymentAccountMatchesMethod(a,p.method)).map(a=><option key={`${a.kind}:${a.id}`} value={a.id}>{a.label}</option>)}
 </select><small>Có thể lưu khi chưa chọn tài khoản. Khoản này được ghi là chưa phân bổ. Dòng tách trống hoặc bằng 0 không cộng vào tổng.</small></label>
 {r.parts.length>1&&<button className="mg-button" type="button" onClick={()=>parts(index,r.parts.filter((_,j)=>j!==i))}>Bỏ khoản {i+1}</button>}
 </div>)}
 <button type="button" className="mg-button" onClick={()=>parts(index,[...r.parts,{amount:'',method:'cash',account_id:0}])}>Tách thêm khoản tiền mặt / chuyển khoản</button></section>)}
 {!state.receipts.length&&<p className="mg-field-wide">Chưa có phiếu thu cọc / tiền thuê thông thường để sửa. Ghi nhận khoản thực thu trong mục Thanh toán.</p>}
 <div className="mg-field-wide mg-receipt-correction" role="status"><p>Cọc đã thu: <strong>{formatMoney(sums.deposit)}</strong> · Thuê đã thu: <strong>{formatMoney(sums.rental)}</strong></p><p>Chuyển khoản: <strong>{formatMoney(sums.transfer)}</strong> · Tiền mặt: <strong>{formatMoney(sums.cash)}</strong></p><small>Chỉ tổng hợp các phiếu đang sửa; phiếu gia hạn, thu khác và hoàn tiền giữ riêng.</small></div>
 <label className="mg-field-wide">Lý do sửa *<textarea aria-label="Lý do sửa khoản thu" rows={3} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)} placeholder="Ví dụ: Nhập nhầm tiền cọc và hình thức nhận tiền"/></label>
 <p className="mg-field-wide">Khi lưu, Sổ quỹ / Sổ két và tổng đã thu cập nhật theo các khoản trên. Tin Telegram đã gửi được giữ để đối chiếu.</p>
 </fieldset>}
 {error&&<p ref={errorRef} tabIndex={-1} className="mg-error-message" role="alert">{error}</p>}
 </div><div className="mg-dialog-footer">
 {savedBalances?<button type="button" className="mg-button mg-button-primary" onClick={close}>Xong</button>:<>
 <button type="button" className="mg-button" disabled={saving} onClick={selected?()=>{setReclassifying(null);setError('');}:close}>{selected?'Quay lại':'Đóng'}</button>
 <button type="submit" className="mg-button mg-button-primary" disabled={!state||saving}>{saving?'Đang lưu…':selected?'Lưu đổi loại phiếu':'Lưu tiền cọc / khoản thu'}</button>
 </>}
 </div></form></Dialog>;
}
