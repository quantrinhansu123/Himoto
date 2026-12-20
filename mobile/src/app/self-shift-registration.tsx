import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, usePreventRemove } from 'expo-router';
import { Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { REGISTRATION_SHIFTS, registrationCredit, type SelfRegistrationWeek } from '../../../shared/mobile-shift-registration';
import { dutyAddDays, dutyToday, dutyWeekStart } from '../../../shared/mobile-duty-roster';
import { shiftCreditLabel } from '../../../shared/attendance-shifts';
import { useSession } from '@/providers/session';
import { isDefiniteClientRejection } from '@/lib/write-error';
import { haptics } from '@/lib/haptics';
import { useTheme } from '@/theme';
import { Button, Card, InlineError, StateView } from '@/components/ui';
import { ChoiceField, FormField } from '@/components/form-fields';
import { ConfirmEdit } from '@/components/editor-sheet';
import { KeyboardFormScrollView } from '@/components/keyboard-form-scroll-view';
import { toast } from '@/components/toast';

const labelDate = (date: string) => date.split('-').reverse().join('/');
const weekdayName = (iso: string) => {
  const d = new Date(`${iso}T12:00:00+07:00`);
  return ['Chủ nhật', 'Thứ hai', 'Thứ ba', 'Thứ tư', 'Thứ năm', 'Thứ sáu', 'Thứ bảy'][d.getUTCDay()] || '';
};
function WeekForm({ initial, moveWeek }: { initial: SelfRegistrationWeek; moveWeek: (week: string) => void }) {
  const { api, session } = useSession(), cache = useQueryClient(), theme = useTheme(), running = useRef(false);
  const [data, setData] = useState(initial), [draft, setDraft] = useState(() => Object.fromEntries(initial.dates.map(date => [date, initial.registrations.find(row => row.work_date === date)?.shift_code || ''])));
  const [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState(''), [confirm, setConfirm] = useState(false), [exit, setExit] = useState<(() => void) | null>(null), [leaving, setLeaving] = useState(false), [reason, setReason] = useState('');
  const changed = data.dates.filter(date => date >= data.today && (draft[date] || '') !== (data.registrations.find(row => row.work_date === date)?.shift_code || ''));
  const requesting = data.locked || changed.some(date => data.registrations.some(row => row.work_date === date && row.shift_code != null));
  const prevent = usePreventRemove(!leaving && (busy || changed.length > 0), ({ repeat }) => { if (!running.current) setExit(() => repeat); });
  function apply(value: SelfRegistrationWeek) { setData(value); setDraft(Object.fromEntries(value.dates.map(date => [date, value.registrations.find(row => row.work_date === date)?.shift_code || '']))); }
  async function save() {
    if (running.current || !changed.length || (requesting && !reason.trim())) return;
    haptics.light();
    running.current = true; setBusy(true); setConfirm(false); setError(''); setMessage('');
    try {
      if (requesting) {
        for (const date of changed) await api!.createShiftChangeRequest({ work_date: date, shift_code: draft[date] || null, reason: reason.trim() });
        haptics.success(); setReason(''); apply(data); void cache.invalidateQueries({ queryKey: ['shift-change-requests'] });
        toast.success('Đã gửi yêu cầu đổi ca.'); setMessage('Đã gửi yêu cầu đổi ca, chờ trưởng phòng giao dịch hoặc HCNS duyệt.');
        return;
      }
      const result = await api!.saveSelfRegistration({ week: data.week, days: changed.map(date => ({ work_date: date, shift_code: draft[date] || null, revision: data.registrations.find(row => row.work_date === date)?.revision || null })) });
      apply(result); cache.setQueryData(['self-shift-registration', session!.user.id, data.week], result); void cache.invalidateQueries({ queryKey: ['shift-registrations'] });
      haptics.success();
      toast.success('Đã lưu đăng ký ca.');
      setMessage('Đã lưu đăng ký ca.');
    } catch (cause) {
      haptics.error();
      if (!isDefiniteClientRejection(cause)) {
        setError((cause as Error).message + ' Tải lại để đối chiếu trước khi lưu tiếp.');
        setUncertain(true);
      } else {
        setError((cause as Error).message);
      }
    }
    finally { running.current = false; setBusy(false); }
  }
  async function reload() {
    if (running.current) return; running.current = true; setBusy(true); setError('');
    try { const result = await api!.selfRegistration(data.week); apply(result); setUncertain(false); setMessage('Đã tải lại đăng ký ca.'); } catch (cause) { setError((cause as Error).message); } finally { running.current = false; setBusy(false); }
  }
  return <KeyboardFormScrollView contentContainerStyle={{ padding: 18, paddingBottom: 40, gap: 14, maxWidth: 760, width: '100%', alignSelf: 'center' }}>
    <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 22, fontWeight: '800' }}>Đăng ký ca làm việc</Text>
    <Text style={{ color: theme.text, fontWeight: '600' }}>{data.staff.name} · {data.staff.store_name}</Text>
    <Text style={{ color: theme.muted }}>Tuần {labelDate(data.week)} – {labelDate(data.dates[6])}</Text>
    {session && session.user.permissions.includes('hr.read') && (
      <Button size="sm" secondary label="Xem lịch trực chung" onPress={() => router.push('/duty-roster')} />
    )}
    <View style={{ flexDirection: 'row', gap: 8 }}>
      <View style={{ flex: 1 }}><Button size="sm" secondary label="Tuần trước" disabled={busy || changed.length > 0 || data.week <= dutyWeekStart(data.today)} onPress={() => moveWeek(dutyAddDays(data.week, -7))} /></View>
      <View style={{ flex: 1 }}><Button size="sm" secondary label="Tuần sau" disabled={busy || changed.length > 0 || dutyAddDays(data.week, 7) > '2100-12-25'} onPress={() => moveWeek(dutyAddDays(data.week, 7))} /></View>
    </View>
    <Text style={{ color: theme.muted, lineHeight: 20, fontSize: 13 }}>Tuần kế tiếp tự mở thứ Sáu 00:00 và khóa thứ Hai 00:00, giờ Việt Nam. HCNS có thể mở/khóa thủ công.</Text>
    {requesting && <Text style={{ color: theme.warning, lineHeight: 21, fontWeight: '600' }}>{data.locked ? 'Tuần này đã khóa đăng ký trực tiếp. Chọn ca mới và gửi yêu cầu đổi ca kèm lý do; trưởng phòng giao dịch hoặc HCNS sẽ phê duyệt trước khi ca thay đổi.' : 'Nhập lý do giải trình. Ca chỉ thay đổi sau khi trưởng phòng giao dịch hoặc HCNS duyệt yêu cầu.'}</Text>}
    {data.dates.map(date => <Card key={date} style={{ gap: 8 }}><ChoiceField label={`${weekdayName(date)} · ${labelDate(date)}${date < data.today ? ' · Đã qua' : date === data.today ? ' · Hôm nay' : ''}`} value={draft[date] || ''} searchable disabled={busy || uncertain || date < data.today} choices={[{ value: '', label: 'Chưa đăng ký' }, ...REGISTRATION_SHIFTS.map(shift => ({ value: shift.code, label: `${shift.code} · ${shift.name}${shift.start ? ` (${shift.start}–${shift.end}${shift.code === 'G1+G3' ? ', nghỉ 12:00–17:00' : ''})` : ''} · ${shiftCreditLabel(shift.credit)} công` }))]} onChange={value => { setDraft(current => ({ ...current, [date]: value })); setMessage(''); }} /></Card>)}
    <Text style={{ color: theme.text, fontWeight: '700' }}>Tổng công đăng ký dự kiến: {shiftCreditLabel(data.dates.reduce((sum, date) => sum + registrationCredit(draft[date]), 0))} công</Text>
    <Text style={{ color: theme.muted, lineHeight: 20, fontSize: 13 }}>Chỉ đăng ký ca của chính bạn tại cơ sở trong hồ sơ. Ngày đã qua không thể sửa. Ca đăng ký được hiển thị trên bảng tháng của quản lý, chưa thay thế lịch trực và công chấm thực tế.</Text>
    {!!error && <InlineError message={error} />}{!!message && <Text accessibilityLiveRegion="polite" style={{ color: theme.success, fontWeight: '600' }}>{message}</Text>}
    {requesting && <FormField label="Lý do đổi ca" value={reason} onChangeText={setReason} maxLength={1000} editable={!busy} multiline />}
    <Button label={requesting ? 'Gửi yêu cầu đổi ca' : 'Lưu đăng ký ca'} loading={busy} disabled={uncertain || !changed.length || (requesting && !reason.trim())} onPress={() => setConfirm(true)} />
    <Button secondary label="Yêu cầu đổi ca của tôi" disabled={busy} onPress={() => router.push('/shift-change-requests')} />
    {!!changed.length && <Button secondary label="Bỏ thay đổi" disabled={busy} onPress={() => apply(data)} />}
    {uncertain && <Button secondary label="Tải lại để đối chiếu" loading={busy} onPress={() => void reload()} />}
    {confirm && <ConfirmEdit title={requesting ? 'Gửi yêu cầu đổi ca?' : 'Lưu đăng ký ca?'} message={`${data.staff.name} · ${changed.length} ngày thay đổi. Kiểm tra ca đã chọn trước khi xác nhận.`} confirmLabel={requesting ? 'Gửi yêu cầu' : 'Lưu đăng ký ca'} onCancel={() => setConfirm(false)} onConfirm={() => void save()} />}
    {exit && <ConfirmEdit title="Bỏ thay đổi đăng ký ca?" message="Các ngày thay đổi chưa được lưu." confirmLabel="Bỏ thay đổi" onCancel={() => setExit(null)} onConfirm={() => { const repeat = exit; setExit(null); setLeaving(true); prevent(); repeat(); }} />}
  </KeyboardFormScrollView>;
}
export default function Route() {
  const { api, session } = useSession(), theme = useTheme(), [week, setWeek] = useState(() => dutyAddDays(dutyWeekStart(dutyToday()),7));
  const query = useQuery({ queryKey: ['self-shift-registration', session?.user.id, week], queryFn: ({ signal }) => api!.selfRegistration(week, signal), enabled: !!api && !!session, retry: false, refetchOnReconnect: false, refetchOnWindowFocus: false });
  return <SafeAreaView edges={['bottom', 'left', 'right']} style={{ flex: 1, backgroundColor: theme.background }}>
    {query.isPending ? <StateView title="Đang tải đăng ký ca…" loading /> : query.isError ? <StateView title="Chưa mở được đăng ký ca" message={query.error.message} retry={() => void query.refetch()} /> : <WeekForm key={`${api!.origin}:${session!.token}:${week}`} initial={query.data} moveWeek={setWeek} />}
  </SafeAreaView>;
}
