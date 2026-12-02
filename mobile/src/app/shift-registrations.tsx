import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, usePreventRemove } from 'expo-router';
import { FlatList, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { REGISTRATION_SHIFTS, registrationDates, registrationMonthRange, registrationCredit, type RegistrationGrant, type RegistrationInput, type RegisteredStaff, type ShiftRegistration } from '../../../shared/mobile-shift-registration';
import { dutyToday, dutyWeekStart, dutyAddDays } from '../../../shared/mobile-duty-roster';
import { shiftCreditLabel } from '../../../shared/attendance-shifts';
import { useSession } from '@/providers/session';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useTheme } from '@/theme';
import { Button, Card, InlineError, StateView } from '@/components/ui';
import { ChoiceField, FormField } from '@/components/form-fields';
import { ConfirmEdit, EditorSheet } from '@/components/editor-sheet';
import { DateField } from '@/components/date-field';
import { FilteredListExport } from '@/components/filtered-list-export';
import { KeyboardFormScrollView } from '@/components/keyboard-form-scroll-view';

import { canLockShiftRegistration, canManageShiftRegistration } from '../../../shared/access-permissions';

const modeLabels: Record<'auto' | 'open' | 'locked', string> = {
  auto: 'Tự động theo lịch',
  open: 'Mở thủ công',
  locked: 'Khóa thủ công',
};
function grantState(grant: RegistrationGrant, now = Date.now()) {
  if (grant.used_at) return { label: 'Đã dùng', active: false };
  if (grant.revoked_at) return { label: 'Đã thu hồi', active: false };
  if (Date.parse(grant.expires_at) <= now) return { label: 'Hết hạn', active: false };
  return { label: 'Chưa dùng', active: true };
}

