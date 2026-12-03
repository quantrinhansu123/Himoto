'use client';
import {useEffect,useState} from 'react';
import {formatDateTime,formatMoney} from '@/lib/formatters';
import {isOverdueRateReviewList,type OverdueRateReview} from '../../../shared/overdue-rate-reviews';

const money=(amount:string|null)=>amount===null?'Chưa ghi nhận':formatMoney(Number(amount));
export function OverdueRateReviews() {
  const [rows,setRows]=useState<OverdueRateReview[]>([]);
  const [error,setError]=useState(false);
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    let running=false;
    async function read(){
      if(running||controller.signal.aborted||document.hidden)return;
      running=true;
      try{
        const response=await fetch('/api/auth/order/car-rental/rate-reviews',{cache:'no-store',signal:controller.signal});
        if(!response.ok)throw Error();
        const data=await response.json();
        if(!isOverdueRateReviewList(data))throw Error();
        if(!controller.signal.aborted){setRows(data.rows);setError(false);}
      }catch{if(!controller.signal.aborted)setError(true);}
      finally{running=false;}
    }
    void read();
    const timer=setInterval(read,60000);
    return ()=>{controller.abort();clearInterval(timer);};
  },[retry]);
  if(error)return <p role="status">Chưa tải được cảnh báo đơn giá. <button className="mg-inline-button" type="button" onClick={()=>setRetry(value=>value+1)}>Tải lại</button></p>;
  if(!rows.length)return null;
  return <details className="mg-data-panel">
    <summary className="mg-button">Cảnh báo đổi đơn giá hợp đồng quá hạn</summary>
    <ul>{rows.map(row=><li key={row.id}>
      <strong>{row.code} · {money(row.previous_rate)} → {money(row.new_rate)}</strong>
      <p>{row.store_name||'Chưa ghi nhận cơ sở'} · {row.actor||'Chưa ghi nhận người sửa'} · {formatDateTime(row.occurred_at)}</p>
    </li>)}</ul>
  </details>;
}
