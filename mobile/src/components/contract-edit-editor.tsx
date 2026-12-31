import { mergeCustomerOcr } from '../../../shared/mobile-customer-ocr';
import { plateSelectionIndex } from '../../../shared/mobile-plate-ocr';
import { contractIssuedEditBlockReason, canAdjustIssuedRentalWindow } from '../../../shared/access-permissions';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, Text, View, type ScrollViewInstance } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, router, usePreventRemove } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react-native';
import type { MobileContractDraft } from '@himoto/mobile-contract';
import type { MobileContractEditInput } from '../../../shared/mobile-contract-edit';
import { issuedContractStatuses } from '../../../shared/mobile-contract-edit';
import { addRentalDays, rentalDayCount } from '../../../shared/rental-time';
import { formatMoney } from '../../../shared/vietnam-format-money';
import { useSession } from '@/providers/session';
import { useTheme } from '@/theme';
import { useContractEditWrite } from '@/hooks/use-contract-edit-write';
import { addDraftVehicle, changeDraftTime, chooseDraftCustomer, chooseDraftType, clearDraftCustomer, draftSteps, emptyDraftVehicle, shiftDraftStartDate } from '@/lib/draft-form';
import { isContractCustomerPhoto } from '../../../shared/contract-photos';
import { contextualStatusLabel } from '@/lib/catalogue-config';
import { Button, Card, InlineError, StateView } from './ui';
import { ChoiceField, FormField } from './form-fields';
import { DateField } from './date-field';
import { RentalDateTime } from './rental-date-time';
import { ConfirmEdit, EditorSheet } from './editor-sheet';
import { KeyboardFormScrollView } from './keyboard-form-scroll-view';
import { PrintPaper } from './print-paper';
import { DraftVehiclePicker } from './draft-pickers';
import { CustomerCreateSheet } from './customer-editor';
import { useContractPhotos } from '@/hooks/use-contract-photos';
import { ContractPhotoFields, type ContractPhotoMode } from './contract-photo-fields';
import { ContractPhotoSave } from './contract-photo-save';
import { ApiError } from '@/lib/api';
import { ComposerCustomerLookup } from './composer-customer-lookup';
import { GPS_POLL_INTERVAL_MS, GPS_STATE_LABELS, GPS_SYNC_STALE_MS } from '../../../shared/gps';
import { formatDateTime } from '../../../shared/vietnam-format-date';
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

