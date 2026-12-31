'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { NOTICE_STATUS_LABELS } from '@/lib/management/contract-telegram';
import { batteryTelegramRequest, type BatteryTelegramState } from '@/lib/management/battery-telegram';
import {BatteryPhotoFields} from './BatteryPhotoFields';

export function BatteryTelegramPanel({ batteryId, requestId, onEdit }: { batteryId: number; requestId: string; onEdit?: () => void }) {
  const [data, setData] = useState<BatteryTelegramState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmedAbsent, setConfirmedAbsent] = useState(false);
  const [photosPending,setPhotosPending]=useState(false);
  const sending = useRef(false);
  const pollCount = useRef(0);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const value = await batteryTelegramRequest(batteryId, requestId, false, signal);
      if (!signal?.aborted) { setData(value); setError(''); }
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : 'Không tải được thông báo.');
    }
  }, [batteryId, requestId]);
  useEffect(() => {
    pollCount.current = 0;
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);
  const activeStatus = data && ['pending', 'sending'].includes(data.status || '') ? data.status : '';
  useEffect(() => {
    if (!activeStatus) { pollCount.current = 0; return; }
    if (pollCount.current >= 24) return;
    const controller = new AbortController();
    let waiting = false;
    const resume = () => {
      if (waiting && document.visibilityState === 'visible') {
        waiting = false;
        void refresh(controller.signal);
      }
    };
    document.addEventListener('visibilitychange', resume);
    const delay = pollCount.current < 3 ? 4000 : pollCount.current < 7 ? 8000 : 15000;
    pollCount.current += 1;
    const timer = setTimeout(() => { waiting = true; resume(); }, delay);
    return () => { document.removeEventListener('visibilitychange', resume); clearTimeout(timer); controller.abort(); };
  }, [activeStatus, data, refresh]);
  return <section className="mg-contract-telegram">
    <BatteryPhotoFields id={batteryId} eventKey={requestId} onChanged={()=>{void refresh();}} onPendingChange={setPhotosPending}/>
    <p>Kiểm tra đúng giao dịch thuê, gia hạn hoặc trả pin / sạc và nơi nhận rồi bấm gửi Telegram. Có thể mở lại từ Lịch sử.</p>
    <button className="mg-button" type="button" disabled={busy} onClick={() => void refresh()}>Làm mới trạng thái</button>
    {onEdit && <button className="mg-button" type="button" disabled={busy} onClick={onEdit}>Sửa</button>}
    {error && <p role="alert" className="mg-field-error">{error}</p>}
    {data && !data.eligible ? <p>Không xác định được cơ sở hợp đồng pin để gửi Telegram.</p> : data && <>
      <p><strong>Nơi nhận: {data.destination_label}</strong></p>
      <pre className="mg-telegram-preview">{data.text}</pre>
      <p role="status">{data.status ? NOTICE_STATUS_LABELS[data.status] : 'Chưa gửi'}</p>
      <p>{data.photo_count??0} ảnh sẽ gửi. {photosPending?'Lưu hết bộ ảnh đang chọn trước khi gửi.':''}</p>
      {data.status === 'unknown' ? <div className="mg-billing-reminder mg-telegram-recovery" role="alert">
        <p>Chưa rõ Telegram đã nhận hay chưa. Kiểm tra nhóm trước khi xử lý; hệ thống không tự gửi lại.</p>
        <label className="mg-checkbox"><input type="checkbox" checked={confirmedAbsent} onChange={e => setConfirmedAbsent(e.target.checked)} />Đã kiểm tra nhóm, chưa có tin giao dịch pin này</label>
        <button type="button" className="mg-button mg-button-primary" disabled={busy || photosPending || !confirmedAbsent} onClick={async () => {
          if (sending.current) return;
          sending.current = true; setBusy(true); setError('');
          try { setData(await batteryTelegramRequest(batteryId, requestId, true, undefined, 'confirm_unknown')); setConfirmedAbsent(false); }
          catch (cause) { setError(cause instanceof Error ? cause.message : 'Không gửi lại được thông báo.'); }
          finally { sending.current = false; setBusy(false); }
        }}>{busy ? 'Đang xử lý…' : 'Gửi lại Telegram sau đối chiếu'}</button>
      </div> : <button type="button" className="mg-button mg-button-primary" disabled={busy || photosPending || !data.can_send} onClick={async () => {
        if (sending.current) return;
        sending.current = true; setBusy(true); setError('');
        try { setData(await batteryTelegramRequest(batteryId, requestId, true)); }
        catch (cause) { setError(cause instanceof Error ? cause.message : 'Không gửi được thông báo.'); }
        finally { sending.current = false; setBusy(false); }
      }}>{busy ? 'Đang xử lý…' : data.status === 'sent' && data.can_send ? 'Gửi ảnh bổ sung Telegram' : data.status === 'sent' ? 'Đã gửi Telegram' : ['pending', 'sending'].includes(data.status || '') ? 'Đang gửi Telegram' : 'Gửi toàn bộ ảnh và thông tin Telegram'}</button>}
    </>}
  </section>;
}
