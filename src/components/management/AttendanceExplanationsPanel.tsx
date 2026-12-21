'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Dialog } from './Dialog';
import { dutyRequest } from '@/lib/management/duty-roster';
import styles from './AttendanceExplanationsPanel.module.css';
import { prepareRecordPhoto } from '@/lib/management/record-photos';
import { deliverExplanation, explanationPage, uploadExplanation } from '../../../shared/explanation-delivery';
import { isExplanationReceipt } from '../../../shared/attendance-explanations';
import { EXPLANATION_KIND_LABELS as KIND_LABELS, EXPLANATION_MAX_PHOTOS, EXPLANATION_MAX_PHOTO_BYTES, EXPLANATION_MAX_UPLOAD_BYTES, explanationNeedsPhoto, type ExplanationKind as Kind } from '../../../shared/attendance-explanations';

type Status = 'pending' | 'approved' | 'rejected' | 'cancelled';
type Explanation = { id: string; staff_name: string; home_store_name: string; store_id: number; store_name: string; work_date: string; kind: Kind; reason: string; has_photo: boolean; photo_count?: number; status: Status; requested_by_name: string; requested_at: string; decided_by_name: string | null; decision_note: string | null; can_decide: boolean; can_cancel: boolean };
type ExplanationList = { explanations: Explanation[]; can_approve: boolean; stores: { id: number; name: string }[]; home_store_id: number | null; reasons?: string[]; next_cursor?: string | null };

const API = '/api/auth/attendance/explanations';
const STATUS_LABELS: Record<Status, string> = { pending: 'Chờ duyệt', approved: 'Đã duyệt', rejected: 'Từ chối', cancelled: 'Đã hủy' };
const dateLabel = (date: string) => date.split('-').reverse().join('/');

