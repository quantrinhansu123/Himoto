import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Keyboard, Text, View, type ScrollViewInstance } from 'react-native';
import { KeyboardFormScrollView } from './keyboard-form-scroll-view';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, router, usePreventRemove } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import type { MobileReturnCorrectionInput, MobileReturnCorrectionProfile } from '../../../shared/mobile-return-corrections';
import type { MobileReturnReceiptMethod, MobileReturnReceiptMoney, MobileReturnRefund } from '../../../shared/mobile-return-settlement';
import { validDraftTime } from '@himoto/mobile-draft-validation';
import { useReturnCorrectionWrite } from '@/hooks/use-return-correction-write';
import { useSession } from '@/providers/session';
import { formatMoneyDigits } from '@/lib/write-error';
import { dateTime, money, useTheme } from '@/theme';
import { Button, Card, InlineError, StateView } from './ui';
import { CheckboxField, ChoiceField, FormField } from './form-fields';
import { RentalDateTime } from './rental-date-time';
import { ConfirmEdit } from './editor-sheet';
import { InlineRecordMedia } from './inline-record-media';

const local = (stamp: string) => new Date(Date.parse(stamp) + 7 * 3600000).toISOString().slice(0, 16);
export function ReturnCorrectionEditor({
  id,
  initialItem,
  returnTo,
  eventKey,
}: {
  id: string;
  initialItem?: string;
  returnTo?: 'telegram';
  eventKey?: string;
}) {
  const [page, setPage] = useState(1), [anchor, setAnchor] = useState(initialItem ?? ''), [dirty, setDirty] = useState(false), [version, setVersion] = useState(0);
  const [mediaLineId, setMediaLineId] = useState('');
  const [mediaBusy, setMediaBusy] = useState(false), [mediaPending, setMediaPending] = useState(false);
  const write = useReturnCorrectionWrite(id, page, { returnTo, eventKey }), { api, session } = useSession(), theme = useTheme(), scroll = useRef<ScrollViewInstance>(null);
  const [confirm, setConfirm] = useState<MobileReturnCorrectionInput | null>(null), [exit, setExit] = useState<(() => void) | null>(null), [switchTo, setSwitchTo] = useState(''), [reload, setReload] = useState(false);
  const disablePrevention = usePreventRemove(write.busy || mediaBusy || mediaPending || dirty && !write.proof, ({ repeat }) => setExit(() => repeat));
  useEffect(() => { if (write.key || write.error) { scroll.current?.scrollTo({ y: 0, animated: false }); AccessibilityInfo.announceForAccessibility(write.error || 'Kiểm tra kết quả sửa trả xe.'); } }, [write.key, write.error]);
  const options = write.query.data?.options, itemId = anchor || String(options?.rows[0]?.itemId || '');
  const profile = useQuery({ queryKey: ['return-correction-profile', api?.origin, session?.user.id, session?.user.storeId, session?.user.allStores, id, itemId, version], queryFn: ({ signal }) => api!.returnCorrection(id, itemId, signal), enabled: !!api && !!itemId && !write.key && !write.query.isPending, retry: false, gcTime: 0, staleTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const data = profile.data, writeLocked = write.busy || !!write.key || profile.isError || write.query.isError || write.query.isFetching;
  const disabled = mediaBusy || mediaPending || writeLocked;
  const mediaReferenceId = Number(data?.lines.some(l => String(l.id) === mediaLineId) ? mediaLineId : data?.lines[0]?.id || itemId);
  const text = { color: theme.text, fontSize: 16, lineHeight: 24 }, muted = { color: theme.muted, fontSize: 14, lineHeight: 22 };
  function acceptAnchor(value: string) { setAnchor(value); setDirty(false); setVersion(v => v + 1); }
  const choices = options?.rows.map(r => ({ value: String(r.itemId), label: `Lượt #${r.itemId} · ${r.license || r.name} · ${dateTime(r.returnedAt)}` })) || [];
  if (itemId && !choices.some(c => c.value === itemId)) choices.push({ value: itemId, label: `Lượt đã chọn #${itemId}` });
  return <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
    <Stack.Screen options={{ title: 'Hồ sơ trả xe' }} />
    <KeyboardFormScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ padding: 16, gap: 14, maxWidth: 760, width: '100%', alignSelf: 'center', paddingBottom: 36 }}>
      {!!(write.error || write.query.error) && <InlineError message={write.error || write.query.error?.message || 'Chưa mở được lượt trả.'} />}
      {!!write.notice && <Text accessibilityLiveRegion="polite" style={text}>{write.notice}</Text>}
      {write.query.isPending && <StateView title="Đang kiểm tra lượt trả và lần sửa trước" loading />}
      {write.query.isError && <><Button secondary label="Tải lại các lượt trả" disabled={write.busy} onPress={() => void write.query.refetch()} /><Button secondary label="Mở thao tác cần đối chiếu" onPress={() => router.push('/(tabs)/account')} /></>}
      {write.key && <Card style={{ gap: 14 }}>
        <Text accessibilityRole="header" style={{ ...text, fontSize: 20, fontWeight: '700' }}>{write.proof ? 'Đã ghi nhận sửa hồ sơ trả xe' : 'Cần đối chiếu lần sửa trước'}</Text><Text selectable style={muted}>Mã lần sửa: {write.key}</Text>
        {write.proof ? <>
          <Text style={text}>Hợp đồng #{write.proof.receipt.id} · phiên bản ghi nhận {write.proof.receipt.revision}.</Text>
          <Text style={muted}>Mở hợp đồng để xem hồ sơ hiện tại. Lịch sử giữ lần sửa và các phiếu đã thay thế.</Text>
          <Button label="Đã kiểm tra, mở hợp đồng" loading={write.busy} onPress={() => void write.acknowledge(disablePrevention)} />
          <Button secondary label="Gửi Telegram trả xe" loading={write.busy} onPress={() => void write.acknowledge(disablePrevention, () => router.replace({ pathname: '/contract-telegram/[id]', params: { id, eventKind: 'return', ...(data?.eventKey ? { event: data.eventKey } : {}), ...(itemId ? { returnItemId: itemId } : {}) } }))} />
        </> : <><Text style={text}>Mở kết quả đã ghi hoặc khóa mã chưa ghi trước khi cho lưu lại.</Text><Button label="Đối chiếu sửa hồ sơ trả xe" loading={write.busy} onPress={() => void write.resolve()} /></>}
      </Card>}
      {options && !write.key && <>
        <Text style={text}>{options.code} · {options.total} lượt xe đã trả</Text>
        {choices.length > 0 && <ChoiceField label="Lượt trả cần chỉnh sửa" value={itemId} choices={choices} disabled={disabled} searchable onChange={v => { if (v === itemId) return; if (dirty) setSwitchTo(v); else acceptAnchor(v); }} />}
        {!options.rows.length && <Text style={muted}>Hợp đồng chưa có lượt xe đã trả để sửa.</Text>}
        <Text style={muted}>Trang {options.page}/{options.pages}. Chọn một xe sẽ mở toàn bộ nhóm xe và phiếu của cùng lượt trả.</Text>
        {options.pages > 1 && <View style={{ flexDirection: 'row', gap: 10 }}><Button equalWidth secondary label="Trang lượt trả trước" disabled={disabled || page <= 1} onPress={() => setPage(p => p - 1)} /><Button equalWidth secondary label="Trang lượt trả tiếp" disabled={disabled || page >= options.pages} onPress={() => setPage(p => p + 1)} /></View>}
      </>}
      {itemId && profile.isPending && !write.key && <StateView title="Đang mở hồ sơ, nhóm xe và phiếu gốc" loading />}
      {profile.isError && !write.key && <><InlineError message={profile.error.message} /><Button secondary label="Tải lại hồ sơ lượt trả" onPress={() => void profile.refetch()} /></>}
      {data && <ReturnCorrectionForm key={`${data.anchorItemId}:${version}`} initial={data} disabled={disabled || !!data.blockedReason} onDirty={() => { setDirty(true); if (!anchor) setAnchor(itemId); }} onReview={input => { if (!mediaBusy) void write.save(input, disablePrevention); }} />}
      {data && !write.key && <Card style={{ gap: 10 }}>
        {data.allReturned !== false && <Button secondary label="Bổ sung hoàn cọc" disabled={disabled || dirty}
          onPress={() => router.push({ pathname: '/deposit-refund/[id]/[itemId]', params: { id, itemId, event: data.eventKey } })} />}
        {data.lines.length > 1 && <ChoiceField
          label="Xe cần xem / sửa ảnh lượt trả"
          value={String(mediaReferenceId)}
          choices={data.lines.map(l => ({ value: String(l.id), label: `${l.license || l.name} · lượt #${l.id}` }))}
          disabled={disabled}
          onChange={setMediaLineId}
        />}
        <InlineRecordMedia
          key={mediaReferenceId}
          onBusyChange={setMediaBusy}
          onPendingChange={setMediaPending}
          target={{
            entity: 'contracts',
            id: Number(id),
            kind: 'return',
            referenceId: mediaReferenceId,
          }}
          title="Ảnh & video lượt trả xe"
          defaultCollapsed
          disabled={writeLocked}
        />
        {mediaPending && <Text style={muted}>Lưu hoặc bỏ các tệp đã chọn trước khi đổi xe hoặc lượt trả.</Text>}
        <Button secondary label="Kiểm tra và gửi Telegram trả xe" disabled={disabled || dirty}
          onPress={() => router.push({ pathname: '/contract-telegram/[id]', params: { id, event: data.eventKey, eventKind: 'return', returnItemId: itemId } })} />
        {dirty && <Text style={muted}>Lưu các thay đổi của lượt trả trước khi bổ sung hoàn cọc hoặc gửi Telegram.</Text>}
      </Card>}
      {data && !write.key && <Button secondary label="Tải hồ sơ lượt trả mới nhất" disabled={disabled || profile.isFetching} onPress={() => { void profile.refetch().then(result => { if (result.data) { setDirty(false); setVersion(v => v + 1); } }); }} />}
    </KeyboardFormScrollView>
    {confirm && <ConfirmEdit title="Thay thế quyết toán lượt trả đã ghi?" message={`${data?.code || `Hợp đồng #${id}`}\n${confirm.items.map(i => `Xe / lượt #${i.item_id} · trả ${dateTime(i.returned_at)} · phí trễ ${money(Number(i.fee_override || 0))} · sửa ${money(Number(i.repair_fee || 0))} · giảm sớm ${money(Number(i.early_discount || 0))}`).join('\n')}\nCác khoản thu: ${money(confirm.settlement.receipts.reduce((sum, r) => sum + Number(r.amount), 0))}\nHoàn tiền thuê: ${money(Number(confirm.settlement.rental_refund?.amount || 0))}\n\nHệ thống thay thế các phiếu thu và hoàn tiền thuê thuộc lượt này, đồng thời giữ lịch sử thay đổi.\nLý do: ${confirm.reason || 'Không nhập'}`} confirmLabel="Xác nhận sửa quyết toán lượt trả" busy={write.busy} onCancel={() => setConfirm(null)} onConfirm={() => { const input = confirm; setConfirm(null); if (!mediaBusy) void write.save(input, disablePrevention); }} />}
    {!!switchTo && <ConfirmEdit title="Đổi sang lượt trả khác?" message="Nội dung chưa gửi của lượt đang sửa sẽ mất." confirmLabel="Mở lượt trả đã chọn" onCancel={() => setSwitchTo('')} onConfirm={() => { acceptAnchor(switchTo); setSwitchTo(''); }} />}
    {reload && <ConfirmEdit title="Tải lại hồ sơ trả xe mới nhất?" message="Thay nội dung đang sửa bằng số liệu xe và tiền mới nhất từ máy chủ." confirmLabel="Tải lại hồ sơ trả xe" onCancel={() => setReload(false)} onConfirm={() => { setReload(false); void profile.refetch().then(result => { if (result.data) { setDirty(false); setVersion(v => v + 1); } }); }} />}
    {exit && <ConfirmEdit title={write.busy || mediaBusy ? 'Đang xử lý lượt trả xe' : 'Rời màn sửa hồ sơ trả xe?'} message={write.busy || mediaBusy ? 'Chờ máy chủ xác nhận trước khi rời.' : 'Nội dung chưa gửi sẽ mất. Mã đã gửi được giữ để đối chiếu trong Tài khoản.'} confirmLabel="Rời màn sửa hồ sơ trả xe" busy={write.busy || mediaBusy} onCancel={() => setExit(null)} onConfirm={() => { if (!write.busy && !mediaBusy) {disablePrevention();exit();} }} />}
  </SafeAreaView>;
}
type Kind = 'late_fee' | 'repair_fee' | 'rental_debt' | 'rental_refund';
type Row = Omit<MobileReturnRefund, 'method'> & { method: MobileReturnReceiptMethod; key: number; kind: Kind };
const labels: Record<Kind, string> = { late_fee: 'Thu phí quá hạn', repair_fee: 'Thu phí sửa chữa', rental_debt: 'Thu công nợ thuê xe', rental_refund: 'Hoàn tiền thuê trả sớm' };
function ReturnCorrectionForm({ initial, disabled, onDirty, onReview }: { initial: MobileReturnCorrectionProfile; disabled: boolean; onDirty: () => void; onReview: (input: MobileReturnCorrectionInput) => void }) {
  const theme = useTheme(), [items, setItems] = useState<MobileReturnCorrectionInput['items']>(() => initial.lines.map(l => ({ item_id: l.id, item_revision: l.revision, returned_at: local(l.returnedAt), hourly_rate: String(l.hourlyRate), fee_override: String(l.lateFee), repair_fee: String(l.repairFee), early_discount: String(l.earlyDiscount), repair_note: l.repairNote })));
  const [rows, setRows] = useState<Row[]>(() => [...initial.settlement.receipts, ...(initial.settlement.rental_refund ? [{ ...initial.settlement.rental_refund, kind: 'rental_refund' as const }] : [])].map((r, i) => ({ ...r, key: i })));
  const [deferred, setDeferred] = useState(initial.settlement.refund_deferred === true), [recipient, setRecipient] = useState(() => ({ bank: initial.settlement.refund_recipient?.bank || '', account: initial.settlement.refund_recipient?.account || '', name: initial.settlement.refund_recipient?.name || '' }));
  const [note, setNote] = useState(initial.note), [reason, setReason] = useState(''), [error, setError] = useState('');
  const text = { color: theme.text, fontSize: 16, lineHeight: 24 }, muted = { color: theme.muted, fontSize: 14, lineHeight: 22 };
  function change(task: () => void) { if (!disabled) { task(); onDirty(); setError(''); } }
  function updateLineAt(index: number, patch: Partial<MobileReturnCorrectionInput['items'][number]>) { change(() => setItems(old => old.map((r, i) => i === index ? { ...r, ...patch } : r))); }
  function updateRowByKey(key: number, patch: Partial<Row>) { change(() => setRows(old => old.map(r => r.key === key ? { ...r, ...patch } : r))); }
  const adjustment = items.reduce((s, i) => s + Number(i.fee_override || 0) + Number(i.repair_fee || 0) - Number(i.early_discount || 0), 0);
  const totalLateFee = items.reduce((s, i) => s + Number(i.fee_override || 0), 0);
  const totalRepairFee = items.reduce((s, i) => s + Number(i.repair_fee || 0), 0);
  const estimatedTotal = initial.totalAmount === null ? null : initial.totalAmount - initial.previousAdjustment + adjustment;
  const income = rows.filter(r => r.kind !== 'rental_refund').reduce((s, r) => s + Number(r.amount || 0), 0);
  const rentalRefund = Number(rows.find(r => r.kind === 'rental_refund')?.amount || 0);
  const baseHeld = Math.max(initial.depositHeld - (initial.depositRefundedInReturn ?? Number(initial.settlement.refund?.amount ?? 0)), 0);
  const depositOffsetTotal = rows.filter(r => r.kind !== 'rental_refund' && r.method === 'deposit_offset').reduce((s, r) => s + Number(r.amount || 0), 0);
  const depositOffsetAllowed = initial.depositOffsetAllowed !== false && baseHeld > 0;
  const held = Math.max(baseHeld - depositOffsetTotal, 0);
  const balance = estimatedTotal === null || initial.rentalPaid === null ? null : estimatedTotal - initial.rentalPaid - income + rentalRefund;
  function addQuickDepositOffset() {
    const suggest = Math.min(Math.max(balance || 0, 0), held);
    if (suggest <= 0) return;
    const kind: 'late_fee' | 'repair_fee' | 'rental_debt' = totalLateFee > 0 ? 'late_fee' : totalRepairFee > 0 ? 'repair_fee' : 'rental_debt';
    change(() => {
      const key = Math.max(-1, ...rows.map(r => r.key)) + 1;
      setRows(old => [...old, { key, kind, amount: String(suggest), method: 'deposit_offset', account_id: 0, paid_at: items[0]?.returned_at || local(new Date().toISOString()) }]);
    });
  }
  function review() {
    Keyboard.dismiss();
    if (rows.some(r => !/^[1-9]\d{0,12}$/.test(r.amount) || !validDraftTime(r.paid_at) || (r.method === 'deposit_offset' ? r.kind === 'rental_refund' || initial.depositOffsetAllowed === false : !initial.accounts.some(a => a.method === r.method && a.id === r.account_id)))) { setError('Nhập ngày giờ, số tiền dương và tài khoản / két đang hoạt động cho từng khoản thu/hoàn.'); return; }
    const invalidAccount = (value?: string) => Boolean(value?.trim() && !/^[A-Z0-9-]{3,34}$/i.test(value.replace(/[\s.]/g, '')));
    if (rows.some(row => row.kind === 'rental_refund' && row.method !== 'cash' && invalidAccount(row.recipient_account)) ||
        (deferred && invalidAccount(recipient.account))) { setError('Kiểm tra số tài khoản khách nhận hoàn tiền.'); return; }
    if (depositOffsetTotal > baseHeld) { setError(`Tổng khấu trừ vào cọc (${money(depositOffsetTotal)}) vượt cọc có thể khấu trừ (${money(baseHeld)}).`); return; }
    if (items.some(i => !validDraftTime(i.returned_at) || !/^\d{1,7}$/.test(i.hourly_rate) || [i.fee_override, i.repair_fee, i.early_discount].some(v => !/^\d{1,13}$/.test(v || '')))) { setError('Nhập ngày trả và số tiền nguyên VND cho từng xe, kể cả khoản bằng 0.'); return; }
    const receiptPayment = (r: Row): MobileReturnReceiptMoney => ({ amount: r.amount, method: r.method, account_id: r.method === 'deposit_offset' ? 0 : r.account_id, paid_at: r.paid_at });
    const refundPayment = (r: Row): MobileReturnRefund => ({ amount: r.amount, method: r.method as MobileReturnRefund['method'], account_id: r.account_id, paid_at: r.paid_at, ...(r.method !== 'cash' ? { ...(r.recipient_bank ? { recipient_bank: r.recipient_bank } : {}), ...(r.recipient_account ? { recipient_account: r.recipient_account } : {}), ...(r.recipient_name ? { recipient_name: r.recipient_name } : {}) } : {}) });
    const rental = rows.find(r => r.kind === 'rental_refund');
    onReview({
      item_id: initial.anchorItemId, revision: initial.revision, reason: reason.trim(), note, items, settlement: {
        revision: initial.settlement.revision,
        receipts: rows.filter(r => r.kind !== 'rental_refund').map(r => ({ ...receiptPayment(r), kind: r.kind as 'late_fee' | 'repair_fee' | 'rental_debt' })),
        ...(rental ? { rental_refund: refundPayment(rental) } : {}),
        ...(!initial.settlement.refund && held > 0 && deferred ? { refund_deferred: true, refund_recipient: recipient } : {})
      }
    });
  }
  return <>
    <Card style={{ gap: 12 }}><Text style={text}>{initial.code} · {initial.customer || 'Chưa nhập tên khách'}</Text><Text style={muted}>Sửa giờ trả, phí và tiền thuê của nhóm {items.length} xe đã chọn.</Text>{!!initial.blockedReason && <InlineError message={initial.blockedReason} />}</Card>
    {items.map((line, idx) => {
      const vehicle = initial.lines.find(l => l.id === line.item_id);
      if (!vehicle) return null;
      return <Card key={line.item_id} style={{ gap: 14 }}>
        <Text accessibilityRole="header" style={{ ...text, fontSize: 18, fontWeight: '800' }}>Xe {idx + 1}/{items.length} · {vehicle.license || vehicle.name}</Text>
        <Text style={muted}>Hẹn trả: {dateTime(vehicle.scheduledReturnAt || '')}{vehicle.reconciled ? ' · ngày thu hồi cũ chưa được đối chiếu.' : ''}</Text>
        <RentalDateTime label="trả xe thực tế cần sửa" value={line.returned_at} disabled={disabled} onChange={returned_at => updateLineAt(idx, { returned_at })} />
        <FormField label="Phí trễ thực tế (VND)" value={formatMoneyDigits(line.fee_override || '')} keyboardType="number-pad" maxLength={17} editable={!disabled} onChangeText={fee_override => updateLineAt(idx, { fee_override: fee_override.replace(/\D/g, '') })} />
        <FormField label="Phí sửa chữa thực tế (VND)" value={formatMoneyDigits(line.repair_fee || '')} keyboardType="number-pad" maxLength={17} editable={!disabled} onChangeText={repair_fee => updateLineAt(idx, { repair_fee: repair_fee.replace(/\D/g, '') })} />
        <FormField label="Giảm tiền thuê trả sớm (VND)" value={formatMoneyDigits(line.early_discount || '')} keyboardType="number-pad" maxLength={17} editable={!disabled} onChangeText={early_discount => updateLineAt(idx, { early_discount: early_discount.replace(/\D/g, '') })} />
        <FormField label="Đơn giá trễ mỗi giờ (VND)" value={formatMoneyDigits(line.hourly_rate)} keyboardType="number-pad" maxLength={10} editable={!disabled} onChangeText={hourly_rate => updateLineAt(idx, { hourly_rate: hourly_rate.replace(/\D/g, '') })} />
        <FormField label="Nội dung sửa chữa lượt trả" value={line.repair_note || ''} multiline maxLength={1000} editable={!disabled} onChangeText={repair_note => updateLineAt(idx, { repair_note })} />
      </Card>;
    })}
    <Card style={{ gap: 16 }}>
      <Text accessibilityRole="header" style={{ ...text, fontSize: 20, fontWeight: '700' }}>Khoản thực thu / hoàn trong lượt ({rows.length})</Text>
      {initial.depositOffsetAllowed === false && baseHeld > 0 && <Text style={muted}>Hợp đồng thu qua TK công ty: cần hoàn nguyên cọc và thu riêng phí trả xe (không khấu trừ vào cọc).</Text>}
      {rows.map((row, idx) => <View key={row.key} style={{ gap: 12, paddingTop: idx > 0 ? 14 : 0, borderTopWidth: idx > 0 ? 1 : 0, borderTopColor: theme.border }}>
        <Text style={{ color: theme.text, fontSize: 15.5, fontWeight: '800' }}>Khoản {idx + 1} · {labels[row.kind]}{row.method === 'deposit_offset' ? ' · Trừ cọc' : ''}</Text>
        <ChoiceField label="Loại khoản thu / hoàn" value={row.kind} choices={Object.entries(labels).filter(([kind]) => kind !== 'rental_refund' || kind === row.kind || !rows.some(r => r.kind === kind)).map(([value, label]) => ({ value, label }))} disabled={disabled} onChange={v => {
          const nextKind = v as Kind;
          if (nextKind === 'rental_refund' && row.method === 'deposit_offset') {
            const nextAccounts = initial.accounts.filter(a => a.method === 'transfer');
            updateRowByKey(row.key, { kind: nextKind, method: 'transfer', account_id: nextAccounts.length === 1 ? nextAccounts[0].id : 0 });
            return;
          }
          updateRowByKey(row.key, { kind: nextKind });
        }} />
        <FormField label="Số tiền thực tế khoản thu / hoàn (VND)" value={formatMoneyDigits(row.amount)} keyboardType="number-pad" maxLength={17} editable={!disabled} onChangeText={amount => updateRowByKey(row.key, { amount: amount.replace(/\D/g, '') })} />
        <ChoiceField label="Hình thức khoản thu / hoàn" value={row.method} choices={[
          { value: 'cash', label: 'Tiền mặt' },
          { value: 'transfer', label: 'CK tài khoản cá nhân' },
          { value: 'company_transfer', label: 'CK tài khoản công ty' },
          ...(row.kind !== 'rental_refund' && (depositOffsetAllowed || row.method === 'deposit_offset') ? [{ value: 'deposit_offset', label: 'Trừ vào cọc' }] : []),
        ]} disabled={disabled} onChange={v => {
          if (v === 'deposit_offset') { updateRowByKey(row.key, { method: 'deposit_offset', account_id: 0 }); return; }
          const nextAccounts = initial.accounts.filter(a => a.method === v);
          updateRowByKey(row.key, { method: v as Row['method'], account_id: nextAccounts.length === 1 ? nextAccounts[0].id : 0 });
        }} />
        {row.method === 'deposit_offset' ? (
          <Text style={muted}>Khấu trừ trực tiếp từ tiền cọc đang giữ (ghi nhận doanh thu đúng ngày trả xe, không sinh giao dịch ngân hàng/két).</Text>
        ) : (
          <>
            <ChoiceField label="Tài khoản / két khoản thu / hoàn" value={String(row.account_id || '')} searchable choices={[{ value: '', label: 'Chọn tài khoản / két' }, ...initial.accounts.filter(a => a.method === row.method).map(a => ({ value: String(a.id), label: a.label }))]} disabled={disabled} onChange={v => updateRowByKey(row.key, { account_id: Number(v) })} />
            {initial.accounts.filter(a => a.method === row.method).length === 0 && <InlineError message="Chưa có tài khoản / két hoạt động phù hợp với hình thức này." />}
          </>
        )}
        <RentalDateTime label="thực tế thu / hoàn" value={row.paid_at} disabled={disabled} onChange={paid_at => updateRowByKey(row.key, { paid_at })} />
        {row.kind === 'rental_refund' && row.method !== 'cash' && <>
          <FormField label="Ngân hàng người nhận hoàn" value={row.recipient_bank || ''} maxLength={150} editable={!disabled} onChangeText={recipient_bank => updateRowByKey(row.key, { recipient_bank })} />
          <FormField label="Số tài khoản người nhận hoàn" value={row.recipient_account || ''} maxLength={150} editable={!disabled} onChangeText={recipient_account => updateRowByKey(row.key, { recipient_account })} />
          <FormField label="Tên người nhận hoàn" value={row.recipient_name || ''} maxLength={150} editable={!disabled} onChangeText={recipient_name => updateRowByKey(row.key, { recipient_name })} />
        </>}
        <Button size="sm" secondary danger label={`Bỏ khoản ${idx + 1}`} disabled={disabled} onPress={() => change(() => setRows(old => old.filter(r => r.key !== row.key)))} />
      </View>)}
      {!rows.length && <Text style={muted}>Chưa có khoản thu / hoàn trong lượt này. Chỉ thêm tiền thực tế đã nhận hoặc hoàn.</Text>}
      {depositOffsetAllowed && balance !== null && balance > 0 && held > 0 && rows.length < 52 && (
        <Button secondary label={`Trừ phí vào cọc (${money(Math.min(balance, held))})`} disabled={disabled} onPress={addQuickDepositOffset} />
      )}
      <Button secondary label="Thêm khoản thực thu / hoàn trong lượt trả" disabled={disabled || rows.length >= 52} onPress={() => change(() => { const key = Math.max(-1, ...rows.map(r => r.key)) + 1, account = initial.accounts.find(a => a.method === 'cash'); setRows(old => [...old, { key, kind: 'rental_debt', amount: '', method: 'cash', account_id: account?.id || 0, paid_at: local(new Date().toISOString()) }]); })} />
    </Card>
    {!initial.settlement.refund && held > 0 && <Card style={{ gap: 14 }}><CheckboxField label="Chờ kế toán hoàn cọc" checked={deferred} disabled={disabled} onChange={v => change(() => setDeferred(v))} />{deferred && <><FormField label="Ngân hàng khách chờ hoàn cọc" value={recipient.bank} maxLength={150} editable={!disabled} onChangeText={bank => change(() => setRecipient(r => ({ ...r, bank })))} /><FormField label="Tài khoản khách chờ hoàn cọc" value={recipient.account} maxLength={150} editable={!disabled} onChangeText={account => change(() => setRecipient(r => ({ ...r, account })))} /><FormField label="Tên khách chờ hoàn cọc" value={recipient.name} maxLength={150} editable={!disabled} onChangeText={name => change(() => setRecipient(r => ({ ...r, name })))} /></>}</Card>}
    <Card style={{ gap: 10 }}><Text accessibilityRole="header" style={{ ...text, fontSize: 20, fontWeight: '700' }}>Đối chiếu dự kiến</Text><Text style={text}>Điều chỉnh phí: {money(adjustment)}</Text><Text style={text}>Tổng tiền thuê: {money(estimatedTotal)}</Text><Text style={text}>{balance !== null && balance < 0 ? 'Tiền thuê thu dư' : 'Tiền thuê còn thiếu'}: {money(balance === null ? null : Math.abs(balance))}</Text>{depositOffsetTotal > 0 && <Text style={text}>Đã khấu trừ vào cọc: {money(depositOffsetTotal)}</Text>}<Text style={text}>Cọc còn giữ: {money(held)}</Text><Text style={muted}>{initial.billing ? 'Máy chủ đối chiếu lại lịch đóng tiền theo giờ trả mới khi lưu.' : 'Máy chủ kiểm lại số dư, nhóm xe và phiếu trước khi xác nhận kết quả.'}</Text></Card>
    <FormField label="Ghi chú gửi cùng Telegram" value={note} multiline maxLength={1000} editable={!disabled} onChangeText={v => change(() => setNote(v))} />
    <FormField label="Lý do sửa trả xe (không bắt buộc)" value={reason} multiline maxLength={1000} editable={!disabled} onChangeText={v => change(() => setReason(v))} />
    {!!error && <InlineError message={error} />}
    <Button label="Kiểm tra sửa quyết toán lượt trả" disabled={disabled} onPress={review} />
  </>;
}
