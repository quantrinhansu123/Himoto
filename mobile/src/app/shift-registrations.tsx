import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams, usePreventRemove } from 'expo-router';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, RefreshControl, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ChevronLeft, ChevronRight, Lock, Search, SlidersHorizontal, Unlock, X } from 'lucide-react-native';
import { REGISTRATION_SHIFTS, filterRegistrationStaff, registrationDates, registrationMonthRange, registrationCredit, type RegistrationInput, type RegisteredStaff, type ShiftRegistration } from '../../../shared/mobile-shift-registration';
import { dutyToday, dutyWeekStart, dutyAddDays } from '../../../shared/mobile-duty-roster';
import { shiftCreditLabel } from '../../../shared/attendance-shifts';
import { useSession } from '@/providers/session';
import { haptics } from '@/lib/haptics';
import { isDefiniteClientRejection } from '@/lib/write-error';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { useTheme } from '@/theme';
import { Button, Card, InfoBanner, InlineError, SkeletonList, StateView, StatusBadge } from '@/components/ui';
import { CheckboxField, ChoiceField, FormField } from '@/components/form-fields';
import { toast } from '@/components/toast';
import { DateField } from '@/components/date-field';
import { FilteredListExport } from '@/components/filtered-list-export';

import { canLockShiftRegistration, canManageShiftRegistration } from '../../../shared/access-permissions';

const modeLabels: Record<'auto' | 'open' | 'locked', string> = {
  auto: 'Tự động theo lịch',
  open: 'Mở thủ công',
  locked: 'Khóa thủ công',
};

