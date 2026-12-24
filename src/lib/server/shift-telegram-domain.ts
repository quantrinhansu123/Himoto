import "server-only";
import type { PoolClient } from "pg";
import { ShiftRequestError } from "./shift-report-requests";
export function shiftTelegramKey(id:string,stage='pgd'){if(!/^[1-9]\d{0,14}$/.test(id)||!['pgd','audit'].includes(stage))throw new ShiftRequestError('Báo cáo / phần minh chứng không hợp lệ.');return`${stage==='audit'?'shift-audit':'shift'}:${id}`;}
export async function readShiftTelegram(client:Pick<PoolClient,"query">,id:string,stage='pgd'){
  return(await client.query(`SELECT CASE WHEN status='sending' AND updated_at<now()-interval '3 minutes' THEN 'unknown' ELSE status END AS status,
    message_id,text,error_code,jsonb_array_length(attachments) AS attachment_count,jsonb_array_length(media_ids) AS media_count,
    suppressed_at IS NOT NULL AS suppressed,
    (status='pending' AND suppressed_at IS NULL AND (telegram_retry_at<=now() OR (telegram_retry_at IS NULL AND
      (error_code IS DISTINCT FROM 'DELIVERY_RATE_LIMIT' OR updated_at<=now()-interval '30 seconds')))) AS resume_ready
    FROM himoto.management_report_deliveries WHERE delivery_key=$1`,[shiftTelegramKey(id,stage)])).rows[0]||null;
}
export async function retryShiftTelegram(client:Pick<PoolClient,"query">,id:string,stage='pgd',confirmUnknown=false,resend=false){
  const key=shiftTelegramKey(id,stage);
  if(resend){
    const queued=await client.query(`UPDATE himoto.management_report_deliveries
      SET status='pending',text_sent=false,error_code=NULL,updated_at=now()
      WHERE delivery_key=$1 AND status='sent' AND suppressed_at IS NULL
        AND jsonb_array_length(COALESCE(delivery_target->'prior_text_ids','[]'::jsonb)) + jsonb_array_length(media_ids) < 99
      RETURNING delivery_key`,[key]);
    if(queued.rows.length)return {status:'pending',deliveryKey:key};
    throw new ShiftRequestError('Không thể gửi lại tin nhắn. Hãy kiểm tra trạng thái hoặc thu hồi báo cáo trước.',409);
  }
  if(confirmUnknown){
    const resumed=await client.query(`UPDATE himoto.management_report_deliveries
      SET status='pending',error_code=NULL,updated_at=now()
      WHERE delivery_key=$1 AND suppressed_at IS NULL AND
        (status='unknown' OR (status='sending' AND updated_at<now()-interval '5 minutes'))
      RETURNING delivery_key`,[key]);
    if(resumed.rows.length)return {status:'pending',deliveryKey:key};
    throw new ShiftRequestError('Trạng thái lượt gửi đã thay đổi hoặc vẫn đang xử lý. Hãy kiểm tra lại trạng thái.',409);
  }
  const row=(await client.query("SELECT status,suppressed_at FROM himoto.management_report_deliveries WHERE delivery_key=$1",[key])).rows[0];if(!row)throw new ShiftRequestError("Báo cáo chưa chốt / chưa có tin Telegram.",404);if(row.suppressed_at)throw new ShiftRequestError('Báo cáo đang được thu hồi để mở lại.',409);if(row.status==='unknown'||row.status==='sending')throw new ShiftRequestError("Chưa rõ kết quả gửi. Kiểm tra nhóm Telegram trước; hệ thống không tự gửi trùng.",409);return {status:String(row.status),deliveryKey:row.status!=='sent'?key:null};}
