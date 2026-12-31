import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Keyboard, Text, View, type ScrollViewInstance } from 'react-native';
import { KeyboardFormScrollView } from './keyboard-form-scroll-view';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, router, usePreventRemove } from 'expo-router';
import { MOBILE_RECEIPT_KIND_LABEL, type MobileCorrectionKind, type MobileReceiptCorrections, type MobileReceiptCorrectionInput, type MobileReceiptReclassificationInput, type MobileReceiptKind, type MobileRenewalCorrections, type MobileRenewalCorrectionInput, type MobileRenewalCorrectionPeriod, type MobileRenewalCorrectionReceipt, type MobileCorrectionAccount, type MobileReceiptSplit } from '../../../shared/mobile-contract-corrections';
import type { MobileCollectionMethod } from '@himoto/mobile-contract';
import { validDraftTime } from '@himoto/mobile-draft-validation';
import { addRentalDuration } from '../../../shared/rental-time';
import { DEFAULT_RENEWAL_HOURLY_RATE, renewalRateSuggestion } from '../../../shared/renewal-duration';
import { useContractCorrectionWrite } from '@/hooks/use-contract-correction-write';
import { formatMoneyDigits } from '@/lib/write-error';
import { dateTime, money, useTheme } from '@/theme';
import { Button, Card, InlineError, StateView } from './ui';
import { ChoiceField, FormField } from './form-fields';
import { RentalDateTime } from './rental-date-time';
import { ConfirmEdit } from './editor-sheet';

