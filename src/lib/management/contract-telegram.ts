import { type ContractTelegramState, isDeliverySnapshot, mergeDelivery, trackingDelivery } from '../../../shared/contract-telegram';
import { withRequestDeadline } from '@/lib/request-deadline';
export * from '../../../shared/contract-telegram';
export async function contractTelegramRequest(id:number,body?:Record<string,unknown>,signal?:AbortSignal,previous?:ContractTelegramState|null):Promise<ContractTelegramState> {
  return withRequestDeadline(async requestSignal => {
  if (!body && previous && trackingDelivery(previous)) {
    const poll = await fetch(`/api/auth/order/car-rental/${id}/telegram?progress=1`,{cache:'no-store',credentials:'same-origin',signal:requestSignal});
    const snapshot = await poll.json().catch(()=>null);
    if (!poll.ok) throw Error(snapshot?.message || 'Chưa cập nhật được tiến độ. Không cần gửi lại.');
    if (isDeliverySnapshot(snapshot?.data)) {
      const next = mergeDelivery(previous,snapshot.data);
      if (next) return next;
    }
  }
  const response=await fetch(`/api/auth/order/car-rental/${id}/telegram`,{method:body?'POST':'GET',cache:'no-store',credentials:'same-origin',signal:requestSignal,
    ...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const result=await response.json().catch(()=>null);
  if(!response.ok||result?.status!=='success')throw Error(result?.message||'Không tải được Telegram của hợp đồng.');
  return result.data;
  },60000,body?'Máy chủ phản hồi chậm. Làm mới để kiểm tra kết quả trước khi gửi lại.':'Tải nội dung quá lâu. Bấm Làm mới nội dung và ảnh để thử lại.',signal);
}
