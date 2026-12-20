'use client';

import { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { addDays, dutyRequest, DutyRequestError, vietnamDate, weekStart } from '@/lib/management/duty-roster';
import { registrationCredit } from '@/lib/management/shift-registration';
import type { SelfRegistrationWeek } from '@/lib/management/self-shift-registration';
import { shiftCreditLabel } from '@/lib/management/attendance-shifts';
import { Dialog } from './Dialog';
import { ShiftSearchPicker } from './ShiftSearchPicker';
import styles from './WeeklyShiftRegistrationDialog.module.css';

const dateLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('vi-VN', { timeZone: 'UTC', day: '2-digit', month: '2-digit' });
export function WeeklyShiftRegistrationDialog({ onClose, onSaved, onRequested }: { onClose: () => void; onSaved: () => void; onRequested?: () => void }) {
  const [week, setWeek] = useState(() => addDays(weekStart(vietnamDate()), 7));
  const [data, setData] = useState<SelfRegistrationWeek | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [reload, setReload] = useState(0);
  const [reason, setReason] = useState('');
  const [activeDate, setActiveDate] = useState<string | null>(null);
  const lock = useRef(false);
  const apply = (result: SelfRegistrationWeek) => {
    setData(result);
    setDraft(Object.fromEntries(result.dates.map(date => [date, result.registrations.find(row => row.work_date === date)?.shift_code || ''])));
  };
  useEffect(() => {
    const controller = new AbortController();
    setReason(''); setLoading(true); setError(''); setUncertain(false); setData(null); setDraft({}); setActiveDate(null);
    dutyRequest<SelfRegistrationWeek>(`/api/auth/attendance/shift-registration?week=${week}`, 'GET', undefined, controller.signal).then(result => {
      if (result.week !== week || !Array.isArray(result.dates) || result.dates.length !== 7 || !Array.isArray(result.registrations) || !result.staff?.id) throw new Error('Thông tin tuần đăng ký chưa hợp lệ.');
      if (!controller.signal.aborted) apply(result);
    }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Không tải được ca trong tuần.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [week, reload]);
  const changed = data?.dates.filter(date => date >= data.today && (draft[date] || '') !== (data.registrations.find(row => row.work_date === date)?.shift_code || '')) || [];
  const requesting = Boolean(data?.locked || changed.some(date => data?.registrations.some(row => row.work_date === date && row.shift_code != null)));
  const unavailable = loading || saving || uncertain || !data;
  async function save() {
    if (lock.current || unavailable || !data || !changed.length) return;
    lock.current = true; setSaving(true); setError('');
    let sent = 0;
    try {
      if (requesting) {
        if (!reason.trim()) throw new DutyRequestError('Nhập lý do đổi ca.', 400);
        for (const date of changed) {
          await dutyRequest('/api/auth/attendance/shift-change-requests', 'POST', { work_date: date, shift_code: draft[date] || null, reason: reason.trim() });
          sent += 1;
          const originalShift = data.registrations.find(row => row.work_date === date)?.shift_code || '';
          setDraft(current => ({ ...current, [date]: originalShift }));
        }
        setReason(''); apply(data); return;
      }
      const result = await dutyRequest<SelfRegistrationWeek>('/api/auth/attendance/shift-registration', 'PUT', { week, days: changed.map(date => ({ work_date: date, shift_code: draft[date] || null, revision: data.registrations.find(row => row.work_date === date)?.revision ?? null })) });
      if (result.week !== week || result.staff?.id !== data.staff.id || !Array.isArray(result.registrations)) throw new Error('Chưa xác nhận được ca đã lưu. Tải lại để kiểm tra.');
      apply(result); onSaved();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Không lưu được đăng ký.';
      setError(sent ? `Đã gửi ${sent}/${changed.length} yêu cầu đổi ca. ${message} Các ngày chưa gửi vẫn được giữ để bạn kiểm tra.` : message);
      if (!(cause instanceof DutyRequestError) || cause.status === 0 || (!requesting && cause.status === 409) || cause.status >= 500) setUncertain(true);
    } finally {
      lock.current = false; setSaving(false);
      if (sent > 0) onRequested?.();
    }
  }
  return <Dialog title="Đăng ký ca làm trong tuần" subtitle={data ? `${data.staff.name} · ${data.staff.store_name}` : 'Chọn ca làm việc của bạn từ thứ Hai đến Chủ nhật'} onClose={() => { if (!lock.current) onClose(); }}>
    <div className="mg-dialog-body">
      <div className={styles.navigation}>
        <button type="button" className="mg-button" aria-label="Tuần trước" disabled={saving || loading || changed.length > 0 || week <= weekStart(data?.today || vietnamDate())} onClick={() => setWeek(addDays(week, -7))}><ChevronLeft size={16} /></button>
        <strong><CalendarDays size={16} />{dateLabel(week)} – {dateLabel(addDays(week, 6))}/{addDays(week, 6).slice(0, 4)}</strong>
        <button type="button" className="mg-button" aria-label="Tuần sau" disabled={saving || loading || changed.length > 0 || addDays(week, 7) > '2100-12-25'} onClick={() => setWeek(addDays(week, 7))}><ChevronRight size={16} /></button>
      </div>
      {loading && <p role="status">Đang tải đăng ký ca của bạn…</p>}
      <p className={styles.registrationNotice}>Đăng ký tuần kế tiếp: thứ Sáu 00:00 đến hết ngày CN. Ngoài thời gian này, lịch tuần kế tiếp tự động khóa, nhân viên gửi yêu cầu xin nghỉ/ đổi ca để Trưởng phòng giao dịch check và phê duyệt.</p>
      {requesting && <p role="status">{data?.locked ? 'Tuần này đã khóa đăng ký trực tiếp. Chọn ca mới và gửi yêu cầu đổi ca kèm lý do; trưởng phòng giao dịch hoặc HCNS sẽ phê duyệt trước khi ca thay đổi.' : 'Nhập lý do giải trình. Ca chỉ thay đổi sau khi trưởng phòng giao dịch hoặc HCNS duyệt yêu cầu.'}</p>}
      {data && <><div className={styles.days}>{data.dates.map(date => {
        const past = date < data.today;
        return <div key={date} className={`${styles.day} ${past ? styles.past : ''} ${date === data.today ? styles.today : ''}`}>
          <span><strong>{new Date(`${date}T00:00:00Z`).toLocaleDateString('vi-VN', { timeZone: 'UTC', weekday: 'long' })}</strong><small>{dateLabel(date)}{date === data.today ? ' · Hôm nay' : past ? ' · Đã qua' : ''}</small></span>
          <ShiftSearchPicker label={`Ca làm ngày ${dateLabel(date)}`} disabled={unavailable || past} value={draft[date] || ''} open={activeDate === date} onOpenChange={open => setActiveDate(open ? date : null)} onChange={code => setDraft(current => ({ ...current, [date]: code }))} />
        </div>;
      })}</div>
      {requesting && <label className={styles.reason}><span>Lý do đổi ca</span><textarea rows={3} value={reason} maxLength={1000} disabled={saving} onChange={event => setReason(event.target.value)} /></label>}
      <div className={styles.summary}><span>Tổng công đăng ký dự kiến</span><strong>{shiftCreditLabel(data.dates.reduce((sum, date) => sum + registrationCredit(draft[date]), 0))} công</strong></div>
      <p className="mg-reminder-help">Chỉ đăng ký ca của chính bạn tại cơ sở trong hồ sơ. Ngày đã qua không thể sửa. Ca đăng ký được hiển thị trên bảng tháng của quản lý, chưa thay thế lịch trực và công chấm thực tế.</p>
      {changed.length > 0 && <p className="mg-reminder-help">Có {changed.length} ngày thay đổi. Lưu hoặc bỏ thay đổi trước khi chuyển tuần. <button type="button" className="mg-button" disabled={saving} onClick={() => apply(data)}>Bỏ thay đổi</button></p>}</>}
    </div>
    {error && <div className="mg-dialog-footer"><p className="mg-field-error" role="alert">{error}</p>{(uncertain || !data) && <button type="button" className="mg-button" disabled={saving} onClick={() => setReload(value => value + 1)}>Tải lại để kiểm tra</button>}</div>}
    <div className="mg-dialog-footer"><button type="button" className="mg-button" disabled={saving} onClick={onClose}>Đóng</button><button type="button" className="mg-button mg-button-primary" disabled={unavailable || !changed.length || (requesting && !reason.trim())} onClick={() => void save()}>{saving ? (requesting ? 'Đang gửi yêu cầu…' : 'Đang lưu đăng ký…') : requesting ? 'Gửi yêu cầu đổi ca' : 'Lưu đăng ký ca'}</button></div>
  </Dialog>;
}
