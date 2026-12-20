'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { addDays, dutyRequest, vietnamDate, weekStart } from '@/lib/management/duty-roster';
import { canLockShiftRegistration, canManageShiftRegistration, hasPermission, isRestrictedCallRole } from '@/lib/management/permissions';
import { WeeklyShiftRegistrationDialog } from './WeeklyShiftRegistrationDialog';
import { registrationDates, registrationMonthRange, registrationExcel, REGISTRATION_SHIFTS, registrationCredit, type RegisteredStaff, type RegistrationRange, type ShiftRegistration } from '@/lib/management/shift-registration';
import { shiftCreditLabel } from '@/lib/management/attendance-shifts';
import { FilteredExcelButton } from './FilteredExcelButton';
import { useManagement } from './ManagementProvider';
import { useReloadAction } from './ReloadButton';
import styles from './ShiftRegistrationBoard.module.css';
import { ShiftChangeRequestsPanel } from './ShiftChangeRequestsPanel';

const keyOf = (staff: number, date: string) => `${staff}:${date}`;
const dayNames = ['CN', 'Thứ hai', 'Thứ ba', 'Thứ tư', 'Thứ năm', 'Thứ sáu', 'Thứ bảy'];
const modeLabels: Record<'auto' | 'open' | 'locked', string> = {
  auto: 'Tự động theo lịch',
  open: 'Mở thủ công',
  locked: 'Khóa thủ công',
};
function adjacentMonth(month: string, offset: number) {
  const date = new Date(`${month}-01T00:00:00Z`); date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

export function ShiftRegistrationBoard({ focusDate, focusStaff }: { focusDate?: string; focusStaff?: string }) {
  const { accessUser, notify } = useManagement();
  const canLock = canLockShiftRegistration(accessUser);
  const writable = canManageShiftRegistration(accessUser);
  const [selfOpen, setSelfOpen] = useState(false);
  const [chosenWeek, setChosenWeek] = useState(() => weekStart(vietnamDate()));
  const [month, setMonth] = useState(() => (focusDate ?? vietnamDate()).slice(0, 7));
  const [range, setRange] = useState(() => focusDate ? { from: focusDate, to: focusDate } : registrationMonthRange(month));
  const [from, setFrom] = useState(range.from);
  const [to, setTo] = useState(range.to);
  const [filterError, setFilterError] = useState('');
  const [fitMonth, setFitMonth] = useState(!focusDate);
  const [store, setStore] = useState('all');
  const [staffFilter, setStaffFilter] = useState(focusStaff);
  const [data, setData] = useState<RegistrationRange | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState('');
  const [saved, setSaved] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const lock = useRef(false);
  const mounted = useRef(true);
  const keepView = useRef(false);
  const lastRange = useRef(range);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const refresh = useCallback(() => { if (!lock.current) setReload(value => value + 1); }, []);
  const softRefresh = useCallback(() => { keepView.current = true; setReload(value => value + 1); }, []);
  useReloadAction(refresh);
  useEffect(() => {
    const controller = new AbortController();
    const soft = keepView.current && lastRange.current === range;
    keepView.current = false;
    lastRange.current = range;
    setLoading(true); setError('');
    if (!soft) { setSaved(''); setData(null); }
    dutyRequest<RegistrationRange>(`/api/auth/duty-roster/registrations?${new URLSearchParams(range)}`, 'GET', undefined, controller.signal)
      .then(result => {
        if (result.from !== range.from || result.to !== range.to || !Array.isArray(result.staff) || !Array.isArray(result.registrations) || !Array.isArray(result.stores)) throw new Error('Bảng đăng ký trả về không hợp lệ.');
        if (!controller.signal.aborted) setData(result);
      }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Không tải được bảng đăng ký.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [range, reload]);
  const dates = useMemo(() => registrationDates(range.from, range.to), [range]);
  function chooseMonth(value: string) {
    if (lock.current) return;
    try {
      const next = registrationMonthRange(value);
      setMonth(value); setRange(next); setFrom(next.from); setTo(next.to); setFilterError(''); setFitMonth(true);
    } catch { /* Keep the last valid month while typing. */ }
  }
  function applyFilter(extend = false) {
    if (lock.current) return;
    try {
      registrationDates(from, to);
      const next = extend ? { from: from < range.from ? from : range.from, to: to > range.to ? to : range.to } : { from, to };
      const nextDates = registrationDates(next.from, next.to);
      setRange(next); setFrom(next.from); setTo(next.to); setFilterError(''); setFitMonth(nextDates.length <= 31);
    } catch (cause) { setFilterError(cause instanceof Error ? cause.message : 'Khoảng ngày không hợp lệ.'); }
  }
  const cells = useMemo(() => new Map(data?.registrations.map(row => [keyOf(row.staff_id, row.work_date), row])), [data]);
  const people = useMemo(() => (data?.staff || []).filter(person =>
    (!staffFilter || String(person.id) === staffFilter) &&
    (store === 'all' || (store === 'none' ? person.store_id === null : String(person.store_id) === store)),
  ), [data, staffFilter, store]);
  const groups = useMemo(() => {
    const result = new Map<string, RegisteredStaff[]>();
    for (const person of people) { const key = String(person.store_id ?? 'none'); result.set(key, [...(result.get(key) || []), person]); }
    return [...result.values()];
  }, [people]);
  const total = (person: RegisteredStaff) => dates.reduce((sum, date) => sum + registrationCredit(cells.get(keyOf(person.id, date))?.shift_code), 0);
  const excel=data?registrationExcel({...data,staff:people}):{headers:[],rows:[]};
  const unavailable = loading || Boolean(error) || !data;
  const weeks = [...new Set(dates.map(weekStart))];
  const week = weeks.includes(chosenWeek) ? chosenWeek : weeks[0];
  const weekMode = data?.week_states?.find(s => s.week === week)?.mode ?? 'auto';
  const weekLocked = data?.locked_weeks?.includes(week) ?? false;
  const canEditPerson = (person: RegisteredStaff) => writable && person.status === 'active' && person.store_id !== null &&
    (accessUser?.scope_all === true || canLock || person.store_id === accessUser?.store_id);

  async function register(person: RegisteredStaff, date: string, code: string) {
    if (lock.current || unavailable || !canEditPerson(person)) return;
    const key = keyOf(person.id, date);
    const previous = cells.get(key);
    const shiftCode = code || null;
    if ((previous?.shift_code ?? null) === shiftCode) return;

    lock.current = true;
    setPending(key);
    setSaved('');
    try {
      const row = await dutyRequest<ShiftRegistration>('/api/auth/duty-roster/registrations', 'PUT', {
        staff_id: person.id, store_id: person.store_id, work_date: date, shift_code: shiftCode, revision: previous?.revision ?? null,
      });
      if (row.staff_id !== person.id || row.store_id !== person.store_id || row.work_date !== date || row.shift_code !== shiftCode || typeof row.revision !== 'string') {
        throw new Error('Chưa xác nhận được ca đã lưu. Làm mới để kiểm tra.');
      }
      if (!mounted.current) return;
      setData(current => current && { ...current, registrations: [...current.registrations.filter(item => keyOf(item.staff_id, item.work_date) !== key), row] });
      setSaved(`Đã lưu ${person.name} · ${date.split('-').reverse().join('/')} · ${code || 'bỏ đăng ký'}`);
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Chưa lưu được ca.');
    } finally {
      lock.current = false;
      if (mounted.current) setPending('');
    }
  }

  async function toggleWeek(mode: 'auto' | 'open' | 'locked') {
    if (lock.current || unavailable || !canLock || weekMode === mode) return;
    if (!overrideReason.trim()) { notify('Nhập lý do thay đổi trạng thái tuần.'); return; }
    lock.current = true; setPending(week); setSaved('');
    try {
      await dutyRequest('/api/auth/duty-roster/registrations', 'PATCH', { week, mode, reason: overrideReason });
      if (mounted.current) {
        setOverrideReason('');
        setSaved(`Đã chuyển tuần ${week.split('-').reverse().join('/')} sang ${modeLabels[mode].toLowerCase()}.`);
        softRefresh();
      }
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Không đổi được trạng thái khóa tuần.');
    } finally { lock.current = false; if (mounted.current) setPending(''); }
  }
  return <section className="mg-page mg-shift-registration-page" aria-label="Đăng ký ca làm việc"><div className="mg-page-content">
    {selfOpen && <WeeklyShiftRegistrationDialog onClose={() => setSelfOpen(false)} onSaved={() => { refresh(); notify('Đã lưu đăng ký ca.'); }} onRequested={() => { refresh(); notify('Đã gửi yêu cầu đổi ca, chờ trưởng phòng giao dịch hoặc HCNS duyệt.'); }} />}
    <div className="mg-page-heading"><div><h1>{writable ? "Quản lý đăng ký ca" : "Đăng ký ca"}</h1><p>{writable ? 'Chọn mã ca ngay trong bảng để cập nhật đăng ký.' : 'Dùng nút Đăng ký / đổi ca của tôi để sửa ca cá nhân.'}</p></div><div className={writable ? 'mg-heading-actions' : `mg-heading-actions ${styles.personalActions}`}>
      <button type="button" className="mg-button mg-button-primary" disabled={Boolean(pending)} onClick={() => setSelfOpen(true)}>Đăng ký / đổi ca của tôi</button>
      {!writable && hasPermission(accessUser, 'hr.read') && !isRestrictedCallRole(accessUser) && <Link className="mg-button" href="/duty-roster">Xem lịch trực chung</Link>}
      {writable && <FilteredExcelButton filename={`himoto-dang-ky-ca-${range.from}-${range.to}`} disabled={unavailable || !people.length || Boolean(pending)} headers={excel.headers} getRows={()=>excel.rows} />}
    </div></div>
    <div className={styles.toolbar}>
      <div className={styles.filters}>
        <div className={styles.month}><button type="button" className="mg-button" disabled={Boolean(pending) || month === '2000-01'} aria-label="Tháng trước" onClick={() => chooseMonth(adjacentMonth(month, -1))}><ChevronLeft size={18} /></button>
          <label>Tháng đăng ký<input type="month" min="2000-01" max="2100-12" value={month} disabled={Boolean(pending)} onChange={event => chooseMonth(event.target.value)} /></label>
          <button type="button" className="mg-button" disabled={Boolean(pending) || month === '2100-12'} aria-label="Tháng sau" onClick={() => chooseMonth(adjacentMonth(month, 1))}><ChevronRight size={18} /></button>
          <div className={styles.monthShortcuts}>
            <button type="button" className="mg-button" disabled={Boolean(pending)} onClick={() => chooseMonth(month)}>Đủ ngày trong tháng</button>
            <button type="button" className="mg-button" disabled={Boolean(pending)} onClick={() => chooseMonth(vietnamDate().slice(0, 7))}>Tháng này</button>
          </div>
        </div>
        <label>Cơ sở<select value={store} onChange={event => setStore(event.target.value)}><option value="all">Tất cả cơ sở</option>{data?.stores.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}<option value="none">Chưa có cơ sở</option></select></label>
        <label>Tìm nhân viên<select value={staffFilter ?? ''} disabled={loading || !data} onChange={event => setStaffFilter(event.target.value || undefined)}>
          <option value="">Tất cả nhân viên</option>
          {staffFilter && !data?.staff.some(person => String(person.id) === staffFilter) && <option value={staffFilter}>Nhân viên từ chấm công</option>}
          {data?.staff.map(person => <option key={person.id} value={person.id}>{person.name} · {person.store_name}</option>)}
        </select></label>
        <div className={styles.dateFilters} role="group" aria-label="Bộ lọc ngày đăng ký ca">
          <label>Từ ngày<input type="date" min="2000-01-01" max="2100-12-31" value={from} disabled={Boolean(pending)} onChange={event => setFrom(event.target.value)} /></label>
          <label>Đến ngày<input type="date" min="2000-01-01" max="2100-12-31" value={to} disabled={Boolean(pending)} onChange={event => setTo(event.target.value)} /></label>
          <button type="button" className="mg-button mg-button-primary" disabled={Boolean(pending)} onClick={() => applyFilter()}>Áp dụng bộ lọc</button>
          <button type="button" className="mg-button" aria-describedby="registration-range-help" disabled={Boolean(pending)} onClick={() => applyFilter(true)}><Plus size={16} />Thêm ngày theo bộ lọc</button>
        </div>
      </div>
      <p id="registration-range-help" className={styles.filterHelp}>Chỉ thêm cột hiển thị, không tự điền ca. Tối đa 93 ngày.</p>
      {filterError && <p className="mg-field-error" role="alert">{filterError}</p>}
      {canLock && <div className={styles.range}>
        <label>Tuần đăng ký<select value={week} disabled={Boolean(pending)} onChange={event => setChosenWeek(event.target.value)}>
          {weeks.map(start => <option key={start} value={start}>{start.split('-').reverse().join('/')} – {addDays(start, 6).split('-').reverse().join('/')}{data?.locked_weeks?.includes(start) ? ' · Đã khóa' : ''}</option>)}
        </select></label>
        <span>Chế độ: <strong>{modeLabels[weekMode]}</strong> · {weekLocked ? 'Đang khóa' : 'Đang mở'}</span>
        <label>Lý do thay đổi<input value={overrideReason} maxLength={2000} disabled={Boolean(pending)} onChange={e => setOverrideReason(e.target.value)} /></label>
        <div className={styles.modeGroup} role="group" aria-label="Chọn trạng thái mở hoặc khóa tuần">
          {(['open', 'locked', 'auto'] as const).map(targetMode => (
            <button key={targetMode} type="button" className={`mg-button ${weekMode === targetMode ? 'mg-button-primary' : ''}`} aria-pressed={weekMode === targetMode} disabled={unavailable || Boolean(pending) || !overrideReason.trim() || weekMode === targetMode} onClick={() => void toggleWeek(targetMode)}>{modeLabels[targetMode]}</button>
          ))}
        </div>
      </div>}
    </div>
    <p className={styles.windowNote}>Đăng ký tuần kế tiếp: thứ Sáu 00:00 đến thứ Hai 00:00 (giờ Việt Nam). Ngoài cửa sổ này tuần tự động khóa: nhân viên gửi yêu cầu đổi ca để trưởng phòng giao dịch hoặc HCNS phê duyệt; HCNS vẫn sửa trực tiếp được.</p>
    <ShiftChangeRequestsPanel reloadKey={reload} notify={notify} onApplied={softRefresh} />
    <div className={styles.summary}><span><strong>{people.length}</strong> nhân viên</span><span><strong>{dates.length}</strong> ngày · {range.from.split('-').reverse().join('/')} – {range.to.split('-').reverse().join('/')}</span><label><input type="checkbox" checked={fitMonth} disabled={dates.length > 31} onChange={event => setFitMonth(event.target.checked)} /> Thu gọn xem trọn tháng (máy tính)</label></div>
    <p className={styles.status} role="status" aria-live="polite">{loading ? 'Đang tải bảng đăng ký ca…' : pending ? 'Đang lưu đăng ký…' : saved || 'Công đăng ký là dự kiến, không thay thế công chấm và công được duyệt.'}</p>
    {error && <div role="alert" className="mg-field-error">{error} <button type="button" className="mg-button" disabled={Boolean(pending)} onClick={refresh}>Tải lại để kiểm tra</button></div>}
    {data && <div className={`${styles.scroll} ${fitMonth ? styles.fit : ''}`} role="region" aria-label={`Bảng đăng ký ca từ ${range.from} đến ${range.to}`} tabIndex={0} aria-busy={Boolean(pending)}>
      <table className={styles.table}><caption className={styles.caption}>Đăng ký ca từ {range.from} đến {range.to}</caption><thead><tr>
        <th scope="col" className={styles.store}>Địa điểm làm việc</th><th scope="col" className={styles.name}>Họ và tên</th><th scope="col" className={styles.position}>Chức vụ</th>
        {dates.map(date => { const day = new Date(`${date}T00:00:00Z`).getUTCDay(); return <th scope="col" key={date} title={`${dayNames[day]} · ${date.split('-').reverse().join('/')}`} className={`${day === 0 ? styles.sunday : ''} ${date === vietnamDate() ? styles.today : ''}`}><strong>{Number(date.slice(8))}/{Number(date.slice(5, 7))}</strong><small>{fitMonth ? day === 0 ? 'CN' : `T${day + 1}` : dayNames[day]}</small></th>; })}<th scope="col" className={styles.total}>Tổng công</th>
      </tr></thead><tbody>{groups.map((group, groupIndex) => group.map((person, index) => <tr key={person.id} className={styles[`group${groupIndex % 5}`]}>
        {index === 0 && <th scope="rowgroup" rowSpan={group.length} className={styles.store}>{person.store_name}</th>}
        <th scope="row" className={styles.name}>{person.name}{person.status !== 'active' && <small>Ngừng hoạt động</small>}</th><td className={styles.position}>{person.position || '—'}</td>
        {dates.map(date => {
          const code = cells.get(keyOf(person.id, date))?.shift_code || '';
          const label = `Ca của ${person.name} ngày ${date.split('-').reverse().join('/')}`;
          const className = `${styles.shift} ${code === 'O' ? styles.off : code === 'F' ? styles.full : code ? styles.working : ''}`;
          return <td key={date} className={date === vietnamDate() ? styles.today : ''}>
            {canEditPerson(person) ? <select aria-label={label} title={label} className={`${className} ${styles.shiftEditor}`} data-long-code={code.length > 3 || undefined} disabled={unavailable || Boolean(pending)} value={code} onChange={event => void register(person, date, event.target.value)}>
              <option value="">—</option>
              {REGISTRATION_SHIFTS.map(shift => <option key={shift.code} value={shift.code}>{shift.code}</option>)}
            </select> : <span title={label} className={className}>{code || '—'}</span>}
          </td>;
        })}<td className={styles.total}><strong>{shiftCreditLabel(total(person))}</strong></td>
      </tr>))}{!people.length && <tr><td colSpan={dates.length + 4} className={styles.empty}>{writable ? 'Không có nhân viên phù hợp.' : 'Tài khoản cần được liên kết với một hồ sơ nhân viên đang hoạt động để xem ca cá nhân.'}</td></tr>}</tbody></table>
    </div>}
    <div className={styles.notes}><div><h2>Ký hiệu ca làm việc</h2><table className={styles.legend}><thead><tr><th>Ký hiệu</th><th>Chú thích</th><th>Tính công</th></tr></thead><tbody>{REGISTRATION_SHIFTS.map(shift => <tr key={shift.code}><td><b className={shift.code === 'O' ? styles.off : shift.code === 'F' ? styles.full : styles.working}>{shift.code}</b></td><td>{shift.name}{shift.start && `: ${shift.start}–${shift.end}`}{shift.code === 'G1+G3' && ' (nghỉ giữa 12:00–17:00)'}</td><td>{shiftCreditLabel(shift.credit)}</td></tr>)}</tbody></table></div>
      <div><h2>Chú thích &amp; quy định đăng ký ca</h2><p><strong>Mỗi phòng giao dịch sắp xếp 2 nhân sự trong 1 ca làm việc.</strong></p><p><strong>Thời gian làm việc cố định: 8 tiếng/1 ca – 4 tiếng/nửa ca.</strong></p><ul>
        <li>Sáng: 8h–12h · Chiều: 13h–17h · Tối: 17h–21h.</li>
        <li>Nhân sự tự sắp xếp thời gian ăn uống để đảm bảo công việc trực tại văn phòng.</li>
        <li>Ưu tiên nghỉ từ thứ Hai đến thứ Năm; nghỉ 1 ngày/tuần, không nghỉ dồn và không nghỉ cuối tuần để đảm bảo phù hợp với công việc.</li>
        <li>Thời gian làm việc có thể linh hoạt đến khi kết thúc sự vụ, xử lý các vấn đề hằng ngày liên quan đến khách hàng.</li>
        <li>Báo xin đi muộn: trước 7h30 sáng hằng ngày. Báo xin nghỉ: trước 1 ngày.</li>
        <li>Nhân viên full-time: 26 ngày công/tháng; làm vượt chỉ tính tối đa 28 ngày công. Nghỉ quá 4 ngày/tháng phải có lý do chính đáng và được cấp trên phê duyệt.</li>
        <li>Nhân viên part-time: đăng ký 1 ca G1 hoặc G3, 4 tiếng/ngày; nghỉ 1 ngày/tuần, 4 ngày/tháng. Trường hợp phòng giao dịch thiếu người, trưởng phòng giao dịch có thể điều phối part-time làm thêm.</li>
      </ul><p className={styles.disclaimer}>Đây là chú thích quy định; hệ thống không tự duyệt công hoặc áp dụng giới hạn lương. Tổng công trên bảng chỉ tính ca đã lưu trong khoảng ngày đang hiển thị.</p></div>
    </div>
  </div></section>;
}
