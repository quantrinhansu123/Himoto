import { isContractCustomerPhoto, isContractDocumentPhoto, isContractVehiclePhoto } from '../../../shared/contract-photos';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, Text, View, type ScrollViewInstance } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, router, usePreventRemove } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react-native';
import type { MobileContractDraft, MobileDraftCustomer } from '@himoto/mobile-contract';
import type { MobileContractEditInput } from '../../../shared/mobile-contract-edit';
import { issuedContractStatuses } from '../../../shared/mobile-contract-edit';
import { addRentalDays, rentalDayCount } from '../../../shared/rental-time';
import { canAdjustIssuedRentalWindow } from '../../../shared/access-permissions';
import { useSession } from '@/providers/session';
import { dateTime, money, useTheme } from '@/theme';
import { useContractEditWrite } from '@/hooks/use-contract-edit-write';
import { addDraftVehicle, changeDraftTime, chooseDraftCustomer, chooseDraftType, draftSteps, emptyDraftVehicle, shiftDraftStartDate } from '@/lib/draft-form';
import { contextualStatusLabel } from '@/lib/catalogue-config';
import { Button, Card, InfoBanner, InlineError, KeyValueRow, SegmentedBar, StateView } from './ui';
import { ChoiceField, FormField } from './form-fields';
import { DateField } from './date-field';
import { RentalDateTime } from './rental-date-time';
import { ConfirmEdit, EditorSheet } from './editor-sheet';
import { KeyboardFormScrollView } from './keyboard-form-scroll-view';
import { PrintPaper } from './print-paper';
import { DraftCustomerPicker, DraftVehiclePicker } from './draft-pickers';
import { CustomerCreateSheet } from './customer-editor';
import { InlineRecordMedia } from './inline-record-media';
import {
  DraftFees,
  DraftParty,
  DraftPeople,
  DraftRepresentative,
  DraftRequirements,
  DraftSection,
  DraftSigning,
  DraftVehicleLines,
} from './draft-document-fields';

