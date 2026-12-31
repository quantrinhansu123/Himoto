'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { NOTICE_STATUS_LABELS } from '@/lib/management/contract-telegram';
import { vehicleTransferTelegramRequest, type VehicleTransferTelegramState } from '@/lib/management/vehicle-transfer-telegram';

export function VehicleTransferTelegramPanel({ vehicleId, eventId }: { vehicleId: number; eventId: number }) {
  const [data, setData] = useState<VehicleTransferTelegramState | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [confirmedAbsent, setConfirmedAbsent] = useState(false);
  const pollCount = useRef(0);
  const refresh = useCallback(async (signal?: AbortSignal) => { try { const value = await vehicleTransferTelegramRequest(vehicleId, eventId, false, signal); if (!signal?.aborted) { setData(value); setError(''); } } catch (cause) { if (!signal?.aborted) setError(cause instanceof Error ? cause.message : 'Không tải được thông báo.'); } }, [vehicleId, eventId]);
  useEffect(() => { pollCount.current = 0; const controller = new AbortController(); void refresh(controller.signal); return () => controller.abort(); }, [refresh]);
  const activeStatus = data && ['pending', 'sending'].includes(data.status || '') ? data.status : '';
  useEffect(() => {
    if (!activeStatus) { pollCount.current = 0; return; }
    if (pollCount.current >= 20) return;
    const controller = new AbortController(); let waiting = false;
    const resume = () => { if (waiting && document.visibilityState === 'visible') { waiting = false; void refresh(controller.signal); } };
    document.addEventListener('visibilitychange', resume);
    const delay = pollCount.current < 3 ? 6000 : pollCount.current < 7 ? 12000 : 20000;
    pollCount.current += 1;
    const timer = setTimeout(() => { waiting = true; resume(); }, delay);
    return () => { document.removeEventListener('visibilitychange', resume); clearTimeout(timer); controller.abort(); };
  }, [activeStatus, data, refresh]);
  return <section className="mg-contract-telegram"><p>Đã lưu thao tác kho. Kiểm tra nội dung và các nhóm nhận bên dưới rồi bấm gửi. Đóng màn hình không gửi Telegram. Có thể mở lại từ Lịch sử luân chuyển.</p>
    <button className="mg-button" type="button" disabled={busy} onClick={() => void refresh()}>Làm mới trạng thái</button>
    {error && <p role="alert" className="mg-field-error">{error}</p>}
    {data && !data.eligible ? <p>Không xác định đủ cơ sở chuyển đi và cơ sở nhận. Kiểm tra lại lịch sử chuyển xe.</p> : data && <><p><strong>Nơi nhận: {data.destination_label}</strong></p><pre className="mg-telegram-preview">{data.text}</pre>
      <p role="status">{data.status ? NOTICE_STATUS_LABELS[data.status] : 'Chưa gửi'}</p>
      {data.status === 'unknown' ? <div className="mg-billing-reminder mg-telegram-recovery" role="alert">
        <p>Chưa rõ Telegram đã nhận hay chưa. Kiểm tra nhóm trước khi xử lý; hệ thống không tự gửi lại.</p>
        <label className="mg-checkbox"><input type="checkbox" checked={confirmedAbsent} onChange={e => setConfirmedAbsent(e.target.checked)} />Đã kiểm tra nhóm, chưa có tin lượt chuyển/nhận này</label>
        <button type="button" className="mg-button mg-button-primary" disabled={busy || !confirmedAbsent} onClick={async () => { setBusy(true); setError(''); try { setData(await vehicleTransferTelegramRequest(vehicleId, eventId, true, undefined, 'confirm_unknown')); setConfirmedAbsent(false); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không gửi lại được thông báo.'); } finally { setBusy(false); } }}>{busy ? 'Đang xử lý…' : 'Gửi lại Telegram sau đối chiếu'}</button>
      </div> : <button type="button" className="mg-button mg-button-primary" disabled={busy || !data.can_send} onClick={async () => { setBusy(true); setError(''); try { setData(await vehicleTransferTelegramRequest(vehicleId, eventId, true)); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không gửi được thông báo.'); } finally { setBusy(false); } }}>{busy ? 'Đang xử lý…' : data.status === 'sent' ? 'Đã gửi Telegram' : ['pending', 'sending'].includes(data.status || '') ? 'Đang gửi Telegram' : 'Gửi thông tin Telegram'}</button>}
    </>}
  </section>;
}