export function ContractCorrectionEditor({
  id,
  kind,
  eventKey,
  receiptIds,
  returnTo,
}: {
  id: string;
  kind: MobileCorrectionKind;
  eventKey?: string;
  receiptIds?: number[];
  returnTo?: 'telegram';
}) {
  const write = useContractCorrectionWrite(id, kind, { returnTo, eventKey }), theme = useTheme(), scroll = useRef<ScrollViewInstance>(null);
  const [confirm, setConfirm] = useState<MobileReceiptCorrectionInput | MobileReceiptReclassificationInput | MobileRenewalCorrectionInput | null>(null), [dirty, setDirty] = useState(false), [exit, setExit] = useState<(() => void) | null>(null), [reload, setReload] = useState(false), [formVersion, setFormVersion] = useState(0);
  const [submittedReclassify, setSubmittedReclassify] = useState(false);
  const disablePrevention = usePreventRemove(write.busy || dirty && !write.proof, ({ repeat }) => setExit(() => repeat));
  useEffect(() => { if (write.key || write.error) { scroll.current?.scrollTo({ y: 0, animated: false }); AccessibilityInfo.announceForAccessibility(write.error || 'Kiểm tra kết quả sửa khoản thu.'); } }, [write.key, write.error]);
  const disabled = write.busy || !!write.key || write.query.isError, context = write.query.data?.context;
  const text = { color: theme.text, fontSize: 16, lineHeight: 24 }, muted = { color: theme.muted, fontSize: 14, lineHeight: 22 };
  const title = kind === 'receipts' ? 'Sửa cọc / khoản đã thu' : 'Sửa kỳ gia hạn & thanh toán';
  const isReclassifyConfirm = !!(confirm && 'operation' in confirm);
  let reviewDetails = '';
  if (confirm && 'operation' in confirm) {
    const targetReceipt = (context as MobileReceiptCorrections | null)?.receipts.find(r => r.id === confirm.receipt_id);
    const fromKind: MobileReceiptKind = confirm.to === 'deposit' ? 'rental' : 'deposit';
    const amountText = targetReceipt ? ` · ${money(Number(targetReceipt.parts[0]?.amount || 0))}` : '';
    reviewDetails = `Phiếu #${confirm.receipt_id}${amountText}\n${MOBILE_RECEIPT_KIND_LABEL[fromKind]} → ${MOBILE_RECEIPT_KIND_LABEL[confirm.to]}`;
  } else if (confirm && 'deposit_amount' in confirm) {
    reviewDetails = `Cọc thỏa thuận: ${money(Number(confirm.deposit_amount))}\n` + confirm.receipts.filter(r => JSON.stringify(r.parts) !== JSON.stringify((context as MobileReceiptCorrections | null)?.receipts.find(old => old.id === r.id)?.parts)).map(r => `Phiếu #${r.id}: ${r.parts.map(p => `${money(Number(p.amount))} · ${methods.find(m => m.value === p.method)?.label} · ${p.account_id ? `tài khoản/két #${p.account_id}` : 'chưa phân bổ'}`).join(' + ')}`).join('\n');
    if (confirm.confirmed_deposit_paid !== undefined) {
      reviewDetails += `\nXác nhận cọc thực thu ${money(Number(confirm.confirmed_deposit_paid))}, còn thiếu ${money(Number(confirm.deposit_amount) - Number(confirm.confirmed_deposit_paid))} so với hợp đồng. Khi trả xe chỉ hoàn cọc thực thu còn giữ.`;
    }
  } else if (confirm) {
    const renewalCtx = context as MobileRenewalCorrections | null;
    if (confirm.renewal_version !== undefined) {
      const period = renewalCtx?.renewals?.find(p => p.version === confirm.renewal_version);
      const collectedLine = confirm.collected_amount
        ? `${money(Number(confirm.collected_amount))} (lập phiếu thu mới · ${dateTime(confirm.paid_at || '')})`
        : 'Chưa thu (chỉ sửa kỳ / phí gia hạn)';
      reviewDetails = `Kỳ gia hạn v${confirm.renewal_version} (chưa có phiếu thu)\nThực thu: ${collectedLine}\nPhí kỳ: ${money(confirm.amount === undefined ? period?.amount ?? null : Number(confirm.amount))}\nKỳ: ${dateTime(confirm.before_return_at || period?.beforeReturnAt || '')} → ${dateTime(confirm.return_at || period?.returnAt || '')}`;
    } else {
      const original = renewalCtx?.receipts.find(r => r.id === confirm.transaction_id);
      reviewDetails = `Phiếu #${confirm.transaction_id}\nThực thu: ${money(confirm.collected_amount === undefined ? original?.collectedAmount ?? null : Number(confirm.collected_amount))}\nNgày thu: ${dateTime(confirm.paid_at || original?.paidAt || '')}\nPhí kỳ: ${money(confirm.amount === undefined ? original?.amount ?? null : Number(confirm.amount))}\nKỳ: ${dateTime(confirm.before_return_at || original?.beforeReturnAt || '')} → ${dateTime(confirm.return_at || original?.returnAt || '')}`;
    }
  }
  return <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
    <Stack.Screen options={{ title }} />
    <KeyboardFormScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ padding: 16, gap: 14, maxWidth: 760, width: '100%', alignSelf: 'center', paddingBottom: 36 }}>
        {!!(write.error || write.query.error) && <InlineError message={write.error || write.query.error?.message || 'Chưa tải được khoản thu.'} />}
        {!!write.notice && <Text accessibilityLiveRegion="polite" style={text}>{write.notice}</Text>}
        {write.query.isPending && <StateView title="Đang đối chiếu khoản thu và lần sửa trước" loading />}
        {write.query.isError && <Button secondary label="Tải lại khoản thu" disabled={write.busy} onPress={() => void write.query.refetch()} />}
        {write.key && <Card style={{ gap: 14 }}>
          <Text accessibilityRole="header" style={{ ...text, fontSize: 20, fontWeight: '700' }}>{write.proof ? (submittedReclassify ? 'Đã đổi loại phiếu thu' : 'Đã ghi nhận sửa khoản thu') : 'Cần đối chiếu lần sửa trước'}</Text>
          <Text selectable style={muted}>Mã lần sửa: {write.key}</Text>
          {write.proof ? <>
            <Text style={text}>Hợp đồng #{write.proof.receipt.id} · phiên bản ghi nhận {write.proof.receipt.revision}.</Text>
            <Text style={muted}>{submittedReclassify ? 'Đã giữ nguyên số tiền, ngày thu và tài khoản nhận; hệ thống đã tính lại cọc còn giữ, tiền thuê đã thu, công nợ và trạng thái hợp đồng.' : 'Mở hợp đồng để xem số liệu hiện tại. Kết quả này xác nhận lần sửa gốc.'}</Text>
            <Button label="Đã kiểm tra, mở hợp đồng" loading={write.busy} onPress={() => void write.acknowledge(disablePrevention)} />
            <Button secondary label="Gửi Telegram hợp đồng" loading={write.busy} onPress={() => void write.acknowledge(disablePrevention, () => router.replace({ pathname: '/contract-telegram/[id]', params: { id, ...(eventKey ? { event: eventKey } : {}) } }))} />
          </> : <><Text style={text}>Đối chiếu để mở kết quả đã ghi hoặc khóa mã chưa được ghi trước khi lưu lại.</Text><Button label="Đối chiếu lần sửa khoản thu" loading={write.busy} onPress={() => void write.resolve()} /></>}
        </Card>}
        {context && kind === 'receipts' && <ReceiptCorrectionForm key={formVersion} initial={context as MobileReceiptCorrections} disabled={disabled} onDirty={() => setDirty(true)} onReview={input => { setSubmittedReclassify('operation' in input && input.operation === 'reclassify'); void write.save(input, disablePrevention); }} />}
        {context && kind === 'renewal' && <RenewalCorrectionForm key={formVersion} initial={context as MobileRenewalCorrections} eventKey={eventKey} receiptIds={receiptIds} disabled={disabled} onDirty={() => setDirty(true)} onReview={input => { setSubmittedReclassify(false); void write.save(input, disablePrevention); }} />}
        {context && !write.key && <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button size="sm" equalWidth secondary label="Gửi Telegram hợp đồng" disabled={disabled} onPress={() => router.push({ pathname: '/contract-telegram/[id]', params: { id, ...(eventKey ? { event: eventKey } : {}) } })} />
          <Button size="sm" equalWidth secondary label="Tải lại phiếu mới nhất" disabled={disabled || write.query.isFetching} onPress={() => { void write.query.refetch().then(result => { if (result.data?.context) { setDirty(false); setFormVersion(v => v + 1); } }); }} />
        </View>}
      </KeyboardFormScrollView>
    {confirm && <ConfirmEdit title={isReclassifyConfirm ? 'Xác nhận đổi loại phiếu thu?' : 'Xác nhận sửa phiếu đã ghi?'} message={`${context?.code || `Hợp đồng #${id}`}\n${reviewDetails}\nLý do: ${confirm.reason}\n\n${isReclassifyConfirm ? 'Giữ nguyên số tiền, thời điểm thu và tài khoản nhận. Hệ thống sẽ tính lại cọc còn giữ, tiền thuê đã thu, công nợ và trạng thái hợp đồng.' : kind === 'receipts' ? 'Cọc và các khoản chia sẽ thay thế số liệu thực nhận của phiếu đang sửa. Ngày thu, loại phiếu và cơ sở cũ được giữ.' : 'Đối chiếu ngày thực hiện và số tiền thực tế đã thu riêng với phí và khoảng gia hạn. Tiền hợp đồng, tổng đã thu và hạn trả cập nhật theo các trường thay đổi.'}\n\nLịch sử trước–sau và người sửa được giữ. Tin Telegram đã gửi được giữ để đối chiếu.`} confirmLabel={isReclassifyConfirm ? 'Xác nhận đổi loại phiếu' : 'Xác nhận sửa khoản thu'} busy={write.busy} onCancel={() => setConfirm(null)} onConfirm={() => { const input = confirm; setSubmittedReclassify('operation' in input && input.operation === 'reclassify'); setConfirm(null); void write.save(input, disablePrevention); }} />}
    {exit && <ConfirmEdit title={write.busy ? 'Đang sửa khoản thu' : 'Rời màn sửa khoản thu?'} message={write.busy ? 'Chờ máy chủ xác nhận trước khi rời.' : 'Nội dung chưa gửi sẽ mất. Mã đã gửi được giữ để đối chiếu trong Tài khoản.'} confirmLabel="Rời màn sửa khoản thu" busy={write.busy} onCancel={() => setExit(null)} onConfirm={() => { if (!write.busy) { setExit(null); disablePrevention(); exit(); } }} />}
    {reload && <ConfirmEdit title="Tải lại phiếu thu mới nhất?" message="Nội dung đang sửa sẽ thay bằng số liệu mới nhất trên máy chủ. Mã chưa đối chiếu phải được xử lý trước khi tải lại." confirmLabel="Tải lại phiếu thu" onCancel={() => setReload(false)} onConfirm={() => { setReload(false); void write.query.refetch().then(result => { if (result.data?.context) { setDirty(false); setFormVersion(v => v + 1); } }); }} />}
  </SafeAreaView>;
}
const methods = [{ value: 'cash', label: 'Tiền mặt' }, { value: 'transfer', label: 'CK tài khoản cá nhân' }, { value: 'company_transfer', label: 'CK tài khoản công ty' }];
function CorrectionRouting({ value, accounts, disabled, label, optional = false, onChange }: { value: { method: MobileCollectionMethod; account_id: number }; accounts: MobileCorrectionAccount[]; disabled: boolean; label: string; optional?: boolean; onChange: (value: { method: MobileCollectionMethod; account_id: number }) => void }) {
  const rows = accounts.filter(a => a.method === value.method), selected = rows.some(a => a.id === value.account_id);
  return <>
    <ChoiceField label={`Hình thức ${label}`} value={value.method} choices={methods} disabled={disabled} onChange={method => {
      const next = accounts.filter(a => a.method === method); onChange({ method: method as MobileCollectionMethod, account_id: next.length === 1 ? next[0].id : 0 });
    }} />
    <ChoiceField label={`Tài khoản / két ${label}`} value={String(value.account_id || '')} choices={[{ value: '', label: optional ? 'Chưa phân bổ tài khoản / két' : 'Chọn tài khoản / két nhận' }, ...rows.map(a => ({ value: String(a.id), label: a.label })), ...(!selected && value.account_id ? [{ value: String(value.account_id), label: `Tài khoản đã lưu #${value.account_id} (cần kiểm tra)` }] : [])]} disabled={disabled} searchable onChange={account => onChange({ ...value, account_id: Number(account) })} />
    {rows.length === 0 && <InlineError message="Chưa có tài khoản / két đang hoạt động phù hợp với hình thức này." />}
  </>;
}
function ReceiptCorrectionForm({ initial, disabled, onDirty, onReview }: { initial: MobileReceiptCorrections; disabled: boolean; onDirty: () => void; onReview: (input: MobileReceiptCorrectionInput | MobileReceiptReclassificationInput) => void }) {
  const theme = useTheme(), [input, setInput] = useState<MobileReceiptCorrectionInput>(() => ({ revision: initial.revision, deposit_amount: initial.depositAmount, reason: '', receipts: initial.receipts.map(r => ({ ...r, parts: r.parts.map(p => ({ ...p })) })) }));
  const [error, setError] = useState('');
  const [reclassifying, setReclassifying] = useState<{ id: number; reason: string } | null>(null);
  const text = { color: theme.text, fontSize: 16, lineHeight: 24 }, muted = { color: theme.muted, fontSize: 14, lineHeight: 22 };
  const reclassifiableIds = initial.reclassifiableReceiptIds ?? [];
  const hasEdits = input.deposit_amount !== initial.depositAmount || JSON.stringify(input.receipts) !== JSON.stringify(initial.receipts);
  const reclassifyTarget = reclassifying ? initial.receipts.find(r => r.id === reclassifying.id) : undefined;
  function change(next: MobileReceiptCorrectionInput) { if (!disabled) { setInput(next); setError(''); onDirty(); } }
  function updateParts(receiptId: number, next: MobileReceiptSplit[]) { change({ ...input, receipts: input.receipts.map(r => r.id === receiptId ? { ...r, parts: next } : r) }); }
  const sums = input.receipts.reduce((s, r) => { for (const p of r.parts) { const n = Number(p.amount) || 0; s[r.deposit ? 'deposit' : 'rental'] += n; s[p.method === 'cash' ? 'cash' : 'transfer'] += n; } return s; }, { deposit: 0, rental: 0, cash: 0, transfer: 0 });
  function review() {
    Keyboard.dismiss(); if (!input.reason.trim()) { setError('Nhập lý do sửa khoản thu.'); return; }
    if (!/^(0|[1-9]\d{0,12})$/.test(input.deposit_amount) || input.receipts.some(r => r.parts.some(p => !/^\d{0,13}$/.test(p.amount)))) { setError('Nhập số tiền nguyên VND hợp lệ trước khi kiểm tra.'); return; }
    const receipts = input.receipts.map(r => { const positive = r.parts.filter(p => Number(p.amount) > 0); return { ...r, parts: positive.length ? positive : [{ ...r.parts[0], amount: '0' }] }; });
    onReview({ ...input, reason: input.reason.trim(), receipts,
      ...(sums.deposit < Number(input.deposit_amount) ? { confirmed_deposit_paid: String(sums.deposit) } : {}) });
  }
  function reviewReclassify() {
    Keyboard.dismiss();
    if (!reclassifying || !reclassifyTarget) return;
    const reason = reclassifying.reason.trim();
    if (!reason) { setError('Nhập lý do đổi loại phiếu.'); return; }
    const to: MobileReceiptKind = reclassifyTarget.deposit ? 'rental' : 'deposit';
    onReview({ operation: 'reclassify', revision: initial.revision, receipt_id: reclassifyTarget.id, receipt_revision: reclassifyTarget.revision, to, reason });
  }
  if (reclassifying && reclassifyTarget) {
    const fromKind: MobileReceiptKind = reclassifyTarget.deposit ? 'deposit' : 'rental';
    const toKind: MobileReceiptKind = reclassifyTarget.deposit ? 'rental' : 'deposit';
    return <>
      <Card style={{ gap: 12 }}>
        <Text accessibilityRole="header" style={{ ...text, fontSize: 20, fontWeight: '700' }}>Đổi loại phiếu #{reclassifyTarget.id} · {money(Number(reclassifyTarget.parts[0]?.amount || 0))}</Text>
        <Text style={{ ...text, fontWeight: '700' }}>{MOBILE_RECEIPT_KIND_LABEL[fromKind]} → {MOBILE_RECEIPT_KIND_LABEL[toKind]}</Text>
        <Text style={muted}>Giữ nguyên số tiền, thời điểm thu ({dateTime(reclassifyTarget.paid_at)}) và tài khoản nhận. Hệ thống sẽ tính lại cọc còn giữ, tiền thuê đã thu, công nợ và trạng thái hợp đồng.</Text>
        {initial.balances && <Text style={muted}>Hiện tại · Cọc còn giữ: {money(initial.balances.depositHeld)} · Thuê đã thu: {initial.balances.rentalPaid === null ? 'Chưa đối chiếu' : money(initial.balances.rentalPaid)} · Công nợ: {initial.balances.remaining === null ? 'Chưa đối chiếu' : money(initial.balances.remaining)}</Text>}
      </Card>
      <FormField label="Lý do đổi loại phiếu *" value={reclassifying.reason} multiline maxLength={500} editable={!disabled} placeholder="VD: Khách chuyển tiền cọc, phiếu ban đầu ghi nhầm tiền thuê" onChangeText={reason => { setReclassifying({ ...reclassifying, reason }); setError(''); onDirty(); }} />
      {!!error && <InlineError message={error} />}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button equalWidth secondary label="Quay lại" disabled={disabled} onPress={() => { setReclassifying(null); setError(''); }} />
        <Button equalWidth label="Kiểm tra đổi loại phiếu" disabled={disabled} onPress={reviewReclassify} />
      </View>
    </>;
  }
  return <>
    <Card style={{ gap: 12 }}>
      <Text style={text}>{initial.code}</Text>
      {initial.balances && <Text style={muted}>Cọc còn giữ: {money(initial.balances.depositHeld)} · Thuê đã thu: {initial.balances.rentalPaid === null ? 'Chưa đối chiếu' : money(initial.balances.rentalPaid)} · Công nợ: {initial.balances.remaining === null ? 'Chưa đối chiếu' : money(initial.balances.remaining)}</Text>}
      <Text style={muted}>Sửa ngày thu, số tiền và tài khoản thực tế thanh toán trên phiếu cũ. Phiếu gia hạn, thu khác và hoàn tiền xử lý riêng.</Text>
      <FormField label="Tiền cọc thỏa thuận (VND)" value={formatMoneyDigits(input.deposit_amount)} keyboardType="number-pad" editable={!disabled} maxLength={17} onChangeText={v => change({ ...input, deposit_amount: v.replace(/\D/g, '') })} />
      {Number(input.deposit_amount) !== sums.deposit && <Text style={text}>Phiếu thu cọc đang ghi {money(sums.deposit)}. Nếu đã thu đủ, sửa đúng số tiền trên phiếu cọc bên dưới trước khi lưu.</Text>}
    </Card>
    {input.receipts.length > 0 ? input.receipts.map(row => (
      <Card key={row.id} style={{ gap: 14 }}>
        <Text accessibilityRole="header" style={{ ...text, fontSize: 18, fontWeight: '800' }}>Phiếu #{row.id} · {row.deposit ? 'Tiền cọc' : 'Tiền thuê'}</Text>
        <RentalDateTime
          label="thu (giờ Việt Nam)"
          value={localTime(row.paid_at)}
          disabled={disabled}
          onChange={v => {
            if (!validDraftTime(v)) return;
            const nextIso = new Date(`${v}:00+07:00`).toISOString();
            change({ ...input, receipts: input.receipts.map(r => r.id === row.id ? { ...r, paid_at: nextIso } : r) });
          }}
        />
        {reclassifiableIds.includes(row.id) && <>
          <Button size="sm" secondary label={`Đổi loại sang ${MOBILE_RECEIPT_KIND_LABEL[row.deposit ? 'rental' : 'deposit']}`} disabled={disabled || hasEdits} onPress={() => { setError(''); setReclassifying({ id: row.id, reason: '' }); }} />
          {hasEdits && <Text style={muted}>Lưu hoặc tải lại phiếu mới nhất trước khi đổi loại phiếu.</Text>}
        </>}
        {row.parts.map((p, i) => <View key={i} style={{ gap: 12, borderTopWidth: i ? 1 : 0, borderTopColor: theme.border, paddingTop: i ? 14 : 0 }}>
          <FormField label={`Số tiền phiếu ${row.id} khoản ${i + 1}`} value={formatMoneyDigits(p.amount)} keyboardType="number-pad" maxLength={17} editable={!disabled} onChangeText={v => updateParts(row.id, row.parts.map((part, j) => j === i ? { ...part, amount: v.replace(/\D/g, '') } : part))} hint={money(Number(p.amount || 0))} />
          <CorrectionRouting label={`phiếu ${row.id} khoản ${i + 1}`} value={p} accounts={initial.accounts} disabled={disabled} optional onChange={next => updateParts(row.id, row.parts.map((part, j) => j === i ? { ...part, ...next } : part))} />
          {row.parts.length > 1 && <Button size="sm" secondary label={`Bỏ khoản ${i + 1} của phiếu ${row.id}`} disabled={disabled} onPress={() => updateParts(row.id, row.parts.filter((_, j) => j !== i))} />}
        </View>)}
        <Button size="sm" secondary label="Tách thêm khoản tiền mặt / chuyển khoản" disabled={disabled || row.parts.length >= 10} onPress={() => { const cashAccounts = initial.accounts.filter(a => a.method === 'cash'); updateParts(row.id, [...row.parts, { amount: '', method: 'cash', account_id: cashAccounts.length === 1 ? cashAccounts[0].id : 0 }]); }} />
        <Text style={muted}>Có thể giữ khoản chưa phân bổ tài khoản/két. Dòng trống hoặc bằng 0 được bỏ khỏi tổng khi còn dòng dương.</Text>
      </Card>
    )) : <Card><Text style={text}>Chưa có phiếu thu cọc / tiền thuê thông thường để sửa.</Text></Card>}
    <Card style={{ gap: 10 }}><Text accessibilityLiveRegion="polite" style={text}>Cọc đã thu: {money(sums.deposit)} · Thuê đã thu: {money(sums.rental)}</Text><Text style={text}>Tiền mặt: {money(sums.cash)} · Chuyển khoản: {money(sums.transfer)}</Text><Text style={muted}>Tổng của {input.receipts.length} phiếu đang sửa; giữ lựa chọn và nội dung khi đổi phiếu.</Text></Card>
    <FormField label="Lý do sửa khoản thu" value={input.reason} multiline maxLength={500} editable={!disabled} onChangeText={reason => change({ ...input, reason })} />
    {!!error && <InlineError message={error} />}
    <Button label="Kiểm tra sửa cọc / khoản thu" disabled={disabled} onPress={review} />
  </>;
}
const localTime = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value) + 7 * 3600000).toISOString().slice(0, 16) : '';
const nowLocalTime = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 16);
function RenewalCorrectionForm({
  initial,
  eventKey,
  receiptIds,
  disabled,
  onDirty,
  onReview,
}: {
  initial: MobileRenewalCorrections;
  eventKey?: string;
  receiptIds?: number[];
  disabled: boolean;
  onDirty: () => void;
  onReview: (input: MobileRenewalCorrectionInput) => void;
}) {
  const theme = useTheme();
  const periods = initial.renewals || [];
  const directReceiptMatch = eventKey?.match(/^renewal-receipt:[1-9]\d*:([1-9]\d*)$/);
  const directReceiptId = directReceiptMatch ? Number(directReceiptMatch[1]) : undefined;
  const versionMatch = eventKey?.match(/^renewal:[1-9]\d*:([1-9]\d*)$/);
  const targetVersion = versionMatch ? Number(versionMatch[1]) : undefined;
  const matchedReceipts = directReceiptId !== undefined
    ? initial.receipts.filter(r => r.id === directReceiptId)
    : receiptIds?.length
      ? initial.receipts.filter(r => receiptIds.includes(r.id))
      : targetVersion !== undefined
        ? initial.receipts.filter(r => r.version === targetVersion)
        : [];
  const preferredReceipt = matchedReceipts.find(r => r.status === 'approved') || matchedReceipts[0];
  const preferredPeriod = !preferredReceipt && targetVersion !== undefined
    ? periods.find(p => p.version === targetVersion)
    : undefined;
  const defaultTarget = preferredReceipt
    ? `receipt:${preferredReceipt.id}`
    : preferredPeriod
      ? `version:${preferredPeriod.version}`
      : initial.receipts.find(r => r.status === 'approved')
        ? `receipt:${initial.receipts.find(r => r.status === 'approved')!.id}`
        : periods[0]
          ? `version:${periods[0].version}`
          : initial.receipts[0]
            ? `receipt:${initial.receipts[0].id}`
            : '';
  const [selected, setSelected] = useState(defaultTarget);
  const [calcUnit, setCalcUnit] = useState<'day' | 'hour'>('day');
  const [calcRate, setCalcRate] = useState('');
  const [countDraft, setCountDraft] = useState<string | null>(null);
  const [forms, setForms] = useState<Record<string, { method: MobileCollectionMethod; account_id: number; paidAt: string; collected: string; before: string; end: string; amount: string; reason: string }>>({}), [error, setError] = useState('');
  const receipt = selected.startsWith('receipt:') ? initial.receipts.find(r => `receipt:${r.id}` === selected) : undefined;
  const renewal: MobileRenewalCorrectionPeriod | undefined = selected.startsWith('version:') ? periods.find(p => `version:${p.version}` === selected) : undefined;
  const text = { color: theme.text, fontSize: 16, lineHeight: 24 }, muted = { color: theme.muted, fontSize: 14, lineHeight: 22 };
  function defaultsForReceipt(r: MobileRenewalCorrectionReceipt) { return { method: r.method || 'cash' as const, account_id: r.accountId || 0, paidAt: localTime(r.paidAt), collected: String(r.collectedAmount), before: localTime(r.beforeReturnAt), end: localTime(r.returnAt), amount: String(r.amount ?? r.collectedAmount), reason: '' }; }
  function defaultsForPeriod(p: MobileRenewalCorrectionPeriod) {
    const cashAccounts = initial.accounts.filter(a => a.method === 'cash');
    return { method: 'cash' as const, account_id: cashAccounts.length === 1 ? cashAccounts[0].id : 0, paidAt: nowLocalTime(), collected: '', before: localTime(p.beforeReturnAt), end: localTime(p.returnAt), amount: String(p.amount), reason: '' };
  }
  const form = receipt ? forms[selected] || defaultsForReceipt(receipt) : renewal ? forms[selected] || defaultsForPeriod(renewal) : null;
  const collecting = Boolean(receipt || (form && Number(form.collected) > 0));
  const feeEditable = receipt ? receipt.feeEditable : renewal ? renewal.feeEditable : false;
  function change(next: NonNullable<typeof form>) { if (!disabled) { setForms(current => ({ ...current, [selected]: next })); onDirty(); setError(''); } }
  function review() {
    Keyboard.dismiss(); if ((!receipt && !renewal) || !form) return;
    if (!form.reason.trim()) { setError('Nhập lý do sửa thanh toán / thời gian gia hạn.'); return; }
    if (collecting && (!form.account_id || !initial.accounts.some(a => a.method === form.method && a.id === form.account_id))) { setError('Chọn tài khoản / két nhận đang hoạt động.'); return; }
    if (collecting && (!validDraftTime(form.paidAt) || !/^[1-9]\d{0,12}$/.test(form.collected))) { setError('Nhập ngày thực hiện hợp lệ và số tiền thực tế đã thu lớn hơn 0.'); return; }
    if (renewal && form.collected && !/^(0|[1-9]\d{0,12})$/.test(form.collected)) { setError('Số tiền thực tế đã thu phải là số nguyên VND không âm.'); return; }
    if (renewal && Number(form.collected) > Number(form.amount)) { setError('Số tiền đã thu không được vượt phí gia hạn của kỳ.'); return; }
    if (feeEditable && !/^(0|[1-9]\d{0,12})$/.test(form.amount)) { setError('Phí gia hạn phải là số nguyên VND không âm.'); return; }
    if (form.before && form.end && validDraftTime(form.before) && validDraftTime(form.end) && Date.parse(`${form.end}:00+07:00`) <= Date.parse(`${form.before}:00+07:00`)) {
      setError('Thời gian kết thúc gia hạn phải sau thời gian bắt đầu.'); return;
    }
    const input: MobileRenewalCorrectionInput = receipt
      ? { transaction_id: receipt.id, revision: receipt.revision, method: form.method, account_id: form.account_id, reason: form.reason.trim() }
      : { renewal_version: renewal!.version, revision: initial.revision, reason: form.reason.trim(), ...(collecting ? { method: form.method, account_id: form.account_id } : {}) };
    const origBefore = receipt ? receipt.beforeReturnAt : renewal!.beforeReturnAt;
    const origEnd = receipt ? receipt.returnAt : renewal!.returnAt;
    const origPaidAt = receipt ? receipt.paidAt : null;
    for (const [field, original, next, active] of [
      ['paid_at', origPaidAt, form.paidAt, collecting],
      ['before_return_at', origBefore, form.before, true],
      ['return_at', origEnd, form.end, true],
    ] as const) {
      if (!active) continue;
      if (original && next === localTime(original)) continue;
      if (!next && !original) continue;
      if (!validDraftTime(next)) { setError('Nhập đủ ngày giờ hợp lệ theo giờ Việt Nam.'); return; }
      input[field] = new Date(`${next}:00+07:00`).toISOString();
    }
    // Preserve original sub-minute timestamps whenever a date was not edited.
    if (receipt && form.collected !== String(receipt.collectedAmount)) input.collected_amount = form.collected;
    if (renewal && collecting) input.collected_amount = form.collected;
    const origAmount = receipt ? (receipt.amount ?? receipt.collectedAmount) : renewal!.amount;
    if (feeEditable && form.amount !== String(origAmount)) input.amount = form.amount;
    onReview(input);
  }
  const targetChoices = [
    ...initial.receipts.map(r => ({ value: `receipt:${r.id}`, label: `#${r.id} · ${money(r.collectedAmount)} · ${r.status === 'cancelled' ? 'Đã hủy' : r.license || 'Gia hạn nhiều xe'}` })),
    ...periods.map(p => ({ value: `version:${p.version}`, label: `Kỳ gia hạn v${p.version} (chưa có phiếu thu) · Phí ${money(p.amount)}` })),
  ];
  return <>
    <Card style={{ gap: 12 }}><Text style={text}>{initial.code}</Text><Text style={text}>Giá trị hợp đồng: {money(initial.totalAmount)} · Thuê đã thu: {money(initial.rentalPaid)}</Text><Text style={muted}>Ngày thực hiện và tiền thực thu thuộc phiếu. Khoảng gia hạn và phí gia hạn là số liệu riêng. Có thể sửa cả kỳ gia hạn chưa có phiếu thu hoặc lập phiếu thu kèm theo.</Text></Card>
    {targetChoices.length ? <ChoiceField label="Phiếu / kỳ gia hạn cần sửa" value={selected} choices={targetChoices} disabled={disabled} searchable onChange={v => { setSelected(v); setCalcUnit('day'); setCalcRate(''); setCountDraft(null); setError(''); }} /> : <Card><Text style={text}>Chưa có kỳ gia hạn hoặc phiếu gia hạn để sửa trong hợp đồng.</Text></Card>}
    {(receipt || renewal) && form && <>
      <Card style={{ gap: 16 }}>
        <Text accessibilityRole="header" style={{ ...text, fontSize: 20, fontWeight: '700' }}>
          {receipt ? `Phiếu #${receipt.id} · ${receipt.license || receipt.vehicleName || 'Gia hạn nhiều xe'}` : `Kỳ gia hạn v${renewal!.version} · Chưa có phiếu thu`}
        </Text>
        {renewal && <Text style={muted}>Kỳ này chưa có phiếu thu. Nhập số tiền thực tế đã thu để lập phiếu, hoặc để trống nếu khách chưa thanh toán.</Text>}
        <RentalDateTime label="bắt đầu kỳ gia hạn" value={form.before} disabled={disabled} onChange={before => { setCountDraft(null); change({ ...form, before }); }} />
        <RentalDateTime label="kết thúc kỳ gia hạn" value={form.end} disabled={disabled} onChange={end => { setCountDraft(null); change({ ...form, end }); }} />
        {!!form.before && !!form.end && validDraftTime(form.before) && validDraftTime(form.end) && Date.parse(`${form.end}:00+07:00`) <= Date.parse(`${form.before}:00+07:00`) && (
          <InlineError message="Thời gian kết thúc gia hạn phải sau thời gian bắt đầu." />
        )}
        {!!form.before && validDraftTime(form.before) && (() => {
          const beforeMs = Date.parse(`${form.before}:00+07:00`);
          const endMs = form.end && validDraftTime(form.end) ? Date.parse(`${form.end}:00+07:00`) : NaN;
          const diffMin = Number.isFinite(endMs) && endMs > beforeMs ? Math.round((endMs - beforeMs) / 60000) : 0;
          const exactDays = Math.floor(diffMin / 1440);
          const exactHours = Math.floor((diffMin % 1440) / 60);
          const exactMins = diffMin % 60;
          const exactDurationText = diffMin > 0
            ? [exactDays ? `${exactDays} ngày` : '', exactHours ? `${exactHours} giờ` : '', exactMins ? `${exactMins} phút` : ''].filter(Boolean).join(' ')
            : '';
          const beforeIso = new Date(beforeMs).toISOString();
          const currentUnits = diffMin > 0 ? Math.max(1, Math.ceil(diffMin / (calcUnit === 'day' ? 1440 : 60))) : null;
          const effectiveRate = calcRate !== '' ? calcRate : (currentUnits && Number(form.amount) > 0 ? String(Math.round(Number(form.amount) / currentUnits)) : (calcUnit === 'hour' ? DEFAULT_RENEWAL_HOURLY_RATE : ''));
          return <View style={{ padding: 12, borderRadius: 10, backgroundColor: theme.background, borderWidth: 1, borderColor: theme.border, gap: 10 }}>
            <Text style={{ color: theme.text, fontSize: 14, fontWeight: '700' }}>Tính nhanh thời lượng & phí gia hạn</Text>
            {!!exactDurationText && <Text style={{ color: theme.muted, fontSize: 13 }}>Thời lượng hiện tại: {exactDurationText}</Text>}
            <ChoiceField label="Đơn vị tính" value={calcUnit} choices={[{ value: 'day', label: 'Theo ngày' }, { value: 'hour', label: 'Theo giờ' }]} disabled={disabled} onChange={v => {
              const nextUnit = v as 'day' | 'hour';
              setCalcUnit(nextUnit);
              setCountDraft(null);
              setCalcRate(nextUnit === 'hour' ? DEFAULT_RENEWAL_HOURLY_RATE : '');
            }} />
            <FormField
              label={calcUnit === 'day' ? 'Số ngày gia hạn' : 'Số giờ gia hạn'}
              value={countDraft ?? String(currentUnits || '')}
              keyboardType="number-pad"
              maxLength={4}
              editable={!disabled}
              onChangeText={countText => {
                const cleaned = countText.replace(/\D/g, '');
                setCountDraft(cleaned);
                const count = Number(cleaned);
                if (!count || count < 1 || count > 8760) return;
                const nextEnd = addRentalDuration(beforeIso, count, calcUnit);
                if (!nextEnd) return;
                const suggested = feeEditable && effectiveRate
                  ? (renewalRateSuggestion(beforeIso, nextEnd, effectiveRate, calcUnit) ?? (Number(effectiveRate) * count))
                  : null;
                setCountDraft(null);
                change({ ...form, end: nextEnd, ...(suggested !== null && Number.isSafeInteger(suggested) ? { amount: String(suggested) } : {}) });
              }}
            />
            <FormField
              label={calcUnit === 'day' ? 'Đơn giá ngày để tính gợi ý (VND)' : 'Đơn giá giờ để tính gợi ý (VND)'}
              value={formatMoneyDigits(effectiveRate)}
              keyboardType="number-pad"
              maxLength={14}
              editable={!disabled && feeEditable}
              onChangeText={rateText => {
                const cleaned = rateText.replace(/\D/g, '');
                setCalcRate(cleaned);
                if (!cleaned || !currentUnits) return;
                const suggested = renewalRateSuggestion(beforeIso, form.end, cleaned, calcUnit) ?? (Number(cleaned) * currentUnits);
                if (suggested !== null && Number.isSafeInteger(suggested)) change({ ...form, amount: String(suggested) });
              }}
            />
          </View>;
        })()}
        {collecting && <RentalDateTime label="thực hiện khoản thu" value={form.paidAt} disabled={disabled} onChange={paidAt => change({ ...form, paidAt })} />}
        <FormField label="Số tiền thực tế đã thu (VND)" value={formatMoneyDigits(form.collected)} keyboardType="number-pad" editable={!disabled} maxLength={17} onChangeText={collected => change({ ...form, collected: collected.replace(/\D/g, '') })} hint={form.collected ? money(Number(form.collected || 0)) : 'Để trống nếu khách chưa thanh toán'} />
        <FormField label="Phí gia hạn của kỳ (VND)" value={formatMoneyDigits(form.amount)} keyboardType="number-pad" maxLength={17} editable={!disabled && feeEditable} onChangeText={amount => change({ ...form, amount: amount.replace(/\D/g, '') })} hint={feeEditable ? 'Phí hợp đồng của kỳ, khác với số thực thu trên phiếu.' : 'Kỳ này không cho sửa phí tại đây (phiếu đã hủy, xe đã trả hoặc hợp đồng đã chốt).'} />
        {collecting && <CorrectionRouting label={receipt ? `phiếu gia hạn ${receipt.id}` : `kỳ gia hạn v${renewal!.version}`} value={form} accounts={initial.accounts} disabled={disabled} onChange={routing => change({ ...form, ...routing })} />}
        {receipt?.status === 'cancelled' && <Text style={muted}>Phiếu đã hủy: có thể sửa dữ liệu lịch sử của phiếu theo điều kiện cho phép.</Text>}
      </Card>
      <FormField label="Lý do sửa gia hạn / khoản thu" value={form.reason} multiline maxLength={500} editable={!disabled} onChangeText={reason => change({ ...form, reason })} />
      {!!error && <InlineError message={error} />}
      <Button label={renewal ? (collecting ? 'Lưu kỳ gia hạn và lập phiếu thu' : 'Lưu sửa kỳ gia hạn') : 'Lưu sửa kỳ gia hạn & thanh toán'} disabled={disabled} onPress={review} />
    </>}
  </>;
}