/** Nhân viên gửi giải trình; trưởng phòng giao dịch (cơ sở liên quan) / HCNS duyệt hoặc từ chối. */
export function AttendanceExplanationsPanel({ notify, staffName }: { notify: (message: string) => void; staffName?: string }) {
  const [data, setData] = useState<ExplanationList | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState(false);
  const [rejecting, setRejecting] = useState<Explanation | null>(null);
  const [note, setNote] = useState('');
  const [reload, setReload] = useState(0);
  const [status, setStatus] = useState('');
  const [pages, setPages] = useState(['']);
  const cursor = pages[pages.length - 1];
  function navigate(next: string[], filter = status) {
    setPages(next); setStatus(filter); setData(null); setError(''); setRejecting(null); setNote('');
    setReload(value => value + 1);
  }
  const running = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    dutyRequest<ExplanationList>(API + '?' + explanationPage(status, cursor), 'GET', undefined, controller.signal)
      .then(result => {
        if (!Array.isArray(result.explanations) || !Array.isArray(result.stores)) throw new Error('Dữ liệu giải trình chưa hợp lệ. Tải lại để kiểm tra.');
        if (!controller.signal.aborted) { setData(result); setError(''); }
      })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Không tải được giải trình chấm công.'); });
    return () => controller.abort();
  }, [reload, cursor, status]);
  const act = useCallback(async (item: Explanation, decision: 'approve' | 'reject' | 'cancel', text = '') => {
    if (running.current) return;
    running.current = true; setBusy(item.id);
    try {
      await dutyRequest(API, 'PATCH', { id: item.id, decision, note: text || null });
      notify(decision === 'approve' ? 'Đã duyệt giải trình.' : decision === 'reject' ? 'Đã từ chối giải trình.' : 'Đã hủy giải trình.');
      setRejecting(null); setNote('');
    } catch (cause) { notify(cause instanceof Error ? cause.message : 'Không xử lý được giải trình.'); }
    finally { running.current = false; setBusy(''); setReload(value => value + 1); }
  }, [notify]);
  const pending = data?.explanations.filter(item => item.status === 'pending') ?? [];
  return <>
    {open && data && <ExplanationDialog stores={data.stores} reasons={data.reasons ?? []} homeStoreId={data.home_store_id} staffName={staffName} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); notify('Đã gửi giải trình chấm công.'); navigate([''], ''); }} />}
    <details className={styles.panel} open={pending.length > 0 || Boolean(error || cursor || status || reload)}>
      <summary>Giải trình chấm công {pending.length && !cursor ? `· ${pending.length}${data?.next_cursor && data.explanations.length === pending.length ? '+' : ''} chờ duyệt` : ''}</summary>
      <p className={styles.empty}><button type="button" className="mg-button" disabled={!data} onClick={() => setOpen(true)}>Gửi giải trình mới</button></p>
      <div className={styles.actions}>
        <select aria-label="Trạng thái giải trình" disabled={Boolean(busy)} value={status} onChange={event => navigate([''], event.target.value)}>
          <option value="">Tất cả trạng thái</option>
          {Object.entries(STATUS_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <button type="button" className="mg-button" disabled={!cursor || Boolean(busy)} onClick={() => navigate(pages.slice(0,-1))}>Trang trước</button>
        <span>Trang {pages.length}</span>
        <button type="button" className="mg-button" disabled={!data?.next_cursor || Boolean(busy)} onClick={() => data?.next_cursor && navigate([...pages, data.next_cursor])}>Trang sau</button>
      </div>
      {!data && !error && <p className={styles.empty}>Đang tải giải trình…</p>}
      {error && <p className="mg-field-error" role="alert">{error} <button type="button" className="mg-button" disabled={Boolean(busy)} onClick={() => setReload(value => value + 1)}>Tải lại</button></p>}
      {data && !data.explanations.length && <p className={styles.empty}>Chưa có giải trình nào.</p>}
      {data?.explanations.map(item => <div key={item.id} className={styles.row}>
        <span><strong>{item.staff_name}</strong> ({item.home_store_name}) · {dateLabel(item.work_date)} · {KIND_LABELS[item.kind]}{item.kind === 'other_store' && <> tại <strong>{item.store_name}</strong></>}<br />
          <small>Lý do: {item.reason} · Gửi bởi {item.requested_by_name || '—'} {new Date(item.requested_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}
            {item.decided_by_name && ` · ${STATUS_LABELS[item.status]} bởi ${item.decided_by_name}`}{item.decision_note && ` · ${item.decision_note}`}
            {Array.from({length: item.photo_count ?? Number(item.has_photo)}, (_, index) => <span key={index}> · <a href={`${API}?photo=${item.id}&slot=${index + 1}`} target="_blank" rel="noopener noreferrer">Xem ảnh {index + 1}</a></span>)}</small></span>
        <span className={styles.actions}><b className={`${styles.badge} ${styles[item.status]}`}>{STATUS_LABELS[item.status]}</b>
          {item.can_decide && <><button type="button" className="mg-button mg-button-primary" disabled={Boolean(busy)} onClick={() => void act(item, 'approve')}>Duyệt</button><button type="button" className="mg-button" disabled={Boolean(busy)} onClick={() => { setRejecting(item); setNote(''); }}>Từ chối</button></>}
          {item.can_cancel && <button type="button" className="mg-button" disabled={Boolean(busy)} onClick={() => void act(item, 'cancel')}>Hủy</button>}</span>
        {rejecting?.id === item.id && <span className={styles.reject}><input aria-label="Lý do từ chối" placeholder="Lý do từ chối" value={note} maxLength={1000} onChange={event => setNote(event.target.value)} />
          <button type="button" className="mg-button mg-button-primary" disabled={Boolean(busy) || !note.trim()} onClick={() => void act(item, 'reject', note)}>Xác nhận từ chối</button><button type="button" className="mg-button" onClick={() => setRejecting(null)}>Bỏ qua</button></span>}
      </div>)}
    </details>
  </>;
}

function ExplanationDialog({ stores, reasons, homeStoreId, staffName, onClose, onSaved }: { stores: { id: number; name: string }[]; reasons: string[]; homeStoreId: number | null; staffName?: string; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState<Kind>('missing_log');
  const [date, setDate] = useState(() => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10));
  const [storeId, setStoreId] = useState('');
  const [reason, setReason] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const attempt = useRef<{ fields: string; photos: File[]; key: string } | null>(null);
  const [progress, setProgress] = useState('');
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (lock.current) return;
    if (!photos.length && explanationNeedsPhoto(kind)) { setError('Tải lên ít nhất một ảnh giải trình.'); return; }
    lock.current = true; setBusy(true); setError('');
    try {
      const fields = JSON.stringify([kind, date, reason.trim(), storeId]);
      const existing = attempt.current;
      const retrying = Boolean(existing && existing.fields === fields && existing.photos === photos);
      const key = retrying && existing ? existing.key : crypto.randomUUID();
      const form = new FormData();
      form.set('request_id', key);
      form.set('kind', kind); form.set('work_date', date); form.set('reason', reason.trim());
      if (kind === 'other_store') form.set('store_id', storeId);
      const budget = Math.min(EXPLANATION_MAX_PHOTO_BYTES, Math.floor(EXPLANATION_MAX_UPLOAD_BYTES / Math.max(1, photos.length)));
      for (const [index, photo] of photos.entries()) {
        setProgress(`Đang chuẩn bị ảnh ${index + 1}/${photos.length}…`);
        const upload = photo.size <= budget ? photo : await prepareRecordPhoto(photo, { maxEdge: 1200, maxBytes: budget });
        form.append('photo', upload);
      }
      attempt.current = { fields, key, photos };
      await deliverExplanation(async () => {
        const response = await uploadExplanation(setProgress)(API, { method: 'POST', body: form });
        const body = await response.json().catch(() => null);
        if (!response.ok || body?.status !== 'success' || !isExplanationReceipt(body.data)) {
          throw Object.assign(new Error(body?.message || 'Chưa xác nhận được giải trình. Thử gửi lại.'), { status: response.ok ? 502 : response.status });
        }
        return body.data;
      }, async () => {
        const resolved = await dutyRequest<{result: {id: string} | null}>(API + '?request_id=' + key, 'GET');
        return resolved.result;
      }, setProgress, retrying);
      onSaved();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không gửi được giải trình.'); }
    finally { lock.current = false; setBusy(false); }
  }
  return <Dialog title="Giải trình chấm công" subtitle={staffName} onClose={() => { if (!lock.current) onClose(); }}>
    <form id="attendance-explanation-form" onSubmit={submit} className="mg-dialog-body">
      <label className="mg-field">Loại giải trình<select value={kind} disabled={busy} onChange={event => setKind(event.target.value as Kind)}>
        {(Object.keys(KIND_LABELS) as Kind[]).map(key => <option key={key} value={key}>{KIND_LABELS[key]}</option>)}</select></label>
      <label className="mg-field">Ngày giải trình<input type="date" required value={date} max={new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10)} disabled={busy} onChange={event => setDate(event.target.value)} /></label>
      {kind === 'other_store' && <label className="mg-field">Cơ sở đã chấm công<select required value={storeId} disabled={busy} onChange={event => setStoreId(event.target.value)}>
        <option value="">Chọn cơ sở</option>{stores.filter(store => store.id !== homeStoreId).map(store => <option key={store.id} value={store.id}>{store.name}</option>)}</select></label>}
      {reasons.length > 0 && <label className="mg-field">Dùng lại lý do<select value={reasons.includes(reason) ? reason : ''} disabled={busy} onChange={event => setReason(event.target.value)}>
        <option value="">Nhập lý do mới</option>{reasons.map(value => <option key={value} value={value}>{value}</option>)}
      </select></label>}
      <label className="mg-field">Lý do<textarea required rows={3} maxLength={1000} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} placeholder="Nhập lý do giải trình" /></label>
      <label className="mg-field">Ảnh giải trình · {photos.length}/{EXPLANATION_MAX_PHOTOS}{!explanationNeedsPhoto(kind) && ' (không bắt buộc)'}
        <input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={busy || photos.length === EXPLANATION_MAX_PHOTOS} onChange={event => {
          const selected = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          if (photos.length + selected.length > EXPLANATION_MAX_PHOTOS) { setError('Đính kèm tối đa 4 ảnh giải trình.'); return; }
          setError(''); setPhotos(current => [...current, ...selected]);
        }} />
      </label>
      {photos.map((photo, index) => <div key={index}>
        {photo.name} <button type="button" className="mg-button" disabled={busy} aria-label={`Bỏ ảnh ${index + 1}`} onClick={() => {
          setPhotos(current => current.filter((_, position) => position !== index)); setError('');
        }}>Bỏ ảnh</button>
      </div>)}
      {busy && <p role="status">{progress}</p>}
      {error && <p className="mg-field-error" role="alert">{error}</p>}
    </form>
    <div className="mg-dialog-footer">
      <button type="button" className="mg-button" disabled={busy} onClick={onClose}>Hủy</button>
      <button type="submit" form="attendance-explanation-form" className="mg-button mg-button-primary" disabled={busy}>{busy ? 'Đang gửi…' : 'Gửi giải trình'}</button>
    </div>
  </Dialog>;
}

