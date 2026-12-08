'use client';
import { useEffect,useRef,useState } from 'react';
import { Send } from 'lucide-react';
import { contractPhotoSlots } from '@/lib/management/contract-photos';
import { SavedRecordPhotos } from './RecordPhotoFields';
import { ContractTelegramPanel } from './ContractTelegramPanel';
import { ContractPaymentDialog } from './ContractPaymentDialog';
import { useManagement } from './ManagementProvider';

export function ContractVehicleSwapFollowup({id,swapId,onPendingChange,onSaved}:{id:number;swapId:number;onPendingChange?:(pending:boolean)=>void;onSaved?:()=>void}){
  const [pending,setPending]=useState(false),[showTelegram,setShowTelegram]=useState(false),[version,setVersion]=useState(0);
  const {can}=useManagement();
  const canAddFee=can('contracts.return');
  const [showFee,setShowFee]=useState(false);
  const callback=useRef(onPendingChange);callback.current=onPendingChange;
  useEffect(()=>{callback.current?.(pending);},[pending]);
  useEffect(()=>()=>callback.current?.(false),[]);
  return <section aria-label="Ảnh, video và Telegram lượt đổi xe">
    <button type="button" className="mg-button" disabled={!canAddFee || pending || showFee} onClick={()=>setShowFee(true)}>Phí thêm</button>
    {!canAddFee&&<p>Tài khoản chưa có quyền ghi phiếu thu.</p>}
    {showFee&&<ContractPaymentDialog id={id} initialPurpose="extra" swapId={swapId} onClose={()=>setShowFee(false)}/>}
    <SavedRecordPhotos entity="contracts" recordId={id} slots={contractPhotoSlots(`vehicle-swap-${swapId}`)}
      title="Ảnh và video đổi xe" compact bulkImageLabel="Chọn nhiều ảnh đổi xe" onPendingChange={setPending}
      onSaved={()=>{setVersion(value=>value+1);onSaved?.();}}/>
    {pending&&<p role="status">Lưu ảnh và video trước khi kiểm tra và gửi Telegram.</p>}
    <button type="button" className="mg-button mg-button-primary" disabled={pending} onClick={()=>setShowTelegram(true)}><Send size={16} aria-hidden="true"/>Kiểm tra &amp; gửi Telegram</button>
    {showTelegram&&!pending&&<ContractTelegramPanel key={version} id={id} eventKey={`vehicle-swap:${id}:${swapId}`} onlyEventKey/>}
  </section>;
}
