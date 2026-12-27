'use client';
import { useEffect,useMemo,useRef,useState } from 'react';
import { DateTime24Controls } from '@/components/contracts/DateTime24Field';
import { DEPOSIT_OFFSET_LABEL,loadPaymentContext,paymentAccounts,PAYMENT_METHODS,type PaymentContext,type PaymentMethod,type ReturnReceiptMethod } from '@/lib/management/contract-payments';
import type { ReturnReceipt,ReturnSettlement } from '@/lib/management/contract-returns';
import { returnRefundEvidenceSlots,returnRefundQrSlot } from '@/lib/management/contract-photos';
import { photoEndpoint,type SavedPhoto } from '@/lib/management/record-photos';
import { formatMoney } from '@/lib/formatters';
import { depositDifference } from '@/lib/management/deposit-review';
import { ContractWorkflowGuide } from './ContractWorkflowGuide';
import { normalizeRefundAccount,returnRentalRefundable,validRefundAccount,pendingReturnRefund } from '@/lib/management/return-refunds';
import { mergeRefundRecipient } from '@/lib/management/refund-qr';
import { RefundQrUpload } from './RefundQrUpload';
import { photoBaseSlot } from '@/lib/management/photo-slot-groups';

type Kind=ReturnReceipt['kind']|'refund'|'refund_transfer'|'rental_refund';
interface Row {enabled:boolean;amount:string;method:ReturnReceiptMethod;account_id:string;request_id:string}
const RECEIPT_KINDS=['late_fee','repair_fee','rental_debt'] as const;
const labels={late_fee:'Đã thu phí quá hạn',repair_fee:'Đã thu tiền sửa chữa',rental_debt:'Đã thu công nợ thuê xe',refund:'Đã hoàn cọc cho khách',rental_refund:'Đã hoàn tiền thuê do trả sớm'};
export function ReturnSettlementFields({orderId,itemIds,rentalBasis,photoVersion=0,lateFee,repairFee,earlyDiscount=0,netAdjustment,closes,early=false,late=false,onChange,onBlockChange,disabled=false}:{orderId:number;itemIds:number[];rentalBasis?:string;photoVersion?:number;lateFee:number;repairFee:number;earlyDiscount?:number;netAdjustment:number;closes:boolean;early?:boolean;late?:boolean;onChange:(value?:ReturnSettlement)=>void;onBlockChange?:(blocked:boolean,reason?:string)=>void;disabled?:boolean}) {
  const [context,setContext]=useState<PaymentContext>(),[error,setError]=useState(''),[retry,setRetry]=useState(0);
  const [rows,setRows]=useState<Partial<Record<Kind,Row>>>({});
  const [refundDeferred,setRefundDeferred]=useState(false);
  const [initialRental,setInitialRental]=useState('');
  const [reviewedRental,setReviewedRental]=useState('');
  const [reviewedDeposit,setReviewedDeposit]=useState('');
  const [splitRefund,setSplitRefund]=useState(false);
  const [recipient,setRecipient]=useState({recipient_bank:'',recipient_account:'',recipient_name:''});
  const [hasRefundQr,setHasRefundQr]=useState(false);
  const [savedQrSlot,setSavedQrSlot]=useState<string>(),[qrVersion,setQrVersion]=useState(0),[qrBusy,setQrBusy]=useState(false);
  const [paidAt,setPaidAt]=useState(()=>new Date(Date.now()+7*3600000).toISOString().slice(0,16));
  const change=useRef(onChange);change.current=onChange;
  const block=useRef(onBlockChange);block.current=onBlockChange;
  const itemKey=itemIds.join(',');
  const qrSlots=useMemo(()=>itemKey?itemKey.split(',').flatMap(id=>returnRefundEvidenceSlots(Number(id))):[],[itemKey]);
  useEffect(()=>{
    const controller=new AbortController();setContext(undefined);setError('');setRows({});setRefundDeferred(false);setSplitRefund(false);setRecipient({recipient_bank:'',recipient_account:'',recipient_name:''});
    void loadPaymentContext(orderId,controller.signal).then(value=>{
      if(controller.signal.aborted)return;
      setContext(value);
      // Keep deposit on the contract so staff can confirm the return without a second click.
      if(value.deposit_held>0)setRefundDeferred(true);
    }).catch(cause=>{if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'Không tải được tài khoản thu / hoàn.');});
    return()=>controller.abort();
  },[orderId,retry]);
  useEffect(()=>{
    if(!qrSlots.length){setHasRefundQr(false);setSavedQrSlot(undefined);return;}
    const controller=new AbortController();
    void fetch(photoEndpoint('contracts',orderId),{cache:'no-store',credentials:'same-origin',signal:controller.signal})
      .then(async response=>{const body=await response.json();if(!response.ok||body.status!=='success')throw new Error();return body.data as SavedPhoto[];})
      .then(photos=>{if(!controller.signal.aborted){setHasRefundQr(photos.some(photo=>qrSlots.includes(photoBaseSlot(photo.slot))));setSavedQrSlot(photos.filter(photo=>itemKey.split(',').some(id=>returnRefundQrSlot(Number(id))===photoBaseSlot(photo.slot))).sort((a,b)=>b.updated_at.localeCompare(a.updated_at))[0]?.slot);}})
      .catch(()=>{if(!controller.signal.aborted)setHasRefundQr(false);});
    return()=>controller.abort();
  },[orderId,qrSlots,photoVersion,qrVersion,itemKey]);
  // remaining (đã thu đủ) + điều chỉnh trả xe; làm tròn để khỏi chặn hoàn cọc vì lệch số lẻ / thu dư trên UI.
  const dueRaw=context?.remaining===null||context===undefined?null:Number(context.remaining)+Number(netAdjustment||0);
  const due=dueRaw===null||!Number.isFinite(dueRaw)?(context?.remaining===null?null:0):Math.max(Math.round(dueRaw),0);
  const debt=due===null?0:Math.max(due-lateFee-repairFee,0);
  const rentalRefundable=context?returnRentalRefundable(context,earlyDiscount,netAdjustment):0;
  const depositOffsetAllowed=Boolean(context&&context.company_paid_amount===0&&context.deposit_held>0);
  const receiptLimits=useMemo(()=>({late_fee:lateFee,repair_fee:repairFee,rental_debt:debt}),[lateFee,repairFee,debt]);
  const depositOffsetTotal=RECEIPT_KINDS.reduce((sum,kind)=>{
    const row=rows[kind];
    if(receiptLimits[kind]<=0||!row?.enabled||row.method!=='deposit_offset')return sum;
    return sum+(Number(row.amount??String(receiptLimits[kind]))||0);
  },0);
  const depositOffsetOver=Boolean(context&&depositOffsetTotal>context.deposit_held);
  const effectiveDepositHeld=Math.max((context?.deposit_held||0)-depositOffsetTotal,0);
  const limits:Record<Kind,number>=useMemo(()=>({late_fee:lateFee,repair_fee:repairFee,rental_debt:debt,refund:effectiveDepositHeld,refund_transfer:0,rental_refund:rentalRefundable}),[lateFee,repairFee,debt,effectiveDepositHeld,rentalRefundable]);
  const amount=(kind:Kind)=>rows[kind]?.amount??String(limits[kind]);
  // A waived fee must not leave a previously selected, now-hidden receipt in the submission.
  const collected=RECEIPT_KINDS.reduce((sum,kind)=>sum+(limits[kind]>0&&rows[kind]?.enabled?Number(amount(kind))||0:0),0);
  const receiptValidationError=RECEIPT_KINDS.map(kind=>{
    const row=rows[kind];
    if(limits[kind]<=0||!row?.enabled)return '';
    const value=row.amount??String(limits[kind]);
    if(!/^[1-9]\d{0,12}$/.test(value))return `Nhập số tiền lớn hơn 0 đ cho mục «${labels[kind]}».`;
    if(row.method==='deposit_offset'){
      if(!depositOffsetAllowed)return 'Hợp đồng đã thu qua tài khoản công ty không được khấu trừ vào cọc.';
      return '';
    }
    if(!context||!paymentAccounts(context,row.method).some(account=>account.id===Number(row.account_id)))return `Chọn tài khoản / két nhận tiền cho mục «${labels[kind]}».`;
    return '';
  }).find(Boolean)||(depositOffsetOver&&context?`Tổng khấu trừ vào cọc (${formatMoney(depositOffsetTotal)}) vượt cọc đang giữ (${formatMoney(context.deposit_held)}).`:'');
  // Còn 0 đ (hoặc đã tick thu đủ/dư) → cho «Đã hoàn cọc»; không đòi collected === due từng đồng.
  const outstanding=due===null?null:Math.max(due-collected,0);
  const refundAllowed=closes&&outstanding===0;
  const refundRow=rows.refund;
  const refundMethod:PaymentMethod=refundRow?.method&&refundRow.method!=='deposit_offset'?refundRow.method:'cash';
  const transferPart = rows.refund_transfer;
  const bankMethod:PaymentMethod = transferPart?.method === 'company_transfer' ? 'company_transfer' : 'transfer';
  const bankAccounts = context ? paymentAccounts(context,bankMethod) : [];
  const refundTotal = (Number(refundRow?.amount)||0) + (splitRefund ? Number(transferPart?.amount)||0 : 0);
  const accountValue=normalizeRefundAccount(recipient.recipient_account);
  const bankValue=recipient.recipient_bank.trim();
  const nameValue=recipient.recipient_name.trim();
  const rentalRefundRow=rows.rental_refund,rentalRefundMethod:PaymentMethod=rentalRefundRow?.method&&rentalRefundRow.method!=='deposit_offset'?rentalRefundRow.method:'transfer';
  const transferSelected=Boolean(effectiveDepositHeld>0&&refundRow?.enabled&&(splitRefund||refundMethod!=='cash')||rentalRefundRow?.enabled&&rentalRefundMethod!=='cash');
  const refundRecipientReady=!transferSelected || !recipient.recipient_account.trim() || validRefundAccount(recipient.recipient_account);
  const refundDecisionMissing=closes&&effectiveDepositHeld>0&&!refundRow?.enabled&&!refundDeferred;
  const refundAmountError=!refundRow?.enabled||effectiveDepositHeld<=0?'':!/^\d{1,13}$/.test(refundRow.amount||'')||Number(refundRow.amount)<=0||splitRefund&&(!/^\d{1,13}$/.test(transferPart?.amount||'')||Number(transferPart?.amount)<=0)
    ? 'Nhập số tiền cọc đã hoàn lớn hơn 0 đ cho từng hình thức.'
    : refundTotal>limits.refund
      ? `Số tiền hoàn cọc vượt cọc còn giữ ${formatMoney(limits.refund)} (vượt ${formatMoney(refundTotal-limits.refund)}). Tiền thuê trả sớm ghi ở mục «Đã hoàn tiền thuê do trả sớm».` : '';
  const rentalRefundAmountError=!rentalRefundRow?.enabled?'':!/^\d{1,13}$/.test(rentalRefundRow.amount||'')||Number(rentalRefundRow.amount)<=0
    ? 'Nhập số tiền thuê thực tế đã hoàn lớn hơn 0đ.' : '';
  const rentalRefundAccountReady=Boolean(context&&paymentAccounts(context,rentalRefundMethod).some(account=>account.id===Number(rentalRefundRow?.account_id)));
  const rentalKey=(value:number)=>JSON.stringify([context?.revision,rentalBasis,earlyDiscount,netAdjustment,rentalRefundable,value]);
  const currentRentalKey=rentalKey(Number(rentalRefundRow?.amount||0));
  const showRentalReview=Boolean(rentalRefundRow?.enabled&&!rentalRefundAmountError&&currentRentalKey!==initialRental);
  const reviewRental=showRentalReview&&currentRentalKey!==reviewedRental;
  const rentalRefundReady=!rentalRefundRow?.enabled||(!reviewRental&&!rentalRefundAmountError&&rentalRefundAccountReady&&refundRecipientReady);
  const refundAccountReady=Boolean(context&&paymentAccounts(context,refundMethod).some(account=>account.id===Number(refundRow?.account_id)))&&
    (!splitRefund||bankAccounts.some(account=>account.id===Number(transferPart?.account_id)));
  const refundReady=!refundRow?.enabled || effectiveDepositHeld<=0 || (refundAllowed && refundAccountReady && !refundAmountError && refundRecipientReady);
  const previousBasis=useRef(rentalBasis);
  useEffect(()=>{
    if(previousBasis.current===rentalBasis)return;
    previousBasis.current=rentalBasis;
    // Changing return time, discount or repair fee invalidates prior rental refund & stale zero-limit receipts.
    setInitialRental('');
    setReviewedRental('');
    setRows(current=>{
      let changed=false;
      const next={...current};
      if(next.rental_refund?.enabled){
        next.rental_refund={...next.rental_refund,enabled:false,amount:''};
        changed=true;
      }
      for(const kind of RECEIPT_KINDS){
        if(next[kind]?.enabled&&limits[kind]<=0){
          next[kind]={...next[kind]!,enabled:false};
          changed=true;
        }
      }
      return changed?next:current;
    });
  },[rentalBasis,limits]);
  useEffect(()=>{
    // Prevent ghost radio state: when deposit refund becomes blocked, switch cleanly back to Chưa hoàn cọc.
    if(!refundAllowed&&rows.refund?.enabled){
      setSplitRefund(false);
      setRefundDeferred(true);
      setRows(current=>current.refund?.enabled?{...current,refund:{...current.refund,enabled:false}}:current);
    }
  },[refundAllowed,rows.refund?.enabled]);
  const refundBlockReason=!refundAllowed&&effectiveDepositHeld>0
    ? (!closes ? 'Chưa thể tick đã hoàn cọc vì hợp đồng còn xe chưa nhận lại.'
      : outstanding===null ? 'Chưa thể tick đã hoàn cọc: cần đối chiếu tiền hợp đồng.'
      : outstanding>0
        ? `Chưa thể tick «Đã hoàn cọc»: còn ${formatMoney(outstanding)} chưa ghi nhận thu. Công nợ tiền thuê có thể gồm phí gia hạn; gia hạn ngày trả không đồng nghĩa đã thu tiền. Nếu đã nhận, tick khoản thu phía trên rồi hoàn cọc; nếu chưa thu thì chọn chưa hoàn cọc.`
        : '')
    : '';
  const recipientError='Số tài khoản khách nhận chưa hợp lệ. Kiểm tra lại số tài khoản hoặc để trống nếu chưa có.';
  const difference=context?depositDifference(context.deposit_amount,context.deposit_paid):'';
  const reviewKey=context&&difference&&(closes||depositOffsetTotal>0)
    ? `${orderId}/${context.revision}/${context.deposit_amount}/${context.deposit_paid}/${context.deposit_held}` : '';
  const blockReason=!context ? error||'Đang tải số tiền và tài khoản thu / hoàn…'
    : qrBusy ? 'Đang lưu / đọc ảnh QR. Chờ xử lý xong trước khi xác nhận.'
    : reviewKey&&reviewKey!==reviewedDeposit ? 'Đối chiếu cọc hợp đồng với phiếu thu trước khi xác nhận trả xe.'
    : earlyDiscount>0&&(context.total_amount===null||context.total_amount+netAdjustment<0) ? 'Tiền giảm do trả sớm vượt tổng tiền thuê hoặc tiền thuê chưa được đối chiếu.'
    : receiptValidationError ? receiptValidationError
    : refundDecisionMissing ? 'Chọn đã hoàn hoặc chưa hoàn cọc trước khi xác nhận.'
    : effectiveDepositHeld>0&&refundRow?.enabled&&!refundReady ? refundBlockReason||refundAmountError||(!refundAccountReady?'Chọn tài khoản / két thực tế đã chi hoàn cọc.':recipientError)
    : reviewRental ? 'Kiểm tra lại số tiền thuê đã hoàn hoặc bỏ chọn hoàn thuê.'
    : rentalRefundRow?.enabled&&!rentalRefundReady ? rentalRefundAmountError||(!rentalRefundAccountReady?'Chọn tài khoản / két thực tế đã chi hoàn tiền thuê.':recipientError)
    : refundDeferred&&effectiveDepositHeld>0&&recipient.recipient_account.trim()&&!validRefundAccount(recipient.recipient_account) ? recipientError : '';
  useEffect(()=>{
    if(!context){change.current(undefined);block.current?.(true,blockReason);return;}
    const receipts=RECEIPT_KINDS.filter(kind=>limits[kind]>0&&rows[kind]?.enabled).map(kind=>{
      const row=rows[kind]!;return {kind,request_id:row.request_id,amount:row.amount,method:row.method,account_id:row.method==='deposit_offset'?0:Number(row.account_id),paid_at:paidAt};
    });
    const payout=(kind:'refund'|'refund_transfer'|'rental_refund',ready:boolean)=>{
      const row=rows[kind];if(!row?.enabled||!ready||row.method==='deposit_offset')return undefined;
      return {request_id:row.request_id,amount:row.amount,method:row.method,account_id:Number(row.account_id),paid_at:paidAt,...(row.method!=='cash'?{
        ...(bankValue?{recipient_bank:bankValue}:{}),
        ...(accountValue?{recipient_account:accountValue}:{}),
        ...(nameValue?{recipient_name:nameValue}:{}),
      }:{})};
    };
    const refund=effectiveDepositHeld>0?payout('refund',refundAllowed&&refundReady):undefined,rental_refund=payout('rental_refund',rentalRefundReady);
    const refund_transfer=refund&&splitRefund?payout('refund_transfer',true):undefined;
    const deferActive=refundDeferred&&effectiveDepositHeld>0&&!refund;
    const pendingRecipient={...(bankValue?{bank:bankValue}:{}),...(accountValue?{account:accountValue}:{}),...(nameValue?{name:nameValue}:{})};
    change.current(receipts.length||refund||rental_refund||deferActive?{order_id:orderId,revision:context.revision,receipts,...(refund?{refund}:{}),...(refund_transfer?{refund_transfer}:{}),...(rental_refund?{rental_refund}:{}),...(deferActive?{refund_deferred:true as const,...(Object.keys(pendingRecipient).length?{refund_recipient:pendingRecipient}:{})}:{})}:undefined);
    block.current?.(Boolean(blockReason),blockReason);
  },[context,rows,recipient,refundAllowed,refundReady,rentalRefundReady,refundDecisionMissing,refundDeferred,splitRefund,orderId,paidAt,refundRow?.enabled,accountValue,bankValue,nameValue,hasRefundQr,qrBusy,limits,blockReason,effectiveDepositHeld]);
  function update(kind:Kind,patch:Partial<Row>){
    if(kind==='rental_refund'&&patch.enabled!==undefined){
      setInitialRental(patch.enabled&&rentalRefundable>0?rentalKey(rentalRefundable):'');
      setReviewedRental('');
      if(patch.enabled)patch={...patch,amount:rentalRefundable?String(rentalRefundable):''};
    }
    const old=rows[kind];const method=patch.method||old?.method||'transfer';
    const account=method==='deposit_offset'?'0':patch.method||!old?paymentAccounts(context!,method)[0]?.id:old.account_id;
    setRows(current=>({...current,[kind]:{enabled:false,amount:String(limits[kind]),method,account_id:String(account||''),request_id:old?.request_id||crypto.randomUUID(),...old,...patch,...(patch.method?{account_id:String(account||'')}:{})}}));
  }
  function toggleDepositOffset(kind:ReturnReceipt['kind']){
    const row=rows[kind];
    if(row?.enabled&&row.method==='deposit_offset'){
      update(kind,{enabled:false});
      return;
    }
    const otherOffsets=RECEIPT_KINDS.filter(k=>k!==kind).reduce((sum,k)=>{
      const r=rows[k];
      return sum+(receiptLimits[k]>0&&r?.enabled&&r.method==='deposit_offset'?Number(r.amount??String(receiptLimits[k]))||0:0);
    },0);
    const available=Math.max((context?.deposit_held||0)-otherOffsets,0);
    const suggested=Math.min(receiptLimits[kind],available);
    update(kind,{enabled:true,method:'deposit_offset',account_id:'0',amount:String(suggested>0?suggested:receiptLimits[kind])});
  }
  function changeRefundMethod(value: PaymentMethod | 'split') {
    setSplitRefund(value === 'split');
    if (value === 'split') {
      update('refund_transfer',{enabled:true,method:refundMethod==='cash'?'transfer':refundMethod,amount:''});
      update('refund',{method:'cash',amount:''});
    } else {
      update('refund',{method:value,...(splitRefund?{amount:String(limits.refund)}:{})});
    }
  }
  if(error)return <section className="mg-return-settlement" data-blocked="true"><p className="mg-field-error" role="alert">{error} <button type="button" className="mg-button" onClick={()=>setRetry(value=>value+1)}>Tải lại khoản thu / hoàn</button></p></section>;
  if(!context)return <section className="mg-return-settlement" aria-busy="true"><p role="status">Đang tải số tiền và tài khoản thu / hoàn…</p></section>;
  const blocked=Boolean(blockReason);
  const depositRefundSelected=effectiveDepositHeld>0&&refundRow?.enabled?refundTotal:0,rentalRefundSelected=rentalRefundRow?.enabled?Number(amount('rental_refund'))||0:0;
  return <section className="mg-return-settlement" aria-label="Thu phí và hoàn cọc" data-blocked={blocked} aria-busy={qrBusy}><h3>2. Thu phí và hoàn tiền</h3>
    <ContractWorkflowGuide workflow="return" company={context.company_paid_amount>0||context.history.some(row=>!row.deposit&&row.type==='in'&&row.method.includes('công ty'))} early={early} late={late}/>
    <p>Chỉ chọn khoản đã thực nhận hoặc đã hoàn cho khách. Mỗi khoản tạo một phiếu thu/chi cùng lượt xác nhận. Số tiền gợi ý chỉ tham khảo — nhập đúng số khách đã trả, không bắt khớp.</p>
    {difference&&<div className="mg-composer-hint">
      <p role="alert"><strong>{difference}</strong> Cọc còn giữ {formatMoney(context.deposit_held)}. Nếu đã thu đủ, đóng cửa sổ và chọn “Sửa phiếu thu đã ghi” trong hợp đồng trước khi trả xe.</p>
      {reviewKey&&<label className="mg-checkbox"><input type="checkbox" disabled={disabled} checked={reviewedDeposit===reviewKey} onChange={event=>setReviewedDeposit(event.target.checked?reviewKey:'')}/>Đã đối chiếu chứng từ, số cọc thực thu là {formatMoney(context.deposit_paid)}.</label>}
    </div>}
    {context.company_paid_amount>0&&context.deposit_held>0&&<p className="mg-composer-hint" role="status">Hợp đồng có giao dịch qua TK công ty: cần hoàn nguyên cọc ({formatMoney(context.deposit_held)}) và thu riêng phí trả xe (không khấu trừ vào cọc).</p>}
    {depositOffsetTotal>0&&<p role="status">Đã chọn <strong>Trừ vào cọc: {formatMoney(depositOffsetTotal)}</strong> (ghi nhận doanh thu, không sinh giao dịch ngân hàng/két) · Cọc còn lại sau khấu trừ: <strong>{formatMoney(effectiveDepositHeld)}</strong>.</p>}
    {receiptValidationError&&<p className="mg-field-error" role="alert">{receiptValidationError}</p>}
    <details className="mg-return-options"><summary>Sửa thời điểm thu / hoàn</summary><div className="mg-field"><label htmlFor={`return-${orderId}-paid-at`}>Thời điểm thực tế thu / hoàn (24h)</label><DateTime24Controls id={`return-${orderId}-paid-at`} label="Thời điểm thực tế thu / hoàn" value={paidAt} onChange={setPaidAt}/></div></details>
    {(['late_fee','repair_fee','rental_debt','rental_refund','refund'] as const).filter(kind=>{
      if(kind==='rental_refund')return early||rentalRefundable>0||Boolean(rows.rental_refund?.enabled);
      return limits[kind]>0;
    }).map(kind=>{
      const row=rows[kind],method=row?.method||'transfer',isOffset=method==='deposit_offset',accounts=isOffset?[]:paymentAccounts(context,method),blocked=kind==='refund'&&!refundAllowed,isPayout=kind==='refund'||kind==='rental_refund';
      const amountError=kind==='refund'?refundAmountError:kind==='rental_refund'?rentalRefundAmountError:'';
      const suggestOnly=kind==='late_fee'||kind==='repair_fee'||kind==='rental_debt';
      return <fieldset key={kind} disabled={disabled}><legend>{kind==='refund'?(depositOffsetTotal>0?`XỬ LÝ TIỀN CỌC · Cọc còn lại sau khấu trừ (gốc ${formatMoney(context.deposit_held)})`:`XỬ LÝ TIỀN CỌC · Cọc còn giữ`):kind==='rental_refund'?'XỬ LÝ TIỀN THUÊ · Hoàn tiền thuê theo đối chiếu':kind==='late_fee'?'Phí quá hạn':kind==='repair_fee'?'Phí sửa chữa':'Công nợ tiền thuê'}{suggestOnly?` · gợi ý ${formatMoney(limits[kind])}`:`: ${formatMoney(limits[kind])}`}</legend>
        {suggestOnly&&<p className="mg-composer-hint" role="status">Gợi ý {formatMoney(limits[kind])} — có thể sửa theo số khách đã trả; không bắt khớp.</p>}
        {kind==='refund'&&<label className="mg-checkbox"><input type="radio" name={`return-${orderId}-refund-decision`} checked={refundDeferred} onChange={()=>{setRefundDeferred(true);update('refund',{enabled:false});}}/>Chưa hoàn cọc — trả xe ngay, tổng chờ kế toán hoàn {formatMoney(pendingReturnRefund(effectiveDepositHeld,rentalRefundable-rentalRefundSelected,outstanding))}</label>}
        <label className="mg-checkbox"><input type={kind==='refund'?'radio':'checkbox'} name={kind==='refund'?`return-${orderId}-refund-decision`:undefined} disabled={blocked} title={kind==='refund'?refundBlockReason||undefined:undefined} checked={Boolean(row?.enabled)&&!blocked&&(!suggestOnly||!isOffset)} onChange={event=>{if(kind==='refund')setRefundDeferred(false);if(suggestOnly&&isOffset&&event.target.checked){update(kind,{enabled:true,method:'transfer'});return;}update(kind,{enabled:event.target.checked,...(event.target.checked&&row?.method==='deposit_offset'?{method:'transfer'}:{})});}}/>{labels[kind]}</label>
        {suggestOnly&&depositOffsetAllowed&&<label className="mg-checkbox"><input type="checkbox" checked={Boolean(row?.enabled&&isOffset)} onChange={()=>toggleDepositOffset(kind)}/>Trừ vào cọc (ghi nhận doanh thu, không sinh giao dịch ngân hàng/két)</label>}
        {kind==='rental_refund'&&row?.enabled&&Number(row.amount)>rentalRefundable&&<p role="status">Khoản vượt {formatMoney(Number(row.amount)-rentalRefundable)} sẽ được lưu vào Bất thường HĐ.</p>}
        {kind==='rental_refund'&&showRentalReview&&<label className="mg-checkbox"><input type="checkbox" checked={!reviewRental} onChange={event=>setReviewedRental(event.target.checked?currentRentalKey:'')}/>Tôi xác nhận đã hoàn {formatMoney(rentalRefundSelected)} tiền thuê, ngoài tiền cọc.</label>}
        {kind==='rental_refund'&&<p className="mg-composer-hint">{rentalRefundable>0?'Ghi riêng tiền thuê đã hoàn, cộng với hoàn cọc thành tổng tiền trả khách. Chưa hoàn thì để trống; có thể ghi phiếu chi sau.':'Mức đối chiếu hiện là 0 đ. Nếu đã hoàn, khoản chi sẽ được ghi vào Bất thường HĐ.'}</p>}
        {kind==='refund'&&<>
          {refundBlockReason&&<p className="mg-field-error" role="status">{refundBlockReason}</p>}
          {refundDecisionMissing&&<p role="status">{refundBlockReason
            ? 'Chọn «Chưa hoàn cọc» để trả xe và giữ cọc, hoặc ghi nhận thu công nợ/phí phía trên rồi tick đã hoàn.'
            : 'Chọn đã hoàn hoặc chưa hoàn cọc trước khi xác nhận. Nhập STK hay lưu ảnh QR chưa tạo phiếu chi hoàn cọc.'}</p>}
          {refundDeferred&&<p role="status">Mặc định giữ cọc để xác nhận trả xe. Gửi QR hoặc STK bên dưới lên Telegram nếu kế toán hoàn sau; khi đã chuyển tiền mới ghi phiếu chi.</p>}
        </>}
        {row?.enabled&&!blocked&&<div className="mg-form-grid mg-contract-grid-two">
          <div className="mg-field"><label htmlFor={`return-${orderId}-${kind}-amount`}>{kind==='refund'&&splitRefund?'Tiền mặt đã hoàn (VNĐ)':'Số tiền thực tế (VNĐ)'}</label><input id={`return-${orderId}-${kind}-amount`} inputMode="numeric" value={amount(kind)} aria-invalid={Boolean(amountError)||undefined} aria-describedby={amountError?`return-${orderId}-${kind}-amount-error`:undefined} onChange={event=>update(kind,{amount:event.target.value.replace(/\D/g,'').replace(/^0+(?=\d)/,'').slice(0,13)})}/>{amountError&&<p id={`return-${orderId}-${kind}-amount-error`} className="mg-field-error" role="alert">{amountError}</p>}</div>
          <div className="mg-field"><label htmlFor={`return-${orderId}-${kind}-method`}>{isPayout?'Hình thức hoàn':'Hình thức thu'}</label><select id={`return-${orderId}-${kind}-method`} value={kind==='refund'&&splitRefund?'split':method} onChange={event=>kind==='refund'?changeRefundMethod(event.target.value as PaymentMethod|'split'):update(kind,{method:event.target.value as ReturnReceiptMethod})}>{PAYMENT_METHODS.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}{suggestOnly&&depositOffsetAllowed&&<option value="deposit_offset">{DEPOSIT_OFFSET_LABEL}</option>}{kind==='refund'&&<option value="split">Tiền mặt + Chuyển khoản</option>}</select></div>
          {isOffset
            ? <p className="mg-composer-hint mg-field-wide" role="status">Khấu trừ trực tiếp từ tiền cọc đang giữ: ghi nhận doanh thu đúng ngày trả xe và giảm số cọc cần hoàn, không làm lệch sao kê ngân hàng / két.</p>
            : <div className="mg-field mg-field-wide"><label htmlFor={`return-${orderId}-${kind}-account`}>{kind==='refund'&&splitRefund?'Két chi tiền mặt':isPayout?'Tài khoản / két chi hoàn':'Tài khoản / két nhận tiền'}</label><select id={`return-${orderId}-${kind}-account`} value={row.account_id} onChange={event=>update(kind,{account_id:event.target.value})}>{!accounts.some(account=>String(account.id)===row.account_id)&&<option value="">{accounts.length?'Chọn tài khoản / két':'Chưa có tài khoản phù hợp'}</option>}{accounts.map(account=><option key={account.id} value={account.id}>{account.label}</option>)}</select></div>}
          {kind==='refund'&&splitRefund&&<>
            <label className="mg-field">Tiền chuyển khoản đã hoàn (VNĐ)<input inputMode="numeric" value={transferPart?.amount||''} onChange={event=>update('refund_transfer',{amount:event.target.value.replace(/\D/g,'').slice(0,13)})}/></label>
            <label className="mg-field">Hình thức chuyển khoản<select value={bankMethod} onChange={event=>update('refund_transfer',{method:event.target.value as PaymentMethod})}>{PAYMENT_METHODS.filter(option=>option.value!=='cash').map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            <label className="mg-field mg-field-wide">Tài khoản chi chuyển khoản<select value={transferPart?.account_id||''} onChange={event=>update('refund_transfer',{account_id:event.target.value})}><option value="">{bankAccounts.length?'Chọn tài khoản chi':'Chưa có tài khoản phù hợp'}</option>{bankAccounts.map(account=><option key={account.id} value={account.id}>{account.label}</option>)}</select></label>
            <p className="mg-field-wide" role="status">Tổng hoàn cọc {formatMoney(refundTotal)} / {formatMoney(limits.refund)}.</p>
          </>}
        </div>}
      </fieldset>;
    })}
    {!early&&rentalRefundable<=0&&!rows.rental_refund?.enabled&&<details className="mg-return-options"><summary>Hoàn tiền thuê ngoài đối chiếu (nếu có)</summary>
      <label className="mg-checkbox"><input type="checkbox" disabled={disabled} checked={false} onChange={event=>update('rental_refund',{enabled:event.target.checked})}/>{labels.rental_refund}</label>
      <p className="mg-composer-hint">Mức đối chiếu hiện là 0 đ. Chỉ chọn nếu thực tế đã hoàn tiền thuê cho khách; khoản chi sẽ được ghi vào Bất thường HĐ.</p>
    </details>}
    {((refundDeferred&&effectiveDepositHeld>0)||transferSelected)&&<div className="mg-form-grid mg-contract-grid-two">
            <p className="mg-composer-hint mg-field-wide">{refundDeferred&&!transferSelected
              ? 'Không bắt buộc. Có QR đã lưu thì để trống; khách đưa STK thì nhập tại đây. Không cần chọn tài khoản chi khi chưa hoàn tiền.'
              : 'Thông tin khách nhận dùng chung cho hoàn cọc và hoàn tiền thuê. Không bắt buộc; tải QR để tự điền hoặc nhập ngân hàng / số TK / tên chủ TK nếu khách đã cung cấp.'}</p>
            {itemIds[0]&&<RefundQrUpload key={`${orderId}-${itemKey}`} orderId={orderId} slot={returnRefundQrSlot(itemIds[0])} savedSlot={savedQrSlot} recipient={recipient} disabled={disabled}
              onBusy={setQrBusy} onSaved={()=>{setHasRefundQr(true);setSavedQrSlot(returnRefundQrSlot(itemIds[0]));setQrVersion(value=>value+1);}}
              onRemoved={()=>{setHasRefundQr(false);setSavedQrSlot(undefined);setQrVersion(value=>value+1);}}
              onRead={(fields,before)=>setRecipient(current=>mergeRefundRecipient(current,fields,before))}/>}
            {hasRefundQr&&<p className="mg-field-wide" role="status">{refundDeferred?'Đã có ảnh QR / thông tin nhận hoàn để gửi cùng hồ sơ Telegram.':'Đã nhận ảnh hồ sơ hoàn tiền — kiểm tra thông tin khách nhận.'}</p>}
            {([
              ['recipient_bank','Ngân hàng nhận của khách (tuỳ chọn)'],
              ['recipient_account','Số tài khoản khách nhận (tuỳ chọn)'],
              ['recipient_name','Tên chủ tài khoản nhận (tuỳ chọn)'],
            ] as const).map(([key,label])=>{
              const value=recipient[key];
              const invalid=key==='recipient_account' && Boolean(value.trim()) && !validRefundAccount(value);
              return <div className="mg-field" key={key}><label htmlFor={`return-${orderId}-${key}`}>{label}</label>
                <input id={`return-${orderId}-${key}`} value={value} maxLength={key==='recipient_account'?64:150} aria-invalid={invalid||undefined} aria-describedby={invalid?`return-${orderId}-${key}-error`:undefined}
                  onChange={event=>setRecipient(current=>({...current,[key]:event.target.value}))}/>
                {invalid&&<p id={`return-${orderId}-${key}-error`} className="mg-field-error" role="alert">STK cần 3–34 chữ/số hoặc dấu gạch nối; chấp nhận dấu chấm và khoảng trắng phân nhóm.</p>}
              </div>;
            })}
    </div>}
    {refundBlockReason&&<p role="status">{refundBlockReason}</p>}
    {refundRow?.enabled&&!refundReady&&!refundAmountError&&<p className="mg-field-error" role="alert">{blockReason}</p>}
    {rentalRefundRow?.enabled&&!rentalRefundReady&&!rentalRefundAmountError&&<p className="mg-field-error" role="alert">{blockReason}</p>}
    <div className="mg-return-summary-card" role="status" aria-label="Tổng kết quyết toán">
      <h4>TỔNG KẾT QUYẾT TOÁN</h4>
      <dl className="mg-return-settlement-totals">
        <div><dt>Giảm tiền thuê</dt><dd>{formatMoney(earlyDiscount)}</dd></div>
        <div><dt>Hoàn tiền thuê</dt><dd>{formatMoney(rentalRefundSelected)}</dd></div>
        <div><dt>Hoàn tiền cọc</dt><dd>{formatMoney(depositRefundSelected)}</dd></div>
        <div><dt>Phí phát sinh</dt><dd>{formatMoney(lateFee+repairFee)}</dd></div>
        <div className="is-total"><dt>TỔNG THỰC CHI</dt><dd>{formatMoney(depositRefundSelected+rentalRefundSelected)}</dd></div>
      </dl>
      <p className="mg-composer-hint">Đã chọn thu: {formatMoney(collected)} · Còn phải thu sau lượt này: {outstanding===null?'Chưa đối chiếu':formatMoney(outstanding)} · Cọc còn giữ sau lượt này: {formatMoney(Math.max(effectiveDepositHeld-depositRefundSelected,0))}{rentalRefundable-rentalRefundSelected>0?` · Tiền thuê còn chờ hoàn: ${formatMoney(Math.max(rentalRefundable-rentalRefundSelected,0))}`:''}</p>
    </div>
    <p>Chuyển khoản hoàn tiền: đối chiếu QR / số tài khoản khách trong ảnh hồ sơ. Ứng dụng ghi nhận khoản đã hoàn, không tự chuyển tiền ngân hàng.</p>
  </section>;
}
