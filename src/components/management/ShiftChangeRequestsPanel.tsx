'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { dutyRequest } from '@/lib/management/duty-roster';
import { SHIFT_CHANGE_STATUS_LABELS, type ShiftChangeRequest, type ShiftChangeRequestList } from '@/lib/management/shift-registration';
import styles from './ShiftChangeRequestsPanel.module.css';

const API = '/api/auth/attendance/shift-change-requests';
const dateLabel = (date: string) => date.split('-').reverse().join('/');
const codeLabel = (code: string | null) => code || 'Chưa đăng ký';

/** Danh sách yêu cầu đổi ca: người gửi hủy được; trưởng phòng giao dịch / HCNS trong phạm vi duyệt hoặc từ chối. */
export function ShiftChangeRequestsPanel({ reloadKey = 0, onApplied, notify }: { reloadKey?: number; onApplied?: () => void; notify: (message: string) => void }) {
  const [data, setData] = useState<ShiftChangeRequestList | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [rejecting, setRejecting] = useState<ShiftChangeRequest | null>(null);
  const [note, setNote] = useState('');
  const [reload, setReload] = useState(0);
  const running = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    dutyRequest<ShiftChangeRequestList>(API, 'GET', undefined, controller.signal)
      .then(result => { if (!controller.signal.aborted && Array.isArray(result.requests)) { setData(result); setError(''); } })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Không tải được yêu cầu đổi ca.'); });
    return () => controller.abort();
  }, [reload, reloadKey]);
  const act = useCallback(async (request: ShiftChangeRequest, decision: 'approve' | 'reject' | 'cancel', text = '') => {
    if (running.current) return;
    running.current = true; setBusy(request.id);
    try {
      await dutyRequest(API, 'PATCH', { id: request.id, decision, note: text || null });
      notify(decision === 'approve' ? 'Đã duyệt và cập nhật ca.' : decision === 'reject' ? 'Đã từ chối yêu cầu.' : 'Đã hủy yêu cầu.');
      setRejecting(null); setNote(''); setReload(value => value + 1);
      if (decision === 'approve') onApplied?.();
    } catch (cause) { notify(cause instanceof Error ? cause.message : 'Không xử lý được yêu cầu.'); setReload(value => value + 1); }
    finally { running.current = false; setBusy(''); }
  }, [notify, onApplied]);
  if (error && !data) return <p className="mg-field-error" role="alert">{error}</p>;
  if (!data) return null;
  const pending = data.requests.filter(r => r.status === 'pending'), done = data.requests.filter(r => r.status !== 'pending').slice(0, 20);
  if (!data.requests.length && !data.can_approve) return null;
  const renderRequest = (r: ShiftChangeRequest) => <div key={r.id} className={styles.row}>
      <span><strong>{r.staff_name}</strong> ({r.store_name}) · {dateLabel(r.work_date)}: {codeLabel(r.from_code)} → <strong>{codeLabel(r.to_code)}</strong><br /><small>Lý do: {r.reason} · Gửi bởi {r.requested_by_name || '—'} {new Date(r.requested_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}
        {r.decided_by_name && ` · ${SHIFT_CHANGE_STATUS_LABELS[r.status]} bởi ${r.decided_by_name}`}{r.decision_note && ` · ${r.decision_note}`}</small></span>
      <span className={styles.actions}><b className={`${styles.badge} ${styles[r.status]}`}>{SHIFT_CHANGE_STATUS_LABELS[r.status]}</b>
        {r.can_decide && <><button type="button" className="mg-button mg-button-primary" disabled={Boolean(busy)} onClick={() => void act(r, 'approve')}>Duyệt</button><button type="button" className="mg-button" disabled={Boolean(busy)} onClick={() => { setRejecting(r); setNote(''); }}>Từ chối</button></>}
        {r.can_cancel && <button type="button" className="mg-button" disabled={Boolean(busy)} onClick={() => void act(r, 'cancel')}>Hủy yêu cầu</button>}</span>
      {rejecting?.id === r.id && <span className={styles.reject}><input aria-label="Lý do từ chối" placeholder="Lý do từ chối" value={note} maxLength={1000} onChange={e => setNote(e.target.value)} />
        <button type="button" className="mg-button mg-button-primary" disabled={Boolean(busy) || !note.trim()} onClick={() => void act(r, 'reject', note)}>Xác nhận từ chối</button><button type="button" className="mg-button" onClick={() => setRejecting(null)}>Bỏ qua</button></span>}
    </div>;
  return <details className={styles.panel} open={pending.length > 0}>
    <summary>Yêu cầu đổi ca {pending.length ? `· ${pending.length} chờ duyệt` : ''}</summary>
    {data.requests.length ? <div className={styles.columns}>
      <section>
        <h2>Chờ duyệt</h2>
        {pending.length ? pending.map(renderRequest) : <p className={styles.empty}>Không có yêu cầu chờ duyệt.</p>}
      </section>
      <section>
        <h2>Đã xử lý</h2>
        {done.length ? done.map(renderRequest) : <p className={styles.empty}>Chưa có yêu cầu đã xử lý.</p>}
      </section>
    </div> : <p className={styles.empty}>Chưa có yêu cầu đổi ca.</p>}
  </details>;
}