export type OffsiteStaff = { staff_id: number; staff_name: string; store_name: string | null; days: { date: string; id: number; reasons: string[] }[] };

/** HCNS: danh sách ngày chấm công ở cơ sở khác / xa cơ sở làm việc, gom theo nhân sự. */
export function AttendanceOffsitePanel({ from, to, store, staffName }: { from: string; to: string; store: string; staffName: string }) {
  const [rows, setRows] = useState<OffsiteStaff[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setRows(null); setError('');
    const query = new URLSearchParams({ view: 'offsite', from, to, store, staff_name: staffName });
    dutyRequest<{ staff: OffsiteStaff[]; truncated: boolean }>(`/api/auth/attendance?${query}`, 'GET', undefined, controller.signal)
      .then(result => { if (!controller.signal.aborted) { setRows(result.staff); setTruncated(result.truncated); } })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Không tải được danh sách chấm công lệch cơ sở.'); });
    return () => controller.abort();
  }, [from, to, store, staffName]);
  const total = rows?.reduce((sum, row) => sum + row.days.length, 0) ?? 0;
  return <details className={styles.panel} open={Boolean(rows?.length)}>
    <summary>Chấm công ở cơ sở khác / xa cơ sở làm việc {rows ? `· ${rows.length} nhân sự, ${total} ngày` : ''}</summary>
    {error && <p className="mg-field-error" role="alert">{error}</p>}
    {!rows && !error && <p className={styles.empty}>Đang rà soát…</p>}
    {rows && !rows.length && <p className={styles.empty}>Không có ngày chấm công lệch cơ sở trong bộ lọc này.</p>}
    {truncated && <p className="mg-field-error">Khoảng ngày quá lớn, chỉ rà soát 5.000 lượt gần nhất. Thu hẹp bộ lọc.</p>}
    {rows?.map(row => <div key={row.staff_id} className={styles.row}>
      <span><strong>{row.staff_name}</strong> ({row.store_name || 'Chưa gắn cơ sở'}) · {row.days.length} ngày<br />
        <small>{row.days.map(day => `${dateLabel(day.date)}: ${[...new Set(day.reasons)].join('; ')}`).map((text, index) => <span key={index} style={{ display: 'block' }}>{text}</span>)}</small></span>
    </div>)}
  </details>;
}