function Board({ initialDate, initialStaff }: { initialDate?: string; initialStaff?: string }) {
  const { api, session } = useSession(), theme = useTheme(), cache = useQueryClient(), running = useRef(false);
  const startDay = initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate) ? initialDate : dutyToday();
  const [month, setMonth] = useState(() => startDay.slice(0, 7)), [search, setSearch] = useState(() => canManageShiftRegistration(session!.user) ? initialStaff ?? '' : ''), [day, setDay] = useState(startDay);
  const [stores, setStores] = useState<string[]>([]);
  const [staffId, setStaffId] = useState('');
  const [range,setRange]=useState(()=>registrationMonthRange(startDay.slice(0, 7))),[from,setFrom]=useState(range.from),[to,setTo]=useState(range.to),[filterError,setFilterError]=useState('');
  const [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [reason,setReason]=useState('');
  const [lockWeekOverride, setLockWeekOverride] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [lockOpen, setLockOpen] = useState(false);
  const query = useQuery({ queryKey: ['shift-registrations', session!.user.id, range.from,range.to], queryFn: ({ signal }) => api!.registrationRange(range.from,range.to, signal), retry: false });
  usePreventRemove(busy, () => {});
  const dates = useMemo(() => registrationDates(range.from,range.to), [range.from, range.to]), data = query.data, selectedDay = dates.includes(day) ? day : dates[0];
  const weekOptions = useMemo(() => [...new Set(dates.map(d => dutyWeekStart(d)))], [dates]);
  const canLock = canLockShiftRegistration({...session!.user,scope_all:session!.user.allStores});
  const writable = canManageShiftRegistration(session!.user), locked = busy || query.isFetching || query.isError || uncertain;
  const selectedWeek=dutyWeekStart(selectedDay);
  const lockWeek = weekOptions.includes(lockWeekOverride) ? lockWeekOverride : selectedWeek;
  const weekMode=data?.week_states?.find(s=>s.week===lockWeek)?.mode ?? 'auto';
  const weekLocked=data?.locked_weeks?.includes(selectedWeek) ?? false;
  async function toggleWeek(mode:'auto'|'open'|'locked') {
    if (!canLock || !data || locked || running.current || !reason.trim() || weekMode === mode) return;
    running.current=true; setBusy(true); setError(''); setNotice('');
    try {
      await api!.setRegistrationWeekLock(lockWeek,mode,reason);
      setReason('');
      await query.refetch();
      void cache.invalidateQueries({queryKey:['self-shift-registration']});
      setNotice(`Đã chuyển tuần ${lockWeek.split('-').reverse().join('/')} sang trạng thái ${modeLabels[mode]}.`);
    } catch (cause) {
      const definite = isDefiniteClientRejection(cause);
      setError(cause instanceof Error ? cause.message : 'Không đổi được trạng thái khóa tuần.');
      if (!definite) setUncertain(true);
    } finally { running.current=false; setBusy(false); }
  }
  const debouncedSearch = useDebouncedValue(search, 250);
  const staffOptions = useMemo(() => filterRegistrationStaff(data?.staff ?? [], stores), [data?.staff, stores]);
  const staff = useMemo(() => filterRegistrationStaff(staffOptions, [], staffId, debouncedSearch), [staffOptions, staffId, debouncedSearch]);
  function changeStores(next: string[]) {
    if (staffId && !filterRegistrationStaff(data?.staff ?? [], next, staffId).length) setStaffId('');
    setStores(next);
  }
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
  async function save(plan: { staff: RegisteredStaff; input: RegistrationInput }) {
    if (running.current) return;
    running.current = true; setBusy(true); setError(''); setNotice('');
    try {
      await api!.saveRegistration(plan.input); await query.refetch(); void cache.invalidateQueries({ queryKey: ['self-shift-registration'] });
      const msg = `Đã lưu ca ${plan.input.shift_code || 'Chưa đăng ký'} cho ${plan.staff.name} (${plan.input.work_date.split('-').reverse().join('/')}).`;
      setNotice(msg);
      haptics.success();
      toast.success(msg);
    } catch (cause) {
      if (!isDefiniteClientRejection(cause)) {
        setError((cause as Error).message + ' Làm mới bảng để đối chiếu trước khi đăng ký tiếp.');
        setUncertain(true);
      } else {
        setError((cause as Error).message);
      }
    }
    finally { running.current = false; setBusy(false); }
  }
  const currentMonthRange = registrationMonthRange(month);
  const customRangeActive = range.from !== currentMonthRange.from || range.to !== currentMonthRange.to;
  const activeFilterCount = Number(stores.length > 0) + Number(Boolean(staffId)) + Number(customRangeActive);
  const selectedDayIndex = Math.max(0, dates.indexOf(selectedDay));
  const stepDay = (delta: -1 | 1) => {
    const nextIndex = selectedDayIndex + delta;
    if (nextIndex >= 0 && nextIndex < dates.length) setDay(dates[nextIndex]);
  };
  const weekdayLabel = (iso: string) => {
    const d = new Date(`${iso}T12:00:00+07:00`);
    return ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'][d.getUTCDay()] || '';
  };
  const storeOptions = [
    ...(data?.stores ?? []).map(store => ({ value: String(store.id), label: store.name })),
    ...(data?.staff.some(person => person.store_id === null) ? [{ value: 'none', label: 'Chưa có cơ sở' }] : []),
  ];
  const activeStoreName = stores.length > 1 ? `${stores.length} cơ sở đã chọn`
    : stores.length ? storeOptions.find(store => store.value === stores[0])?.label ?? 'Cơ sở đã chọn' : 'Tất cả cơ sở';
  const exportFilters = new URLSearchParams({ from: range.from, to: range.to, search: debouncedSearch });
  for (const store of stores) exportFilters.append('store', store);
  if (staffId) exportFilters.set('staff', staffId);

  const pullRefresh = usePullToRefresh(() => reload());
  return <SafeAreaView edges={['bottom', 'left', 'right']} style={{ flex: 1, backgroundColor: theme.background }}><KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}><FlatList data={staff} keyExtractor={person => String(person.id)} initialNumToRender={10} maxToRenderPerBatch={10} windowSize={5} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 36, gap: 11, maxWidth: 760, width: '100%', alignSelf: 'center' }} refreshControl={<RefreshControl {...pullRefresh} tintColor={theme.primary} colors={[theme.primary]} />}
    ListHeaderComponent={<View style={{ gap: 10 }}>
      {/* Compact Month Stepper Bar */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border, borderRadius: 11, padding: 6 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Tháng trước"
          disabled={locked || month === '2000-01'}
          onPress={() => moveMonth(-1)}
          style={{ minWidth: 38, minHeight: 36, borderRadius: 8, backgroundColor: theme.background, borderWidth: 1, borderColor: theme.border, alignItems: 'center', justifyContent: 'center', opacity: locked || month === '2000-01' ? 0.45 : 1 }}
        >
          <ChevronLeft size={18} color={theme.text} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={() => { chooseMonth(dutyToday().slice(0, 7)); setDay(dutyToday()); }}
          style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 2 }}
        >
          <Text style={{ color: theme.text, fontSize: 15, fontWeight: '800' }}>Tháng {month.slice(5)}/{month.slice(0, 4)}</Text>
          <Text style={{ color: theme.primary, fontSize: 11.5, fontWeight: '600' }}>Chạm để về tháng này</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Tháng sau"
          disabled={locked || month === '2100-12'}
          onPress={() => moveMonth(1)}
          style={{ minWidth: 38, minHeight: 36, borderRadius: 8, backgroundColor: theme.background, borderWidth: 1, borderColor: theme.border, alignItems: 'center', justifyContent: 'center', opacity: locked || month === '2100-12' ? 0.45 : 1 }}
        >
          <ChevronRight size={18} color={theme.text} />
        </Pressable>
      </View>

      {/* Compact Day Stepper + Week Status */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border, borderRadius: 11, padding: 6 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Ngày trước"
          disabled={busy || selectedDayIndex <= 0}
          onPress={() => stepDay(-1)}
          style={{ minWidth: 36, minHeight: 36, borderRadius: 8, backgroundColor: theme.background, borderWidth: 1, borderColor: theme.border, alignItems: 'center', justifyContent: 'center', opacity: busy || selectedDayIndex <= 0 ? 0.4 : 1 }}
        >
          <ChevronLeft size={17} color={theme.text} />
        </Pressable>
        <View style={{ flex: 1, alignItems: 'center', gap: 2 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: 6 }}>
            <Text style={{ color: theme.text, fontSize: 14, fontWeight: '700', flexShrink: 1 }}>
              {weekdayLabel(selectedDay)} · {selectedDay.split('-').reverse().join('/')}
            </Text>
            {data && (
              <StatusBadge status={weekLocked ? 'warning' : 'active'} label={weekLocked ? 'Đã khóa' : 'Đang mở'} />
            )}
          </View>
          <Text style={{ color: theme.muted, fontSize: 11.5 }}>
            {staff.length} nhân sự · {activeStoreName}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Ngày sau"
          disabled={busy || selectedDayIndex >= dates.length - 1}
          onPress={() => stepDay(1)}
          style={{ minWidth: 36, minHeight: 36, borderRadius: 8, backgroundColor: theme.background, borderWidth: 1, borderColor: theme.border, alignItems: 'center', justifyContent: 'center', opacity: busy || selectedDayIndex >= dates.length - 1 ? 0.4 : 1 }}
        >
          <ChevronRight size={17} color={theme.text} />
        </Pressable>
      </View>

      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button size="sm" equalWidth secondary label="Đăng ký ca của tôi" disabled={busy} onPress={() => router.push('/self-shift-registration')} />
        <Button size="sm" equalWidth secondary label="Xem lịch trực chung" disabled={busy} onPress={() => router.push('/duty-roster')} />
      </View>

      {/* Search Bar + Filter Toggle + Lock Toggle */}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {writable ? (
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 10, borderColor: theme.controlBorder, backgroundColor: theme.surface, paddingHorizontal: 11, minHeight: 44 }}>
            <Search size={17} color={theme.muted} accessible={false} />
            <TextInput
              accessibilityLabel="Tìm nhân viên"
              placeholder="Tìm nhân viên, chức vụ…"
              placeholderTextColor={theme.muted}
              value={search}
              onChangeText={value => { setSearch(value); if (value) setStaffId(''); }}
              maxLength={120}
              autoCorrect={false}
              style={{ flex: 1, color: theme.text, fontSize: 14.5, paddingVertical: 8 }}
            />
            {!!search && <Pressable accessibilityRole="button" accessibilityLabel="Xóa tìm kiếm" onPress={() => setSearch('')} hitSlop={12} style={{ minWidth: 32, minHeight: 32, alignItems: "center", justifyContent: "center" }}><X size={17} color={theme.muted} /></Pressable>}
          </View>
        ) : <View style={{ flex: 1 }} />}
        {canLock && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Khóa hoặc mở tuần đăng ký"
            onPress={() => setLockOpen(v => !v)}
            style={{ minWidth: 44, minHeight: 44, paddingHorizontal: 11, borderRadius: 10, borderWidth: 1, borderColor: lockOpen || weekLocked ? theme.primary : theme.controlBorder, backgroundColor: lockOpen || weekLocked ? theme.tint : theme.surface, alignItems: 'center', justifyContent: 'center' }}
          >
            {weekLocked ? <Lock size={17} color={theme.primary} /> : <Unlock size={17} color={lockOpen ? theme.primary : theme.text} />}
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Bộ lọc ngày, cơ sở và xuất Excel"
          onPress={() => setFiltersOpen(v => !v)}
          style={{ minWidth: 44, minHeight: 44, paddingHorizontal: 11, borderRadius: 10, borderWidth: 1, borderColor: filtersOpen || activeFilterCount ? theme.primary : theme.controlBorder, backgroundColor: filtersOpen || activeFilterCount ? theme.tint : theme.surface, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 }}
        >
          <SlidersHorizontal size={17} color={filtersOpen || activeFilterCount ? theme.primary : theme.text} />
          {!!activeFilterCount && <Text style={{ color: theme.primary, fontSize: 12, fontWeight: '700' }}>{activeFilterCount}</Text>}
        </Pressable>
      </View>

      {/* Collapsible Filter Panel */}
      {filtersOpen && (
        <Card style={{ gap: 10, padding: 13 }}>
          <ChoiceField label="Chọn nhanh ngày đăng ký" value={selectedDay} choices={dates.map(value => ({ value, label: `${weekdayLabel(value)} · ${value.split('-').reverse().join('/')}` }))} disabled={busy} onChange={setDay} searchable />
          {writable && <>
            <Text style={{ color: theme.text, fontWeight: '700' }}>Cơ sở</Text>
            <CheckboxField label="Tất cả cơ sở" checked={!stores.length} disabled={locked} onChange={() => changeStores([])} />
            {storeOptions.map(store => <CheckboxField key={store.value} label={store.label} checked={stores.includes(store.value)} disabled={locked}
              onChange={checked => changeStores(checked ? [...stores, store.value] : stores.filter(id => id !== store.value))} />)}
            <ChoiceField label="Nhân viên" value={staffId} searchable disabled={locked}
              choices={[{ value: '', label: 'Tất cả nhân viên' }, ...staffOptions.map(person => ({ value: String(person.id), label: `${person.name} · ${person.store_name}` }))]}
              onChange={value => { setStaffId(value); setSearch(''); }} />
          </>}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}><DateField label="Từ ngày" value={from} onChange={setFrom} disabled={busy} /></View>
            <View style={{ flex: 1 }}><DateField label="Đến ngày" value={to} onChange={setTo} disabled={busy} /></View>
          </View>
          {!!filterError && <InlineError message={filterError} />}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button size="sm" equalWidth label="Áp dụng" disabled={busy} onPress={() => applyRange()} />
            <Button size="sm" equalWidth secondary label="Thêm ngày" disabled={busy} onPress={() => applyRange(true)} />
            <Button size="sm" equalWidth secondary label="Đủ tháng" disabled={busy} onPress={() => chooseMonth(month)} />
          </View>
          <Text style={{ color: theme.muted, fontSize: 12, lineHeight: 17 }}>
            Tuần {selectedWeek.split('-').reverse().join('/')} – {dutyAddDays(selectedWeek, 6).split('-').reverse().join('/')}. Tuần kế tiếp mở thứ Sáu 00:00, khóa thứ Hai 00:00 (giờ VN). Tối đa 93 ngày.
          </Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {writable && (
              <View style={{ flex: 1 }}>
                <FilteredListExport kind="shift-registrations" filters={exportFilters.toString()} disabled={locked || !staff.length} />
              </View>
            )}
            <Button size="sm" secondary label="Yêu cầu đổi ca" disabled={busy} onPress={() => router.push('/shift-change-requests')} />
            <Button size="sm" secondary label="Làm mới" loading={query.isFetching} disabled={busy} onPress={() => void reload()} />
          </View>
        </Card>
      )}

      {/* Collapsible Week Lock Panel (Manager/Admin) */}
      {canLock && lockOpen && (
        <Card style={{ gap: 10, padding: 13 }}>
          <Text style={{ color: theme.text, fontWeight: '800', fontSize: 14.5 }}>
            Khóa / mở tuần {lockWeek.split('-').reverse().join('/')} · {modeLabels[weekMode]}
          </Text>
          {weekOptions.length > 1 && (
            <ChoiceField
              label="Chọn tuần cần khóa / mở"
              value={lockWeek}
              disabled={busy}
              choices={weekOptions.map(w => ({ value: w, label: `Tuần ${w.split('-').reverse().join('/')} – ${dutyAddDays(w, 6).split('-').reverse().join('/')}` }))}
              onChange={setLockWeekOverride}
            />
          )}
          <FormField label="Lý do mở/khóa thủ công hoặc trở lại tự động" value={reason} onChangeText={setReason} maxLength={2000} editable={!busy} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {(['open', 'locked', 'auto'] as const).map(targetMode => (
              <Button key={targetMode} size="sm" secondary={weekMode !== targetMode} label={weekMode === targetMode ? `${modeLabels[targetMode]} ✓` : modeLabels[targetMode]} disabled={!data || locked || !reason.trim() || weekMode === targetMode} onPress={() => void toggleWeek(targetMode)} />
            ))}
          </View>
        </Card>
      )}

      {!!notice && <InfoBanner tone="success" message={notice} />}
      {!!error && (
        <View style={{ gap: 8 }}>
          <InlineError message={error} />
          {uncertain && <Button size="sm" secondary label="Tải lại để kiểm tra" loading={query.isFetching} disabled={busy} onPress={() => void reload()} />}
        </View>
      )}
    </View>}
    renderItem={({ item: person }) => {
      const row = byStaffDay.get(`${person.id}:${selectedDay}`);
      return <Card style={{ gap: 10, padding: 13 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: theme.text, fontSize: 16, fontWeight: '800' }}>{person.name}</Text>
            <Text style={{ color: theme.muted, fontSize: 12.5 }}>{person.position} · {person.store_name}</Text>
          </View>
          <StatusBadge status={row?.shift_code ? 'active' : 'pending'} label={`${shiftCreditLabel(creditsByStaff.get(person.id) || 0)} công`} />
        </View>
        <ChoiceField label={`Ca ngày ${selectedDay.split('-').reverse().join('/')}`} value={row?.shift_code || ''} searchable disabled={!writable || locked || !person.store_id || person.status !== 'active'} choices={shiftChoices} onChange={code => { if (code !== (row?.shift_code || '') && person.store_id) void save({ staff: person, input: { staff_id: person.id, store_id: person.store_id, work_date: selectedDay, shift_code: code || null, revision: row?.revision || null } }); }} />
        {!person.store_id && <Text style={{ color: theme.muted, fontSize: 12.5 }}>Cần gán cơ sở trong hồ sơ nhân viên trước khi đăng ký.</Text>}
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
  />
  </KeyboardAvoidingView></SafeAreaView>;
}
export default function Route() {
  const { api, session } = useSession();
  const params = useLocalSearchParams<{ date?: string; staff?: string }>();
  const dateParam = typeof params.date === 'string' ? params.date : undefined;
  const staffParam = typeof params.staff === 'string' ? params.staff : undefined;
  return !api || !session ? <StateView title="Không có quyền xem đăng ký ca" /> : <Board key={`${api.origin}:${session.token}:${session.user.permissions.join(',')}:${dateParam || ''}:${staffParam || ''}`} initialDate={dateParam} initialStaff={staffParam} />;
}