function Board() {
  const { api, session } = useSession(), theme = useTheme(), cache = useQueryClient(), running = useRef(false);
  const validInitialDate = initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate) ? initialDate : undefined;
  const [month, setMonth] = useState(() => (validInitialDate || dutyToday()).slice(0, 7)), [store, setStore] = useState('all'), [search, setSearch] = useState(initialStaff || ''), [day, setDay] = useState(() => validInitialDate || dutyToday());
  const [viewMode, setViewMode] = useState<'day' | 'matrix'>('day');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [range,setRange]=useState(()=>registrationMonthRange(month)),[from,setFrom]=useState(range.from),[to,setTo]=useState(range.to),[filterError,setFilterError]=useState('');
  const [pending, setPending] = useState<{ input: RegistrationInput; staff: RegisteredStaff } | null>(null), [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(false), [error, setError] = useState('');
  const [reason,setReason]=useState(''),[confirmedBy,setConfirmedBy]=useState(''),[channel,setChannel]=useState(''),[note,setNote]=useState('');
  const [grantTarget,setGrantTarget]=useState<{staff:RegisteredStaff;date:string;week:string}|null>(null);
  const [grantError,setGrantError]=useState('');
  const query = useQuery({ queryKey: ['shift-registrations', session!.user.id, range.from,range.to], queryFn: ({ signal }) => api!.registrationRange(range.from,range.to, signal), retry: false });
  usePreventRemove(busy, () => {});
  const dates = useMemo(() => registrationDates(range.from,range.to), [range.from, range.to]), data = query.data, selectedDay = dates.includes(day) ? day : dates[0];
  const canLock = canLockShiftRegistration({...session!.user,scope_all:session!.user.allStores});
  const writable = canManageShiftRegistration(session!.user), locked = busy || query.isFetching || query.isError || uncertain;
  const selectedWeek=dutyWeekStart(selectedDay);
  const weekMode=data?.week_states?.find(s=>s.week===selectedWeek)?.mode ?? 'auto';
  const weekLocked=data?.locked_weeks?.includes(selectedWeek) ?? false;
  async function toggleWeek(mode:'auto'|'open'|'locked') {
    if (!canLock || !data || locked || running.current || !reason.trim() || weekMode === mode) return;
    running.current=true; setBusy(true); setError('');
    try {
      await api!.setRegistrationWeekLock(selectedWeek,mode,reason);
      setReason('');
      await query.refetch();
      void cache.invalidateQueries({queryKey:['self-shift-registration']});
    } catch (cause) {
      setError(cause instanceof Error?cause.message:'Không đổi được trạng thái khóa tuần.');
      setUncertain(true);
    } finally { running.current=false; setBusy(false); }
  }
  async function grant() {
    if (!grantTarget || running.current) return;
    running.current=true;setBusy(true);setGrantError('');
    try {
      await api!.manageRegistrationGrant({action:'grant',staff_id:grantTarget.staff.id,week:grantTarget.week,work_date:grantTarget.date,confirmed_by:confirmedBy,channel,note});
      setGrantTarget(null);setConfirmedBy('');setChannel('');setNote('');setGrantError('');await query.refetch();
    } catch(cause) {setGrantError(cause instanceof Error?cause.message:'Không ghi nhận được xác nhận.');}
    finally {running.current=false;setBusy(false);}
  }
  async function revoke(id:string) {
    if(running.current)return;
    running.current=true;setBusy(true);setError('');
    try {await api!.manageRegistrationGrant({action:'revoke',id});await query.refetch();}
    catch(cause){setError((cause as Error).message);}
    finally{running.current=false;setBusy(false);}
  }
  const debouncedSearch = useDebouncedValue(search, 250);
  const staff = useMemo(() => {
    const normalize = (value: string) => value.toLocaleLowerCase('vi');
    const needle = normalize(debouncedSearch.trim());
    return data?.staff.filter(row => (store === 'all' || store === 'none' ? store === 'all' || !row.store_id : String(row.store_id) === store) && (!needle || normalize(`${row.name} ${row.position}`).includes(needle))) || [];
  }, [data?.staff, store, debouncedSearch]);
  const { byStaffDay, creditsByStaff } = useMemo(() => {
    const dateSet = new Set(dates);
    const cellMap = new Map<string, ShiftRegistration>();
    const creditMap = new Map<number, number>();
    for (const r of data?.registrations || []) {
      cellMap.set(`${r.staff_id}:${r.work_date}`, r);
      if (dateSet.has(r.work_date)) creditMap.set(r.staff_id, (creditMap.get(r.staff_id) || 0) + registrationCredit(r.shift_code));
    }
    return { byStaffDay: cellMap, creditsByStaff: creditMap };
  }, [data?.registrations, dates]);
  const shiftChoices = useMemo(() => [{ value: '', label: 'Chưa đăng ký' }, ...REGISTRATION_SHIFTS.map(s => ({ value: s.code, label: `${s.code} · ${s.name}${s.start ? ` (${s.start}–${s.end})` : ''} · ${shiftCreditLabel(s.credit)} công` }))], []);
  function chooseMonth(value:string){const next=registrationMonthRange(value);setMonth(value);setRange(next);setFrom(next.from);setTo(next.to);setFilterError('');setUncertain(false);setError('');}
  function moveMonth(delta: number) { const [year, value] = month.split('-').map(Number); const next = new Date(Date.UTC(year, value - 1 + delta, 1)).toISOString().slice(0, 7); if (next >= '2000-01' && next <= '2100-12') chooseMonth(next); }
  function applyRange(extend=false){try{registrationDates(from,to);const next=extend?{from:from<range.from?from:range.from,to:to>range.to?to:range.to}:{from,to};registrationDates(next.from,next.to);setRange(next);setFrom(next.from);setTo(next.to);setFilterError('');}catch(cause){setFilterError((cause as Error).message);}}
  async function reload() { if (running.current) return; const result = await query.refetch(); if (!result.isError) { setUncertain(false); setError(''); } }
  async function save() {
    if (!pending || running.current) return;
    running.current = true; setBusy(true); setError(''); const plan = pending; setPending(null);
    try {
      await api!.saveRegistration(plan.input); await query.refetch(); void cache.invalidateQueries({ queryKey: ['self-shift-registration'] });
    } catch (cause) { setError((cause as Error).message + ' Làm mới bảng để đối chiếu trước khi đăng ký tiếp.'); setUncertain(true); }
    finally { running.current = false; setBusy(false); }
  }
  return <SafeAreaView edges={['bottom', 'left', 'right']} style={{ flex: 1 }}><FlatList data={staff} keyExtractor={person => String(person.id)} initialNumToRender={10} maxToRenderPerBatch={10} windowSize={5} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, paddingBottom: 40, gap: 16, maxWidth: 760, width: '100%', alignSelf: 'center' }} refreshControl={<RefreshControl refreshing={query.isRefetching} tintColor={theme.primary} onRefresh={() => void reload()} />}
    ListHeaderComponent={<View style={{ gap: 14 }}>
      <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 26, fontWeight: '800' }}>Đăng ký ca</Text>
      <Text style={{ color: theme.muted, lineHeight: 22 }}>Bảng ca làm theo tháng, nhóm nhân viên theo cơ sở. Dùng chung dữ liệu nhân viên đăng ký trong tuần.</Text>
      <Text style={{ color: theme.text, fontSize: 20, fontWeight: '700' }}>Tháng đăng ký: {month.slice(5)}/{month.slice(0, 4)}</Text>
      <Button secondary label="Tháng trước" disabled={locked || month === '2000-01'} onPress={() => moveMonth(-1)} /><Button secondary label="Tháng sau" disabled={locked || month === '2100-12'} onPress={() => moveMonth(1)} /><Button secondary label="Đủ ngày trong tháng" disabled={busy} onPress={()=>chooseMonth(month)} /><Button secondary label="Tháng này" disabled={busy} onPress={() => { chooseMonth(dutyToday().slice(0, 7)); setDay(dutyToday()); }} />
      <DateField label="Từ ngày" value={from} onChange={setFrom} disabled={busy} /><DateField label="Đến ngày" value={to} onChange={setTo} disabled={busy} />
      <Button label="Áp dụng bộ lọc" disabled={busy} onPress={()=>applyRange()} /><Button secondary label="Thêm ngày theo bộ lọc" disabled={busy} onPress={()=>applyRange(true)} />
      <Text style={{color:theme.muted,lineHeight:22}}>Chỉ thêm cột hiển thị, không tự điền ca. Tối đa 93 ngày.</Text>{!!filterError&&<InlineError message={filterError}/>}
      <ChoiceField label="Ngày đăng ký" value={selectedDay} choices={dates.map(value => ({ value, label: value.split('-').reverse().join('/') }))} disabled={busy} onChange={setDay} />
      <ChoiceField label="Cơ sở" value={store} searchable choices={[{ value: 'all', label: 'Tất cả cơ sở' }, ...(data?.stores || []).map(s => ({ value: String(s.id), label: s.name })), { value: 'none', label: 'Chưa có cơ sở' }]} onChange={setStore} />
      <FormField label="Tìm nhân viên" placeholder="Họ tên, chức vụ…" value={search} onChangeText={setSearch} maxLength={120} />
      {data && <Text style={{color:theme.muted,lineHeight:22}}>Tuần {selectedWeek.split('-').reverse().join('/')} – {dutyAddDays(selectedWeek,6).split('-').reverse().join('/')}{weekLocked?' · Đã khóa':' · Đang mở'}</Text>}
      <Text style={{color:theme.muted,lineHeight:22}}>Tuần kế tiếp mở thứ Sáu 00:00, khóa Chủ nhật 00:00 (giờ Việt Nam). Sau khóa cần xác nhận quản lý từ group vận hành.</Text>
      {canLock && <Card style={{gap:10}}>
        <Text style={{color:theme.text,fontWeight:'700',lineHeight:22}}>Chế độ tuần: {modeLabels[weekMode]} · {weekLocked?'Đang khóa':'Đang mở'}</Text>
        <FormField label="Lý do mở/khóa thủ công hoặc trở lại tự động" value={reason} onChangeText={setReason} maxLength={2000} editable={!busy} />
        {(['open','locked','auto'] as const).map(targetMode => (
          <Button key={targetMode} secondary={weekMode !== targetMode} label={weekMode === targetMode ? `${modeLabels[targetMode]} (đang áp dụng)` : modeLabels[targetMode]} disabled={!data||locked||!reason.trim()||weekMode === targetMode} onPress={()=>void toggleWeek(targetMode)} />
        ))}
      </Card>}
      {writable && data?.grants?.filter(g=>g.week===selectedWeek).map(g => {
        const status = grantState(g);
        const staffName = data.staff.find(p=>p.id===g.staff_id)?.name ?? g.staff_id;
        const storeName = data.stores.find(s=>s.id===g.store_id)?.name ?? `Cơ sở #${g.store_id}`;
        return <Card key={g.id} style={{gap:6}}>
          <Text style={{color:theme.text,fontWeight:'600',lineHeight:22}}>#{g.id} · {staffName} ({storeName}) · {g.work_date?g.work_date.split('-').reverse().join('/'):g.week.split('-').reverse().join('/')} · {status.label}</Text>
          <Text style={{color:theme.muted,lineHeight:21}}>{g.confirmed_by} · {g.channel} · {g.note} · Hạn {new Date(g.expires_at).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'})}</Text>
          {status.active && <Button secondary label="Thu hồi" disabled={locked} onPress={()=>void revoke(g.id)}/>}
        </Card>;
      })}
      {writable && <FilteredListExport kind="shift-registrations" filters={new URLSearchParams({from:range.from,to:range.to,store,search}).toString()} disabled={locked||!staff.length} />}
      <Button secondary label="Làm mới bảng" loading={query.isFetching} disabled={busy} onPress={() => void reload()} />
      {!!error && <InlineError message={error} />}
    </View>}
    renderItem={({ item: person }) => {
      const row = byStaffDay.get(`${person.id}:${selectedDay}`);
      const needsGrant=weekLocked&&!data?.grants?.some(g=>g.staff_id===person.id&&g.store_id===person.store_id&&g.week===selectedWeek&&(!g.work_date||g.work_date===selectedDay)&&grantState(g).active);
      return <Card style={{ gap: 12 }}><Text style={{ color: theme.text, fontSize: 19, fontWeight: '700' }}>{person.name}</Text><Text style={{ color: theme.muted }}>{person.position} · {person.store_name}</Text>
        <Text style={{ color: theme.text }}>Tổng công đăng ký trong khoảng ngày: {shiftCreditLabel(creditsByStaff.get(person.id) || 0)} công</Text>
        <ChoiceField label={`Ca của ${person.name} ngày ${selectedDay.split('-').reverse().join('/')}`} value={row?.shift_code || ''} searchable disabled={!writable || locked || !person.store_id || person.status !== 'active'||needsGrant} choices={shiftChoices} onChange={code => { if (code !== (row?.shift_code || '') && person.store_id) setPending({ staff: person, input: { staff_id: person.id, store_id: person.store_id, work_date: selectedDay, shift_code: code || null, revision: row?.revision || null } }); }} />
        {writable&&weekLocked&&!needsGrant&&person.store_id&&person.status==='active'&&<Text style={{color:theme.success,lineHeight:20}}>Đã có xác nhận quản lý cho ngày này — chọn ca để dùng một lần.</Text>}
        {writable&&needsGrant&&person.store_id&&person.status==='active'&&<Button secondary label="Ghi nhận xác nhận quản lý" disabled={locked} onPress={()=>{setGrantError('');setConfirmedBy('');setChannel('');setNote('');setGrantTarget({staff:person,date:selectedDay,week:selectedWeek});}}/>}
        {!person.store_id && <Text style={{ color: theme.muted }}>Cần gán cơ sở trong hồ sơ nhân viên trước khi đăng ký.</Text>}
      </Card>;
    }}
    ListEmptyComponent={query.isPending ? <SkeletonList count={4} lines={3} /> : query.isError ? <StateView title="Chưa tải được đăng ký ca" message={query.error.message} retry={() => void reload()} /> : <StateView title="Chưa có nhân sự phù hợp." />}
    ListFooterComponent={<Card style={{gap:12}}>
      <Text accessibilityRole="header" style={{color:theme.text,fontSize:20,fontWeight:'700'}}>Ký hiệu ca làm việc</Text>
      {REGISTRATION_SHIFTS.map(shift=><Text key={shift.code} style={{color:theme.text,lineHeight:23}}>{shift.code} · {shift.name}{shift.start?`: ${shift.start}–${shift.end}`:''}{shift.code==='G1+G3'?' (nghỉ giữa 12:00–17:00)':''} · {shiftCreditLabel(shift.credit)} công</Text>)}
      <Text accessibilityRole="header" style={{color:theme.text,fontSize:20,fontWeight:'700'}}>Chú thích &amp; quy định đăng ký ca</Text>
      {[
        'Mỗi phòng giao dịch sắp xếp 2 nhân sự trong 1 ca làm việc.',
        'Thời gian làm việc cố định: 8 tiếng/1 ca – 4 tiếng/nửa ca.',
        'Sáng: 8h–12h · Chiều: 13h–17h · Tối: 17h–21h.',
        'Nhân sự tự sắp xếp thời gian ăn uống để đảm bảo công việc trực tại văn phòng.',
        'Ưu tiên nghỉ từ thứ Hai đến thứ Năm; nghỉ 1 ngày/tuần, không nghỉ dồn và không nghỉ cuối tuần để đảm bảo phù hợp với công việc.',
        'Thời gian làm việc có thể linh hoạt đến khi kết thúc sự vụ, xử lý các vấn đề hằng ngày liên quan đến khách hàng.',
        'Báo xin đi muộn: trước 7h30 sáng hằng ngày. Báo xin nghỉ: trước 1 ngày.',
        'Nhân viên full-time: 26 ngày công/tháng; làm vượt chỉ tính tối đa 28 ngày công. Nghỉ quá 4 ngày/tháng phải có lý do chính đáng và được cấp trên phê duyệt.',
        'Nhân viên part-time: đăng ký 1 ca G1 hoặc G3, 4 tiếng/ngày; nghỉ 1 ngày/tuần, 4 ngày/tháng. Trường hợp phòng giao dịch thiếu người, trưởng phòng giao dịch có thể điều phối part-time làm thêm.',
        'Đây là chú thích quy định; hệ thống không tự duyệt công hoặc áp dụng giới hạn lương. Tổng công trên bảng chỉ tính ca đã lưu trong khoảng ngày đang hiển thị.',
      ].map(text=><Text key={text} style={{color:theme.muted,lineHeight:23}}>{text}</Text>)}
    </Card>}
  />{pending && <ConfirmEdit title="Lưu đăng ký ca?" message={`${pending.staff.name} · ${pending.input.work_date.split('-').reverse().join('/')}\n${pending.input.shift_code || 'Chưa đăng ký'}`} confirmLabel="Lưu đăng ký ca" onCancel={() => setPending(null)} onConfirm={() => void save()} />}
    {grantTarget && <EditorSheet title="Ghi nhận xác nhận quản lý" onClose={() => { if (!busy) { setGrantTarget(null); setGrantError(''); } }}>
      <KeyboardFormScrollView contentContainerStyle={{ padding: 20, paddingBottom: 40, gap: 16 }}>
        <Text style={{ color: theme.text, fontSize: 17, fontWeight: '700' }}>{grantTarget.staff.name} · {grantTarget.staff.store_name}</Text>
        <Text style={{ color: theme.muted, lineHeight: 22 }}>Ngày áp dụng: {grantTarget.date.split('-').reverse().join('/')} (tuần {grantTarget.week.split('-').reverse().join('/')}) · Dùng một lần cho ô ca này, hết hạn sau 24 giờ. Hệ thống không tự đọc tin nhắn group.</Text>
        <FormField label="Tên quản lý xác nhận" value={confirmedBy} onChangeText={setConfirmedBy} maxLength={200} editable={!busy} />
        <FormField label="Group/kênh vận hành" value={channel} onChangeText={setChannel} maxLength={200} editable={!busy} />
        <FormField label="Nội dung xác nhận / ghi chú" value={note} onChangeText={setNote} maxLength={2000} editable={!busy} multiline />
        {!!grantError && <InlineError message={grantError} />}
        <Button label="Ghi nhận xác nhận" loading={busy} disabled={locked || !confirmedBy.trim() || !channel.trim() || !note.trim()} onPress={() => void grant()} />
        <Button secondary label="Hủy" disabled={busy} onPress={() => { setGrantTarget(null); setGrantError(''); }} />
      </KeyboardFormScrollView>
    </EditorSheet>}</SafeAreaView>;
}
export default function Route() {
  const { api, session } = useSession();
  const { date, staff } = useLocalSearchParams<{ date?: string; staff?: string }>();
  return !api || !session || !session.user.permissions.includes('hr.read')
    ? <StateView title="Không có quyền xem đăng ký ca" />
    : <Board key={`${api.origin}:${session.token}:${session.user.permissions.join(',')}:${date || ''}:${staff || ''}`} initialDate={typeof date === 'string' ? date : undefined} initialStaff={typeof staff === 'string' ? staff : undefined} />;
}