export function ContractEditEditor({ id, initialMode = 'full' }: { id: string; initialMode?: 'full' | 'profile' }) {
  const write = useContractEditWrite(id), theme = useTheme(), cache = useQueryClient();
  const [editMode, setEditMode] = useState<'full' | 'profile'>(initialMode);
  const [profileBusy, setProfileBusy] = useState(false);
  const [daysDraft, setDaysDraft] = useState<string | null>(null);
  const [input, setInput] = useState<MobileContractEditInput | null>(null);
  const [step, setStep] = useState(0), [confirm, setConfirm] = useState(false), [reload, setReload] = useState(false);
  const [customerPicker, setCustomerPicker] = useState(false), [vehiclePickerIndex, setVehiclePickerIndex] = useState<number | null>(null), [customerCreate, setCustomerCreate] = useState(false);
  const [pendingCustomer, setPendingCustomer] = useState<MobileDraftCustomer | null>(null), [localError, setLocalError] = useState('');
  const [exit, setExit] = useState<(() => void) | null>(null);
  const [printHtml, setPrintHtml] = useState(''), [previewBusy, setPreviewBusy] = useState(false);
  const { api, session } = useSession(), scroll = useRef<ScrollViewInstance>(null);

  useEffect(() => {
    if (write.key || write.error) {
      scroll.current?.scrollTo({ y: 0, animated: false });
      AccessibilityInfo.announceForAccessibility(write.error || 'Kiểm tra kết quả lần sửa hợp đồng.');
    }
  }, [write.key, write.error]);

  const profile = write.query.data?.profile, options = write.query.data?.options;
  const value = input || profile?.input, d = value?.draft;
  const dirty = !!input && JSON.stringify(input) !== JSON.stringify(profile?.input);
  const disablePrevention = usePreventRemove(write.busy || (dirty && !write.proof), ({ repeat }) => setExit(() => repeat));
  const editTime = canAdjustIssuedRentalWindow(session?.user);
  const staff = useQuery({
    queryKey: ['draft-staff', session?.user.id],
    queryFn: ({ signal }) => api!.draftStaff(signal),
    enabled: !!api && !!value && (step === 0 || step === 1),
    staleTime: 60000,
    gcTime: 60000,
  });
  const disabled = write.busy || profileBusy || !!write.key || !!pendingCustomer || customerCreate;

  async function previewPrint() {
    if (!api || !value || previewBusy) return;
    setPreviewBusy(true);
    setLocalError('');
    Keyboard.dismiss();
    try {
      const preview = await api.draftPrintPreview(value as any, undefined, id);
      setPrintHtml(preview.html);
    } catch (cause) {
      setLocalError((cause as Error).message);
    } finally {
      setPreviewBusy(false);
    }
  }

  async function saveProfileOnly(current: MobileContractEditInput) {
    if (!api || !profile || !profile.revision || profileBusy) return;
    setProfileBusy(true);
    setLocalError('');
    try {
      const dr = current.draft;
      await api.saveContractProfile(id, {
        revision: profile.revision,
        contract_number: dr.contract_number,
        notes: current.notes,
        status: current.status,
        profile: {
          customer: dr.customer,
          relatives: dr.relatives,
          staff_id: dr.staff_id,
          staff_name: dr.staff_name,
          signed_on: dr.signed_on,
          created_on: dr.created_on,
          authorization_date: dr.authorization_date,
          collateral_description: dr.collateral_description,
          customer_source: dr.customer_source,
          sales_staff_id: dr.sales_staff_id || '',
          sales_staff_name: dr.sales_staff_name || '',
          tls_staff_id: dr.tls_staff_id || '',
          ...(dr.ownership_term_months ? { ownership_term_months: dr.ownership_term_months } : {}),
          ...(dr.document_requirements ? { document_requirements: dr.document_requirements } : {}),
        },
      });
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['record'] }),
        cache.invalidateQueries({ queryKey: ['contract-detail'] }),
        cache.invalidateQueries({ queryKey: ['catalogue'] }),
      ]);
      disablePrevention();
      router.replace({ pathname: '/record/[kind]/[id]', params: { kind: 'contracts', id } });
    } catch (cause) {
      setLocalError((cause as Error).message);
    } finally {
      setProfileBusy(false);
    }
  }

  function change(next: MobileContractEditInput) { if (!disabled) { setInput(next); setLocalError(''); } }
  const set = <K extends keyof MobileContractDraft>(key: K, field: MobileContractDraft[K]) => {
    if (value) change({ ...value, draft: { ...value.draft, [key]: field } });
  };
  function jump(next: number) {
    Keyboard.dismiss();
    setStep(next);
    scroll.current?.scrollTo({ y: 0, animated: false });
    AccessibilityInfo.announceForAccessibility(`Bước ${next + 1}: ${draftSteps[next]}`);
  }

  const text = { color: theme.text, fontSize: 15, lineHeight: 22 }, muted = { color: theme.muted, fontSize: 13.5, lineHeight: 20 };
  const types = options?.types || [];
  const typeChoices = types.filter(t => t.active || t.id === d?.contract_type_id).map(t => ({ value: t.id, label: `${t.label}${t.active ? '' : ' (đã ẩn)'}` }));
  if (d?.contract_type_id && !typeChoices.some(t => t.value === d.contract_type_id)) {
    typeChoices.push({ value: d.contract_type_id, label: d.contract_type_name || `Loại đã lưu ${d.contract_type_id}` });
  }
  const stores = options ? [...options.stores] : [];
  if (d?.store_id && !stores.some(s => String(s.id) === d.store_id)) {
    stores.push({ id: Number(d.store_id), name: `Cơ sở đã lưu #${d.store_id}` });
  }
  const branchName = stores.find(s => String(s.id) === d?.store_id)?.name || '';
  const statusLocked = profile?.input.status === 'bad_debt' || Boolean(profile?.badDebtClosedAt);
  function validateContractNumber(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return 'Nhập số hợp đồng giấy.';
    if (/^(NHAP|EXCEL)-/i.test(trimmed)) return 'Số hợp đồng đã phát hành không được bắt đầu bằng NHAP- hoặc EXCEL-.';
    if (trimmed.length > 32) return 'Số hợp đồng tối đa 32 ký tự.';
    return '';
  }

  function requestSaveConfirm() {
    Keyboard.dismiss();
    if (!value) return;
    const numErr = validateContractNumber(value.draft.contract_number);
    const keepEmptyReservationCode = profile?.input.status === 'deposit_contract' && !value.draft.contract_number.trim();
    if (numErr && !keepEmptyReservationCode) {
      setLocalError(numErr);
      setStep(0);
      scroll.current?.scrollTo({ y: 0, animated: false });
      return;
    }
    setLocalError('');
    setConfirm(true);
  }

  const keepEmptyReservationCode = profile?.input.status === 'deposit_contract' && !d?.contract_number.trim();
  const contractNumberError = d && !keepEmptyReservationCode ? validateContractNumber(d.contract_number) : '';
  const resolvedRepName = d ? (d.staff_name || staff.data?.rows.find(r => String(r.id) === d.staff_id)?.name || '') : '';
  const statusChoices = [
    ...issuedContractStatuses.map(status => ({ value: status, label: contextualStatusLabel('contracts', status) || status })),
    ...(value && !issuedContractStatuses.includes(value.status as (typeof issuedContractStatuses)[number])
      ? [{ value: value.status, label: contextualStatusLabel('contracts', value.status) || value.status }]
      : []),
  ];
  const editErrors: Record<string, string> = contractNumberError ? { contract_number: contractNumberError } : {};
  const props = value ? { input: value, change, disabled, errors: editErrors } : null;

  const footer = value && !write.key ? (
    <View style={{ padding: 14, gap: 8, backgroundColor: theme.surface, borderTopWidth: 1, borderTopColor: theme.border }}>
      <View style={{ maxWidth: 724, width: '100%', alignSelf: 'center', gap: 8 }}>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {step > 0 && <Button size="sm" equalWidth secondary label="Quay lại" disabled={write.busy} onPress={() => jump(step - 1)} />}
          {step < 4 && <Button size="sm" equalWidth secondary label="Tiếp tục" disabled={write.busy} onPress={() => jump(step + 1)} />}
          <Button size="sm" equalWidth secondary label="Xem mẫu in" loading={previewBusy} disabled={disabled} onPress={() => { void previewPrint(); }} />
        </View>
        <Button
          label={editMode === 'profile' ? 'Lưu bổ sung hồ sơ (giữ tiền & kho)' : 'Lưu hợp đồng'}
          loading={write.busy || profileBusy}
          disabled={disabled || write.query.isError || write.query.isFetching}
          onPress={requestSaveConfirm}
        />
      </View>
    </View>
  ) : undefined;

  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
      <Stack.Screen options={{ title: profile ? `Sửa ${profile.code}` : 'Sửa hợp đồng đã phát hành' }} />
      {value && d && (
        <View style={{ backgroundColor: theme.surface, borderBottomWidth: 1, borderBottomColor: theme.border }}>
          <View style={{ maxWidth: 760, alignSelf: 'center', width: '100%', paddingHorizontal: 10, paddingVertical: 6, flexDirection: 'row', gap: 4 }}>
            {draftSteps.map((name, index) => (
              <Pressable
                key={name}
                accessibilityRole="button"
                accessibilityLabel={`Bước ${index + 1}: ${name}`}
                accessibilityState={{ selected: index === step, disabled: write.busy || profileBusy }}
                disabled={write.busy || profileBusy}
                onPress={() => jump(index)}
                style={{
                  flex: 1,
                  minHeight: 52,
                  paddingHorizontal: 4,
                  paddingVertical: 5,
                  gap: 3,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 10,
                  backgroundColor: index === step ? theme.tint : theme.surface,
                }}
              >
                <Text style={{ fontSize: 13.5, fontWeight: '800', color: index === step ? theme.primary : theme.muted }}>{index + 1}</Text>
                <Text style={{ fontSize: 11, fontWeight: '600', textAlign: 'center', color: index === step ? theme.primary : theme.muted }}>{name}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      )}
      <KeyboardFormScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, gap: 14, maxWidth: 760, width: '100%', alignSelf: 'center', paddingBottom: 24 }}
        footer={footer}
      >
        <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: '800' }}>
          {editMode === 'profile' ? 'Sửa thông tin khách / hồ sơ' : 'Sửa đầy đủ hợp đồng'}
        </Text>
        {!!(write.error || write.query.error || localError) && (
          <InlineError message={localError || write.error || write.query.error?.message || 'Chưa tải được hợp đồng.'} />
        )}
        {!!write.notice && <Text accessibilityLiveRegion="polite" style={text}>{write.notice}</Text>}
        {write.query.isPending && <StateView title="Đang tải hồ sơ và kiểm tra lần sửa trước" loading />}
        {write.query.isError && <Button secondary label="Tải lại hồ sơ" disabled={write.busy} onPress={() => void write.query.refetch()} />}
        {write.key && (
          <Card style={{ gap: 14 }}>
            <Text accessibilityRole="header" style={{ ...text, fontSize: 19, fontWeight: '700' }}>
              {write.proof ? 'Đã ghi nhận lần sửa hợp đồng' : 'Cần đối chiếu lần sửa trước'}
            </Text>
            <Text selectable style={muted}>Mã lần sửa: {write.key}</Text>
            {write.proof ? (
              <>
                <Text style={text}>Hợp đồng #{write.proof.receipt.id} · phiên bản ghi nhận {write.proof.receipt.revision}.</Text>
                <Text style={muted}>Hồ sơ có thể đã được sửa tiếp trên web. Mở hồ sơ để xem trạng thái hiện tại.</Text>
                <Button label="Đã kiểm tra, mở hợp đồng" loading={write.busy} onPress={() => void write.acknowledge(disablePrevention)} />
                <Button secondary label="Gửi Telegram hợp đồng" loading={write.busy} onPress={() => void write.acknowledge(disablePrevention, () => router.replace({ pathname: '/contract-telegram/[id]', params: { id } }))} />
              </>
            ) : (
              <>
                <Text style={text}>Nếu đã ghi, mở kết quả gốc. Nếu chưa ghi, khóa mã cũ trước khi cho lưu lại.</Text>
                <Button label="Đối chiếu lần sửa trước" loading={write.busy} onPress={() => void write.resolve()} />
              </>
            )}
          </Card>
        )}
        {value && d && props && options && (
          <>
            <SegmentedBar
              value={editMode}
              onChange={setEditMode}
              disabled={disabled}
              options={[
                { value: 'full', label: 'Sửa đầy đủ HĐ' },
                { value: 'profile', label: 'Bổ sung hồ sơ nhẹ' },
              ]}
            />
            <Card style={{ gap: 8, borderColor: editMode === 'profile' ? theme.info : theme.warning }}>
              <Text style={text}>
                {editMode === 'profile'
                  ? 'Chế độ Bổ sung hồ sơ nhẹ chỉ cập nhật thông tin khách hàng, người thân, nhân sự, nguồn khách, số HĐ giấy, tài sản thế chấp, ghi chú — KHÔNG đổi tiền/kho và KHÔNG xóa duyệt thuê sở hữu.'
                  : 'Sửa toàn bộ thông tin hợp đồng: hồ sơ, xe, tiền cọc, đơn giá, phí và thời gian thuê. Các khoản đã thu được đối chiếu theo phiếu thu.'}
              </Text>
            </Card>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: '800' }}>
              {step + 1}. {draftSteps[step]}
            </Text>

            {step === 0 && (
              <>
                <DraftSection title="Thông tin hợp đồng & Pháp lý">
                  <ChoiceField
                    label="Loại hợp đồng"
                    value={d.contract_type_id || ''}
                    choices={typeChoices}
                    disabled={disabled || editMode === 'profile' || !editTime}
                    onChange={typeId => {
                      const type = types.find(t => t.id === typeId);
                      if (type) change(chooseDraftType(value, type));
                    }}
                  />
                  {(d.ownership || value.rental_type === 'ownership' || value.rental_type === 'ownership_cd') && (
                    <ChoiceField
                      label="Phân loại thuê sở hữu"
                      value={d.ownership_term_months || 'custom'}
                      disabled={disabled || !editTime}
                      choices={[
                        { value: 'custom', label: 'Chưa phân loại' },
                        ...['6', '9', '12', '18', '24'].map(term => ({ value: term, label: `${term} tháng` })),
                      ]}
                      onChange={term => set('ownership_term_months', term as MobileContractDraft['ownership_term_months'])}
                    />
                  )}
                  <FormField
                    label="Mã hợp đồng / Số HĐ giấy *"
                    value={d.contract_number}
                    editable={!disabled}
                    maxLength={32}
                    hint="Nhập đúng số trên hợp đồng giấy, giữ nguyên số 0 đầu."
                    error={contractNumberError || undefined}
                    onChangeText={v => set('contract_number', v)}
                  />
                  <DateField label="Ngày ký hợp đồng" value={d.signed_on} disabled={disabled} onChange={v => set('signed_on', v)} />
                  <DateField label="Ngày tạo / nhập hợp đồng *" value={d.created_on} disabled={disabled} onChange={v => set('created_on', v)} />
                  <Text style={muted}>Ngày nhập hồ sơ trên hệ thống. Không đổi ngày thuê, tiền hay kho xe.</Text>
                  <ChoiceField
                    label="Liên kết nguồn khách"
                    value={d.store_id}
                    choices={stores.map(s => ({ value: String(s.id), label: s.name }))}
                    disabled={disabled || editMode === 'profile' || !session?.user.allStores}
                    onChange={v =>
                      change({
                        ...value,
                        draft: {
                          ...d,
                          store_id: v,
                          customer_source_url: stores.find(s => String(s.id) === v)?.name ?? '',
                        },
                      })
                    }
                    searchable
                  />
                  {staff.isError && <InlineError message="Chưa tải được nhân sự. Có thể giữ thông tin hiện tại hoặc nhập tên." />}
                  <DraftPeople input={value} change={change} disabled={disabled} staff={staff.data?.rows || []} stores={options.vehicleStores} representative={false} />
                  {d.backfill && (
                    <>
                      <ChoiceField
                        label="Tình trạng thực tế của hợp đồng lịch sử"
                        value={d.backfill.returned_at === undefined ? 'ongoing' : 'returned'}
                        choices={[{ value: 'ongoing', label: 'Khách còn đang thuê' }, { value: 'returned', label: 'Khách đã trả xe từ trước' }]}
                        disabled={disabled || editMode === 'profile' || !editTime}
                        onChange={v => set('backfill', { note: d.backfill!.note, ...(v === 'returned' ? { returned_at: '' } : {}) })}
                      />
                      {d.backfill.returned_at !== undefined && (
                        <RentalDateTime label="trả xe thực tế" value={d.backfill.returned_at} disabled={disabled || editMode === 'profile' || !editTime} onChange={v => set('backfill', { ...d.backfill!, returned_at: v })} />
                      )}
                      <FormField label="Lý do nhập bổ sung" value={d.backfill.note} editable={!disabled && editMode !== 'profile'} multiline maxLength={1000} onChangeText={v => set('backfill', { ...d.backfill!, note: v })} />
                    </>
                  )}
                </DraftSection>
                <DraftRequirements {...props} />
                <Card style={{ gap: 10 }}>
                  <ChoiceField
                    label="Trạng thái hợp đồng"
                    value={value.status}
                    disabled={disabled || statusLocked}
                    choices={statusChoices}
                    onChange={status => change({ ...value, status })}
                  />
                  <Text style={muted}>
                    {statusLocked
                      ? 'Chỉ quản trị viên được đóng qua thao tác Đóng hợp đồng nợ xấu sau khi trả đủ xe; công nợ tiếp tục được theo dõi.'
                      : 'Chỉ đổi nhãn trạng thái trên hợp đồng; không tự trả xe hay chỉnh kho.'}
                  </Text>
                </Card>
              </>
            )}

            {step === 1 && (
              <>
                <DraftSection title="Thông tin khách hàng (Bên B)">
                  <ChoiceField
                    label="Cửa hàng xe *"
                    value={d.vehicle_store_id || d.store_id}
                    choices={options.vehicleStores.map(s => ({ value: String(s.id), label: s.name }))}
                    disabled={disabled || editMode === 'profile'}
                    onChange={v => set('vehicle_store_id', v)}
                    searchable
                  />
                  <DraftRepresentative input={value} change={change} disabled={disabled} staff={staff.data?.rows || []} />
                </DraftSection>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {session?.user.permissions.includes('customers.read') && <Button size="sm" equalWidth secondary label="Chọn hồ sơ khách" disabled={disabled || editMode === 'profile'} onPress={() => setCustomerPicker(true)} />}
                  {session?.user.permissions.includes('customers.read') && session.user.permissions.includes('customers.write') && <Button size="sm" equalWidth secondary label="Thêm khách mới" disabled={disabled || editMode === 'profile'} onPress={() => setCustomerCreate(true)} />}
                </View>
                <DraftParty {...props} editingIssued />
                <InlineRecordMedia
                  target={{ entity: 'contracts', id: Number(id), kind: 'rental', referenceId: Number(id) }}
                  title="Ảnh giấy tờ khách hàng (CCCD / GPLX)"
                  slotFilter={s => isContractCustomerPhoto(s.slot)}
                  allowVideo={false}
                  disabled={disabled}
                />
              </>
            )}

            {step === 2 && (
              <>
                <DraftSection title="Thời gian thuê">
                  <RentalDateTime label="thuê lúc" value={d.start_date} disabled={disabled || editMode === 'profile' || !editTime} onChange={v => { setDaysDraft(null); change(shiftDraftStartDate(value, v)); }} />
                  <RentalDateTime label="hẹn trả" value={d.end_date} disabled={disabled || editMode === 'profile' || !editTime} onChange={v => { setDaysDraft(null); change(changeDraftTime(value, 'end_date', v)); }} />
                  <FormField label="Số ngày thuê" value={daysDraft ?? rentalDayCount(d.start_date, d.end_date)} keyboardType="number-pad" maxLength={4} editable={!disabled && editMode !== 'profile' && editTime} onChangeText={v => { setDaysDraft(v); const nextEnd = addRentalDays(d.start_date, v.trim()); if (nextEnd) { setDaysDraft(null); change(changeDraftTime(value, 'end_date', nextEnd)); } }} />
                  <Text style={muted}>Giữ nguyên dòng xe đã trả và lịch riêng khi không đổi lịch chung. Thêm hoặc bỏ xe sẽ cập nhật dòng xe và kho theo trạng thái hợp đồng.</Text>
                </DraftSection>
                <DraftVehicleLines
                  {...props}
                  disabled={disabled || editMode === 'profile'}
                  branchName={branchName}
                  onPickVehicle={editMode === 'profile' ? undefined : index => setVehiclePickerIndex(index)}
                />
                {editMode !== 'profile' && (
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <Button
                      size="sm"
                      equalWidth
                      secondary
                      icon={<Plus size={15} color={theme.text} />}
                      label="Thêm xe"
                      disabled={disabled || d.vehicles.length >= 50}
                      onPress={() => change({ ...value, draft: { ...d, vehicles: [...d.vehicles, { ...emptyDraftVehicle(), rent_at: d.start_date, return_at: d.end_date }] } })}
                    />
                    <Button
                      size="sm"
                      equalWidth
                      secondary
                      label="Làm mới kho xe"
                      disabled={disabled}
                      onPress={() => { void cache.invalidateQueries({ queryKey: ['draft-vehicle-picker'] }); }}
                    />
                  </View>
                )}
                <InlineRecordMedia
                  target={{ entity: 'contracts', id: Number(id), kind: 'rental', referenceId: Number(id) }}
                  title="Ảnh & video xe khi lập/giao hợp đồng"
                  slotFilter={s => isContractVehiclePhoto(s.slot)}
                  disabled={disabled}
                />
              </>
            )}

            {step === 3 && (
              <>
                {editMode === 'profile' && <InfoBanner tone="info" title="Chế độ Bổ sung hồ sơ nhẹ" message="Các trường đơn giá, tổng tiền, tiền cọc được khóa để giữ nguyên tài chính và trạng thái duyệt thuê sở hữu." />}
                {!d.ownership && value.rental_type !== 'ownership' && value.rental_type !== 'ownership_cd' && (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <Button size="sm" equalWidth secondary label="Sửa tiền / ngày thuê" disabled={disabled} onPress={() => router.push({ pathname: '/rental-terms/[id]', params: { id } })} />
                    {session?.user.permissions.some(p => p === 'contracts.draft' || p === 'finance.write') && (
                      <Button size="sm" equalWidth secondary label="Sửa phiếu thu đã ghi" disabled={disabled} onPress={() => router.push({ pathname: '/contract-correction/[kind]/[id]', params: { kind: 'receipts', id } })} />
                    )}
                  </View>
                )}
                <DraftFees {...props} editingIssued={editMode === 'full'} disabled={disabled || editMode === 'profile'} />
                <Card style={{ gap: 8 }}>
                  <KeyValueRow label="Tiền thuê đã thu theo phiếu" value={money(profile?.rentalPaid ?? null)} emphasize />
                  <KeyValueRow label="Tiền cọc đã thu theo phiếu" value={money(profile?.depositPaid ?? null)} emphasize />
                  <Text style={muted}>Sửa đơn giá, tổng hoặc cọc hợp đồng không ghi đè số tiền thực nhận. Thu/chi điều chỉnh tại luồng phiếu.</Text>
                </Card>
              </>
            )}

            {step === 4 && (
              <>
                <DraftSigning {...props} editingIssued customerFound representativeName={resolvedRepName} />
                <InlineRecordMedia
                  target={{ entity: 'contracts', id: Number(id), kind: 'rental', referenceId: Number(id) }}
                  title="Ảnh bộ hợp đồng đã ký & bill chuyển khoản"
                  slotFilter={s => isContractDocumentPhoto(s.slot)}
                  allowVideo={false}
                  disabled={disabled}
                />
                <DraftSection title="Kiểm tra trước khi lưu">
                  <Text style={text}>{d.contract_number || 'Chưa có số hợp đồng'} · {contextualStatusLabel('contracts', value.status)}</Text>
                  <Text style={text}>Khách: {d.customer.name || 'Chưa nhập'} · Cơ sở: {branchName || d.store_id}</Text>
                  <Text style={text}>{dateTime(d.start_date)} → {dateTime(d.end_date)}</Text>
                  {d.vehicles.filter(v => v.id).map((v, i) => <Text key={`${v.id}:${i}`} style={text}>Xe #{v.id}: {v.license} · {v.name}</Text>)}
                  <Text style={text}>Đơn giá: {money(Number(d.unit_price || 0))} · Tổng: {money(Number(d.total_amount || 0))} · Cọc: {money(Number(d.deposit_amount || 0))}</Text>
                </DraftSection>
              </>
            )}

            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button size="sm" equalWidth secondary label="Ảnh & video hợp đồng" disabled={disabled} onPress={() => router.push({ pathname: '/record-media/[entity]/[id]', params: { entity: 'contracts', id } })} />
              <Button size="sm" equalWidth secondary label="Gửi Telegram" disabled={disabled} onPress={() => router.push({ pathname: '/contract-telegram/[id]', params: { id } })} />
            </View>
            <Button size="sm" secondary label="Tải lại bản mới nhất" disabled={disabled || write.query.isFetching} onPress={() => setReload(true)} />
          </>
        )}
      </KeyboardFormScrollView>

      {!!printHtml && (
        <EditorSheet title="Xem mẫu in" onClose={() => setPrintHtml('')}>
          <View style={{ flex: 1 }}><PrintPaper html={printHtml} /></View>
          {Platform.OS !== 'web' && (
            <View style={{ padding: 14, flexDirection: 'row', gap: 10, borderTopWidth: 1, borderTopColor: theme.border, backgroundColor: theme.surface }}>
              <Button
                size="sm"
                equalWidth
                label="Mở hộp thoại in"
                onPress={() => {
                  void (async () => {
                    try {
                      const Print = await import('expo-print');
                      await Print.printAsync({ html: printHtml, width: 841.89, height: 595.28, orientation: Print.Orientation.landscape });
                    } catch (e) { setLocalError((e as Error).message); }
                  })();
                }}
              />
              <Button
                size="sm"
                equalWidth
                secondary
                label="Chia sẻ PDF"
                onPress={() => {
                  void (async () => {
                    try {
                      const Print = await import('expo-print');
                      const Sharing = await import('expo-sharing');
                      const generated = await Print.printToFileAsync({ html: printHtml, width: 841.89, height: 595.28, margins: { top: 0, left: 0, right: 0, bottom: 0 } });
                      if (await Sharing.isAvailableAsync()) {
                        await Sharing.shareAsync(generated.uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: 'Himoto · Mẫu in hợp đồng' });
                      }
                    } catch (e) { setLocalError((e as Error).message); }
                  })();
                }}
              />
            </View>
          )}
        </EditorSheet>
      )}
      {confirm && value && (
        <ConfirmEdit
          title={editMode === 'profile' ? 'Lưu bổ sung hồ sơ hợp đồng?' : 'Ghi đè hợp đồng đã phát hành?'}
          message={editMode === 'profile'
            ? `${value.draft.contract_number || `Hợp đồng #${id}`}\n${value.draft.customer.name || 'Chưa nhập tên khách'}\n\nChỉ cập nhật thông tin hồ sơ khách hàng, người thân, nhân sự, tài sản thế chấp và ghi chú. Giữ nguyên tiền, kho xe và trạng thái duyệt thuê sở hữu.`
            : `${value.draft.contract_number || `Hợp đồng #${id}`}\n${value.draft.customer.name || 'Chưa nhập tên khách'}\n${value.draft.vehicles.filter(v => v.id).map(v => `#${v.id} ${v.license}`).join('\n') || 'Không giữ xe nào'}\nTổng: ${money(Number(value.draft.total_amount || 0))}\nCọc: ${money(Number(value.draft.deposit_amount || 0))}\n\nNội dung cả 5 phần sẽ ghi đè bản mới nhất. Tiền thực nhận theo phiếu được giữ; xe/kho và lịch sử cập nhật theo quy trình web.`}
          confirmLabel={editMode === 'profile' ? 'Xác nhận lưu bổ sung hồ sơ' : 'Xác nhận lưu hợp đồng'}
          busy={write.busy || profileBusy}
          onCancel={() => setConfirm(false)}
          onConfirm={() => { setConfirm(false); if (editMode === 'profile') void saveProfileOnly(value); else void write.save(value); }}
        />
      )}
      {pendingCustomer && value && (
        <ConfirmEdit
          title="Dùng hồ sơ khách đã chọn?"
          message={`Thay thông tin khách và người thân bằng hồ sơ ${pendingCustomer.details.name}. Giấy tờ khách không tự sao chép khi sửa hợp đồng.`}
          confirmLabel="Dùng hồ sơ khách"
          onCancel={() => setPendingCustomer(null)}
          onConfirm={() => { setInput(chooseDraftCustomer(value, pendingCustomer)); setPendingCustomer(null); }}
        />
      )}
      {customerPicker && <DraftCustomerPicker onClose={() => setCustomerPicker(false)} onPick={row => { setCustomerPicker(false); setPendingCustomer(row); }} />}
      {customerCreate && d && <CustomerCreateSheet storeId={Number(d.store_id) || null} foreign={d.customer.customer_type === 'foreign'} onClose={() => setCustomerCreate(false)} onPick={row => { setCustomerCreate(false); setPendingCustomer(row); }} />}
      {vehiclePickerIndex !== null && options && d && value && (
        <DraftVehiclePicker
          stores={options.vehicleStores}
          initialStore={d.vehicle_store_id || d.store_id}
          historical={['completed', 'cancelled'].includes(profile?.input.status || '')}
          monthly={d.package_name === 'Theo tháng'}
          rentalWindow={{ startsAt: d.start_date, endsAt: d.end_date }}
          selectedIds={d.vehicles.filter((_, i) => i !== vehiclePickerIndex).map(v => v.id)}
          onClose={() => setVehiclePickerIndex(null)}
          onPick={row => {
            try {
              const targetIdx = vehiclePickerIndex;
              const prevRow = d.vehicles[targetIdx];
              if (!prevRow) return;
              const mergedLine = addDraftVehicle({ ...value, draft: { ...d, vehicles: [{ ...prevRow, id: '' }] } }, row).draft.vehicles[0];
              change({ ...value, draft: { ...d, vehicles: d.vehicles.map((v, i) => (i === targetIdx ? mergedLine : v)) } });
            } catch (cause) { setLocalError((cause as Error).message); }
            setVehiclePickerIndex(null);
          }}
        />
      )}
      {reload && (
        <ConfirmEdit
          title="Tải lại hợp đồng mới nhất?"
          message="Nội dung đang sửa sẽ được thay bằng hồ sơ mới nhất trên máy chủ."
          confirmLabel="Tải lại hợp đồng"
          onCancel={() => setReload(false)}
          onConfirm={() => { setReload(false); void write.query.refetch().then(result => { if (result.data?.profile) { setInput(result.data.profile.input); jump(0); } }); }}
        />
      )}
      {exit && (
        <ConfirmEdit
          title={write.busy ? 'Đang lưu hợp đồng' : 'Rời màn sửa hợp đồng?'}
          message={write.busy ? 'Chờ xác nhận từ máy chủ trước khi rời.' : 'Nội dung chưa gửi sẽ mất khi rời màn. Nếu đã gửi, mã yêu cầu được giữ để đối chiếu từ Tài khoản.'}
          confirmLabel="Rời màn sửa hợp đồng"
          busy={write.busy}
          onCancel={() => setExit(null)}
          onConfirm={() => { if (!write.busy) exit(); }}
        />
      )}
    </SafeAreaView>
  );
}