export function ContractEditEditor({ id, initialMode = 'full' }: { id: string; initialMode?: 'full' | 'profile' | 'print' }) {
  const printing = initialMode === 'print', profileOnly = initialMode === 'profile';
  const write = useContractEditWrite(id, printing), theme = useTheme(), cache = useQueryClient();
  const [profileBusy, setProfileBusy] = useState(false);
  const [daysDraft, setDaysDraft] = useState<string | null>(null);
  const [input, setInput] = useState<MobileContractEditInput | null>(null);
  const [step, setStep] = useState(0);
  const [vehiclePickerIndex, setVehiclePickerIndex] = useState<number | null>(null), [customerCreate, setCustomerCreate] = useState(false);
  const [newIdentity, setNewIdentity] = useState('');
  const [localError, setLocalError] = useState('');
  const [exit, setExit] = useState<(() => void) | null>(null);
  const [printHtml, setPrintHtml] = useState(''), [previewBusy, setPreviewBusy] = useState(false);
  const [printingPaper, setPrintingPaper] = useState(false), [printError, setPrintError] = useState('');
  const printingNow = useRef(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [profileRevision, setProfileRevision] = useState('');
  const [printBaseline, setPrintBaseline] = useState<MobileContractEditInput | null>(null);
  const [attachmentRevision, setAttachmentRevision] = useState('');
  const [attachmentSaved, setAttachmentSaved] = useState('');
  const [profileNotice, setProfileNotice] = useState('');
  const [reloading, setReloading] = useState(false);
  const { api, session } = useSession(), scroll = useRef<ScrollViewInstance>(null);

  useEffect(() => {
    if (write.key || write.error) {
      scroll.current?.scrollTo({ y: 0, animated: false });
      AccessibilityInfo.announceForAccessibility(write.error || 'Kiểm tra kết quả lần sửa hợp đồng.');
    }
  }, [write.key, write.error]);

  const profile = write.query.data?.profile, options = write.query.data?.options;
  const value = input || profile?.input, d = value?.draft;
  const canSaveProfile = !contractIssuedEditBlockReason(session?.user) && profile?.input.status !== 'draft';
  const photos = useContractPhotos({
    draftId: Number(id),
    getVehicleIds: () => d?.vehicles.map(row => row.id) || [],
    onVehicle: ({ vehicle, storeId }, before, scan) => {
      if (!value || !d) return;
      const ids = d.vehicles.map(row => row.id);
      const index = plateSelectionIndex(before, ids, vehicle.id, scan);
      if (ids[index] === vehicle.id) return;
      const line = addDraftVehicle({ ...value, draft: { ...d, vehicles: [d.vehicles[index]] } }, vehicle).draft.vehicles[0];
      change({ ...value, draft: { ...d, ...(index === 0 && storeId ? { vehicle_store_id: String(storeId) } : {}),
        vehicles: d.vehicles.map((row, i) => i === index ? line : row) } });
    },
    getCustomer: d ? () => d.customer : undefined,
    onCustomerOcr: (fields, before, previous) => {
      if (!value || !d) return {};
      const merged = mergeCustomerOcr(d.customer, fields, before, previous);
      change({ ...value, draft: { ...d, customer: { ...d.customer, ...merged.applied } } });
      return merged.applied;
    },
  });
  const attachmentPending = photos.photos.some(row => row.savedTo !== Number(id)) || photos.videos.some(row => row.savedTo !== Number(id));
  const mediaBusy = photos.picking || photos.pickingVideo || photos.reading;
  const dirty = attachmentPending || !!input && JSON.stringify(input) !== JSON.stringify(printBaseline || profile?.input);
  const disablePrevention = usePreventRemove(write.busy || profileBusy || !!attachmentRevision || (dirty && !write.proof), ({ repeat }) => setExit(() => repeat));
  const editTime = printing || canAdjustIssuedRentalWindow(session?.user);
  const staff = useQuery({
    queryKey: ['draft-staff', session?.user.id],
    queryFn: ({ signal }) => api!.draftStaff(signal),
    enabled: !!api && !!value && !!session?.user.permissions.includes('contracts.draft') && (step === 0 || step === 1),
    staleTime: 60000,
    gcTime: 60000,
  });
  const disabled = previewBusy || write.busy || profileBusy || !!write.key || customerCreate || !!attachmentRevision || !!attachmentSaved || reloading;
  const selectedIds = [...new Set(d?.vehicles.map(row => row.id).filter(Boolean) || [])].sort();
  const gps = useQuery({
    queryKey: ['composer-gps', api?.origin, session?.user.id, session?.user.storeId, session?.user.allStores, selectedIds],
    queryFn: ({ signal }) => api!.selectedVehicleGps(selectedIds, signal),
    enabled: !!api && !!session?.user.permissions.includes('vehicles.read') && step === 2 && selectedIds.length > 0,
    staleTime: GPS_POLL_INTERVAL_MS, retry: false,
  });

  async function previewPrint() {
    if (!api || !value || previewBusy || mediaBusy) return;
    setPreviewBusy(true);
    setLocalError('');
    Keyboard.dismiss();
    try {
      const preview = await api.draftPrintPreview({ ...value, status: 'draft' }, undefined, id, printing);
      setPrintError('');
      setPrintHtml(preview.html);
    } catch (cause) {
      if (cause instanceof ApiError && cause.fields) {
        setFieldErrors(cause.fields);
        const key = Object.keys(cause.fields)[0] || '';
        jump(/^(vehicle|start_date|end_date|rental_days)/.test(key) ? 2 : /^(unit_price|total_amount|charge_|deposit)/.test(key) ? 3 : /^(name|id_card|phone|address|relative|staff_)/.test(key) ? 1 : 0);
      }
      setLocalError((cause as Error).message);
    } finally {
      setPreviewBusy(false);
    }
  }

  async function saveProfileOnly(current: MobileContractEditInput) {
    if (!api || !profile || !canSaveProfile || profileBusy || mediaBusy) return;
    setProfileBusy(true);
    setLocalError('');
    try {
      const dr = current.draft;
      const savedFields = {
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
      };
      const saved = await api.saveContractProfile(id, {
        revision: profileRevision || profile.revision,
        ...(profileOnly ? { contract_number: dr.contract_number, notes: current.notes, status: current.status } : {}),
        profile: savedFields,
      });
      cache.removeQueries({ queryKey: ['telegram', 'contract'] });
      cache.removeQueries({ queryKey: ['telegram', 'inline'] });
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['record'] }),
        cache.invalidateQueries({ queryKey: ['contract-detail'] }),
        cache.invalidateQueries({ queryKey: ['catalogue'] }),
        cache.invalidateQueries({ queryKey: ['telegram'] }),
      ]);
      setProfileRevision(saved.revision);
      if (printing) {
        const baseline = printBaseline || profile.input;
        setPrintBaseline({ ...baseline, draft: { ...baseline.draft, ...savedFields } });
      }
      if (attachmentPending) startAttachmentSave(saved.revision);
      else finishSave();
    } catch (cause) {
      setLocalError((cause as Error).message);
    } finally {
      setProfileBusy(false);
    }
  }

  function close() {
    if (router.canGoBack()) router.back();
    else router.dismissTo({ pathname: '/record/[kind]/[id]', params: { kind: 'contracts', id } });
  }
  function finishSave() {
    setAttachmentRevision('');
    setAttachmentSaved('');
    if (printing) {
      setProfileNotice('Đã lưu hồ sơ, ảnh và yêu cầu khi in. Tiền, công nợ và kho xe giữ theo giao dịch đã ghi.');
      return;
    }
    disablePrevention();
    close();
  }
  function startAttachmentSave(revision: string) {
    setAttachmentSaved(revision);
    setAttachmentRevision(revision);
  }
  async function reload() {
    if (disabled || mediaBusy) return;
    setReloading(true);
    try {
      const next = await write.query.refetch();
      if (!next.isSuccess || !next.data.profile) return;
      await photos.clear();
      setInput(null);
      setDaysDraft(null);
      setProfileRevision('');
      setPrintBaseline(null);
      setProfileNotice('');
      setFieldErrors({});
      setLocalError('');
      jump(0);
      void cache.invalidateQueries({ queryKey: ['composer-media'] });
    } catch (cause) { setLocalError((cause as Error).message); }
    finally { setReloading(false); }
  }
  function change(next: MobileContractEditInput) { if (!disabled) { setInput(next); setLocalError(''); setFieldErrors({}); } }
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
    if (!value || disabled || mediaBusy) return;
    if (printing) { void saveProfileOnly(value); return; }
    const numErr = validateContractNumber(value.draft.contract_number);
    const keepEmptyReservationCode = profile?.input.status === 'deposit_contract' && !value.draft.contract_number.trim();
    if (numErr && !keepEmptyReservationCode) {
      setLocalError(numErr);
      setStep(0);
      scroll.current?.scrollTo({ y: 0, animated: false });
      return;
    }
    setLocalError('');
    if (profileOnly) void saveProfileOnly(value);
    else void write.save(value, revision => {
      if (attachmentPending) startAttachmentSave(revision);
      else finishSave();
    });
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
  const editErrors = { ...fieldErrors, ...(!printing && contractNumberError ? { contract_number: contractNumberError } : {}) };
  const props = value ? { input: value, change, disabled, errors: editErrors } : null;

  const footer = value && !write.key ? (
    <View style={{ padding: 12, gap: 6, backgroundColor: theme.surface, borderTopWidth: 1, borderTopColor: theme.border }}>
      <Text style={muted}>{printing ? '* Theo yêu cầu hồ sơ khi in' : 'Lưu toàn bộ hồ sơ, xe, tiền và thời gian thuê. Mỗi lần sửa được ghi vào lịch sử hợp đồng.'}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6 }}>
        <Button size="sm" secondary label="Làm mới" loading={reloading} disabled={disabled || mediaBusy} onPress={() => void reload()} />
        <Button size="sm" secondary label="Đóng" disabled={disabled} onPress={close} />
        {(!printing || canSaveProfile) && <Button size="sm" secondary={printing} label={printing || profileOnly ? 'Lưu hồ sơ hợp đồng' : 'Lưu hợp đồng'}
          loading={write.busy || profileBusy} disabled={disabled || mediaBusy || previewBusy || write.query.isError || write.query.isFetching} onPress={requestSaveConfirm} />}
        <Button size="sm" secondary={!printing} label="Xem mẫu in" loading={previewBusy}
          disabled={disabled || mediaBusy || customerCreate} onPress={() => { void previewPrint(); }} />
      </View>
    </View>
  ) : undefined;
  const media = (mode: ContractPhotoMode) => d && <ContractPhotoFields photos={photos} vehicles={d.vehicles} mode={mode} composerId={Number(id)}
    foreign={d.customer.customer_type === 'foreign'} disabled={disabled || !canSaveProfile} canOcr={canSaveProfile} />;
  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
      <Stack.Screen options={{ title: printing ? 'Điền và in hợp đồng' : profileOnly ? 'Bổ sung hồ sơ hợp đồng cọc' : 'Chỉnh sửa hợp đồng' }} />
      <KeyboardFormScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, gap: 14, maxWidth: 760, width: '100%', alignSelf: 'center', paddingBottom: 24 }}
        footer={footer}
      >
        {profile && <Text style={muted}>{profile.code} · ID {profile.id}</Text>}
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
              </>
            ) : (
              <>
                <Text style={text}>Nếu đã ghi, mở kết quả gốc. Nếu chưa ghi, khóa mã cũ trước khi cho lưu lại.</Text>
                <Button label="Đối chiếu lần sửa trước" loading={write.busy} onPress={() => void write.resolve()} />
              </>
            )}
          </Card>
        )}
        {!!attachmentSaved && !attachmentRevision && <Button size="sm" label="Tiếp tục lưu ảnh / video" onPress={() => setAttachmentRevision(attachmentSaved)} />}
        {!write.key && profile && value && d && props && options && (
          <>
            <View style={{ padding: 10, backgroundColor: theme.tint, borderWidth: 1, borderColor: theme.border, borderRadius: 8 }}>
              <Text style={muted}>{printing ? 'Điền thông tin để xem và in mẫu hợp đồng.'
                : profileOnly ? 'Điền thông tin khách, giấy tờ và người làm hợp đồng. Tiền cọc và tiền thuê giữ theo giao dịch đã ghi.'
                : 'Sửa toàn bộ thông tin hợp đồng: hồ sơ, xe, tiền cọc, đơn giá, phí và thời gian thuê. Bấm Lưu hợp đồng để ghi nhận các thay đổi. Các khoản đã thu được đối chiếu theo phiếu thu.'}</Text>
            </View>
            <View accessibilityRole="tablist" style={{ flexDirection: 'row', backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border, borderRadius: 8 }}>
              {draftSteps.map((name, index) => (
                <Pressable key={name} accessibilityRole="tab" accessibilityLabel={name} aria-selected={index === step}
                  accessibilityState={{ selected: index === step, disabled }} disabled={disabled} onPress={() => jump(index)}
                  style={{ flex: 1, minHeight: 48, padding: 4, justifyContent: 'center', alignItems: 'center',
                    borderBottomWidth: 2, borderBottomColor: index === step ? theme.primary : 'transparent' }}>
                  <Text style={{ fontSize: 11, fontWeight: index === step ? '700' : '500', textAlign: 'center',
                    color: index === step ? theme.primary : theme.muted }}>{name}</Text>
                </Pressable>
              ))}
            </View>
            {step === 0 && (
              <>
                <DraftSection title="Thông tin hợp đồng & Pháp lý">
                  <ChoiceField
                    label="Loại hợp đồng"
                    mode="modal"
                    value={d.contract_type_id || ''}
                    choices={typeChoices}
                    disabled={disabled || profileOnly || !editTime}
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
                      label="Mã hợp đồng / Số HĐ giấy"
                      value={d.contract_number}
                      editable={!disabled}
                      maxLength={32}
                      hint="Nhập đúng số trên hợp đồng giấy, giữ nguyên số 0 đầu."
                      error={editErrors.contract_number}
                      onChangeText={v => set('contract_number', v)}
                    />
                    <DateField label="Ngày ký hợp đồng *" showClear={false} value={d.signed_on} disabled={disabled} onChange={v => set('signed_on', v)} />
                    <DateField label="Ngày tạo / nhập hợp đồng" value={d.created_on} disabled={disabled} onChange={v => set('created_on', v)} />
                    <Text style={muted}>Ngày nhập hồ sơ trên hệ thống. Gợi ý hôm nay, có thể chọn ngày khác.</Text>
                    <ChoiceField
                      label="Liên kết nguồn khách"
                      value={d.store_id}
                      choices={stores.map(s => ({ value: String(s.id), label: s.name }))}
                      disabled={disabled || profileOnly || !session?.user.allStores}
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
                    <Text style={muted}>Cơ sở ghi nhận doanh thu hợp đồng, gợi ý theo hồ sơ khách.</Text>
                    {staff.isError && <InlineError message="Chưa tải được nhân sự. Có thể giữ thông tin hiện tại hoặc nhập tên." />}
                    <DraftPeople input={value} change={change} disabled={disabled} staff={staff.data?.rows || []} stores={options.vehicleStores} representative={false} composer />
                    {d.backfill && (
                      <>
                        <ChoiceField
                          label="Tình trạng thực tế của hợp đồng lịch sử"
                          value={d.backfill.returned_at === undefined ? 'ongoing' : 'returned'}
                          choices={[{ value: 'ongoing', label: 'Khách còn đang thuê' }, { value: 'returned', label: 'Khách đã trả xe từ trước' }]}
                          disabled={disabled || profileOnly || !editTime}
                          onChange={v => set('backfill', { note: d.backfill!.note, ...(v === 'returned' ? { returned_at: '' } : {}) })}
                        />
                        {d.backfill.returned_at !== undefined && (
                          <RentalDateTime label="trả xe thực tế" value={d.backfill.returned_at} disabled={disabled || profileOnly || !editTime} onChange={v => set('backfill', { ...d.backfill!, returned_at: v })} />
                        )}
                        <FormField label="Lý do nhập bổ sung" value={d.backfill.note} editable={!disabled && !profileOnly} multiline maxLength={1000} onChangeText={v => set('backfill', { ...d.backfill!, note: v })} />
                      </>
                    )}
                  <DraftRequirements {...props} />
                  {!printing && !profileOnly && <View style={{ gap: 8 }}>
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
                  </View>}
                </DraftSection>
              </>
            )}

            {step === 1 && (
              <>
                <DraftSection title="Thông tin khách hàng (Bên B)">
                  <ChoiceField
                    label="Cửa hàng xe *"
                    value={d.vehicle_store_id || d.store_id}
                    choices={options.vehicleStores.map(s => ({ value: String(s.id), label: s.name }))}
                    disabled={disabled || profileOnly}
                    onChange={v => set('vehicle_store_id', v)}
                    searchable
                  />
                  <Text style={muted}>Chọn cửa hàng có xe (mọi cơ sở).</Text>
                  <DraftRepresentative input={value} change={change} disabled={disabled} staff={staff.data?.rows || []} composer />
                  <ComposerCustomerLookup key={profile.revision} contractId={id} customerId={Number(d.customer_id) || null} branchName={branchName}
                    initial={d.customer_lookup || d.customer.id_card || d.customer.phone || d.customer.contact_detail}
                    disabled={disabled || mediaBusy} onSearchChange={search => {
                      for (const row of photos.photos) {
                        if (row.savedTo !== Number(id) && isContractCustomerPhoto(row.slot)) void photos.remove(row.id);
                      }
                      change(clearDraftCustomer(value, search));
                    }} onPick={row => change(chooseDraftCustomer(value, row))}
                    onCreate={canSaveProfile && session?.user.permissions.includes('customers.write') ? search => {
                      const identity=search.trim().replace(/\s+/g,'');
                      setNewIdentity(d.customer.customer_type === 'foreign' || /^\d{9}$|^\d{12}$/.test(identity) ? identity : '');
                      setCustomerCreate(true);
                    } : undefined} />
                </DraftSection>
                <DraftParty {...props} composer editingIssued={!printing} disabled={disabled || (printing && !d.customer_id)}
                  allowCustomerTypeEdit={!disabled} licensePhotos={d.customer_id ? media('license') : undefined}
                  identityPhotos={d.customer_id ? media('customer') : undefined} />
              </>
            )}

            {step === 2 && (
              <>
                <DraftSection title="Thông tin phương tiện">
                  <RentalDateTime label="thuê lúc" combinedLabel="Thuê lúc *" value={d.start_date} disabled={disabled || profileOnly || !editTime} onChange={v => { setDaysDraft(null); change(shiftDraftStartDate(value, v)); }} />
                  <RentalDateTime label="hẹn trả" combinedLabel="Hẹn trả *" value={d.end_date} disabled={disabled || profileOnly || !editTime} onChange={v => { setDaysDraft(null); change(changeDraftTime(value, 'end_date', v)); }} />
                  <Text style={muted}>Có thể chọn ngày trước để khớp doanh thu. Doanh thu theo lượt thuê lấy giờ thuê. Khi hoàn tất, thời điểm nhận tiền lấy cùng giờ đó nếu thuộc ngày trước, và đó là ngày doanh thu thực thu.</Text>
                  <FormField hint="Nhập số ngày để tự tính ngày trả, giữ cùng giờ thuê. Có thể sửa hẹn trả trực tiếp." label="Số ngày thuê" value={daysDraft ?? rentalDayCount(d.start_date, d.end_date)} keyboardType="number-pad" maxLength={4} editable={!disabled && !profileOnly && editTime} onChangeText={v => { setDaysDraft(v); const nextEnd = addRentalDays(d.start_date, v.trim()); if (nextEnd) { setDaysDraft(null); change(changeDraftTime(value, 'end_date', nextEnd)); } }} />
                  <ChoiceField label="Cửa hàng xe" mode="modal" value={d.vehicle_store_id || d.store_id}
                    choices={options.vehicleStores.map(store => ({value:String(store.id),label:store.name}))}
                    disabled={disabled || profileOnly} onChange={v => set('vehicle_store_id', v)} />
                  <Text style={muted}>Cửa hàng có xe (mọi cơ sở) và gợi ý nhân viên làm hợp đồng. Lựa chọn được lưu cùng hợp đồng.</Text>
                  <View style={{ alignItems: 'flex-start' }}><Button size="sm" secondary label="Làm mới kho xe"
                    disabled={disabled || profileOnly} onPress={() => { void cache.invalidateQueries({ queryKey: ['draft-vehicle-picker'] }); }} /></View>
                  <Text style={muted}>Thời gian thuê và hẹn trả áp dụng cho các xe trong hợp đồng.</Text>
                </DraftSection>
                <DraftVehicleLines
                  {...props}
                  disabled={disabled || profileOnly}
                  branchName={branchName}
                  composer
                  vehicleStatus={vehicleId => {
                    if (!session?.user.permissions.includes('vehicles.read')) return null;
                    const row = gps.data?.find(item => String(item.vehicle_id) === vehicleId);
                    if (!row) return <Text style={muted}>{gps.isPending ? 'Đang kiểm tra GPS…' : 'Chưa tải được GPS'}</Text>;
                    const old = !!row.position_at && Date.now() - Date.parse(row.position_at) > GPS_SYNC_STALE_MS;
                    return <View style={{gap:2}}>
                      <Text style={{ color:theme.warning,fontWeight:'600' }}>GPS: {GPS_STATE_LABELS[row.status] || row.status}</Text>
                      {(row.synced_at || row.heartbeat_at || row.position_at) && <Text style={muted}>
                        {[
                          row.synced_at ? `HIMOTO đọc: ${formatDateTime(row.synced_at)}` : 'Chưa có thời điểm đồng bộ',
                          row.heartbeat_at ? `Tín hiệu thiết bị: ${formatDateTime(row.heartbeat_at)}` : 'Chưa có thời điểm tín hiệu',
                          row.position_at ? `${old ? 'Vị trí GPS cũ' : 'Vị trí GPS'}: ${formatDateTime(row.position_at)}` : 'Chưa có thời điểm vị trí',
                        ].join('\n')}
                      </Text>}
                    </View>;
                  }}
                  onPickVehicle={profileOnly ? undefined : index => setVehiclePickerIndex(index)}
                />
                {!profileOnly && (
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
                  </View>
                )}
                {media('plates')}
                {media('vehicle')}
                <Text style={muted}>Ảnh/video được lưu cùng bản nháp và tập hợp ở bước cuối với CCCD, GPLX và ảnh biển số. Chỉ gửi Telegram khi chủ động bấm Gửi toàn bộ.</Text>
              </>
            )}

            {step === 3 && (
              <>
                <DraftSection title="Chi phí">
                  {!printing && !profileOnly && (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      {!d.ownership && value.rental_type !== 'ownership' && value.rental_type !== 'ownership_cd' &&
                        <Button size="sm" equalWidth secondary label="Sửa tiền / ngày thuê" disabled={disabled} onPress={() => router.push({ pathname: '/rental-terms/[id]', params: { id } })} />}
                      {session?.user.permissions.some(p => p === 'contracts.draft' || p === 'finance.write') && (
                        <Button size="sm" equalWidth secondary label="Sửa phiếu thu đã ghi" disabled={disabled} onPress={() => router.push({ pathname: '/contract-correction/[kind]/[id]', params: { kind: 'receipts', id } })} />
                      )}
                    </View>
                  )}
                  {!printing && !profileOnly && profile?.depositPaid != null && Number(d.deposit_amount) !== profile.depositPaid &&
                    <Text style={muted}>Cọc hợp đồng {formatMoney(d.deposit_amount)}, đã thu {formatMoney(profile.depositPaid)}. Chọn “Sửa phiếu thu đã ghi” để đối chiếu tiền thực thu trước khi trả xe.</Text>}
                  <DraftFees {...props} composer editingIssued={!printing && !profileOnly} disabled={disabled || profileOnly} evidencePhotos={media('evidence')} />
                </DraftSection>
              </>
            )}

            {step === 4 && (
              <>
                <DraftSigning {...props} editingIssued={!printing} customerFound={!!d.customer_id} representativeName={resolvedRepName} evidencePhotos={media('evidence')} />
                <Text style={muted}>Chụp hợp đồng giấy sau khi ký và bill CK nếu thu chuyển khoản. Ảnh giữ cùng bản nháp.</Text>
              </>
            )}

            {!!profileNotice && <Text accessibilityLiveRegion="polite" style={muted}>{profileNotice}</Text>}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Text style={[muted, { flex: 1 }]}>Phần {step + 1} / {draftSteps.length}</Text>
              <Button size="sm" secondary label="Quay lại" disabled={disabled || step === 0} onPress={() => jump(step - 1)} />
              <Button size="sm" secondary label="Tiếp tục" disabled={disabled || step === 4} onPress={() => jump(step + 1)} />
            </View>
          </>
        )}
      </KeyboardFormScrollView>

      {!!printHtml && (
        <EditorSheet title="Xem trước mẫu in hợp đồng" onClose={() => { if (!printingNow.current) setPrintHtml(''); }}>
          <View style={{ padding: 12, gap: 6 }}>
            <Text style={muted}>Mẫu cũ · A4 ngang · Bản nháp chưa phát hành</Text>
            <Text style={muted}>Đối chiếu thông tin với khách trước khi in. Có thể chọn “Lưu dưới dạng PDF” trong hộp thoại in.</Text>
            {!!printError && <InlineError message={printError} />}
          </View>
          <View style={{ flex: 1 }}><PrintPaper html={printHtml} /></View>
          <View style={{ padding: 12, flexDirection: 'row', justifyContent: 'flex-end', gap: 8, borderTopWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
            <Button size="sm" secondary label="Đóng xem trước" disabled={printingPaper} onPress={() => setPrintHtml('')} />
            {Platform.OS !== 'web' && <Button size="sm" label="In hợp đồng" loading={printingPaper}
              onPress={() => {
                if (printingNow.current) return;
                printingNow.current = true;
                setPrintingPaper(true);
                setPrintError('');
                void import('expo-print').then(Print => Print.printAsync({
                  html: printHtml, width: 841.89, height: 595.28, orientation: Print.Orientation.landscape,
                })).catch(cause => setPrintError((cause as Error).message)).finally(() => {
                  printingNow.current = false;
                  setPrintingPaper(false);
                });
              }} />}
          </View>
        </EditorSheet>
      )}
      {customerCreate && d && <CustomerCreateSheet storeId={Number(d.store_id) || null} idCard={newIdentity} foreign={d.customer.customer_type === 'foreign'}
        onClose={() => setCustomerCreate(false)} onPick={row => { setCustomerCreate(false); if (value) setInput(chooseDraftCustomer(value, row)); }} />}
      {!!attachmentRevision && d && <ContractPhotoSave contractId={Number(id)} revision={attachmentRevision} documents={photos} vehicles={d.vehicles} copyAfter={false}
        onClose={() => setAttachmentRevision('')} onComplete={async () => {
          await cache.invalidateQueries({ queryKey: ['composer-media'] });
          finishSave();
        }} />}
      {vehiclePickerIndex !== null && options && d && value && (
        <DraftVehiclePicker
          stores={options.vehicleStores}
          composerId={id}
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
      {exit && (
        <ConfirmEdit
          title={write.busy ? 'Đang lưu hợp đồng' : 'Rời màn sửa hợp đồng?'}
          message={write.busy ? 'Chờ xác nhận từ máy chủ trước khi rời.' : 'Nội dung chưa gửi sẽ mất khi rời màn. Nếu đã gửi, mã yêu cầu được giữ để đối chiếu từ Tài khoản.'}
          confirmLabel="Rời màn sửa hợp đồng"
          busy={write.busy}
          onCancel={() => setExit(null)}
          onConfirm={() => { if (!write.busy && !profileBusy) { setExit(null); disablePrevention(); exit(); } }}
        />
      )}
    </SafeAreaView>
  );
}
