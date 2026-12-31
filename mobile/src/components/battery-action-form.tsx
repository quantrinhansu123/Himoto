import { KeyboardFormScrollView } from './keyboard-form-scroll-view';
import { StagedPhotoPicker } from './staged-photo-picker';
import { guardStagedPhotos, linkStagedPhotos, bindStagedPhotos, unlinkStagedPhotos } from '@/lib/staged-photo-work';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useEffect, useRef, useState } from "react";
import { router, usePreventRemove } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { uuid } from "expo";
import { Text, View } from "react-native";
import { addRentalMonths, batteryPaymentAccounts, BATTERY_COLLECTION_METHODS, type BatteryWorkflowContext, type MobileBatteryAction, type BatteryCollectionMethod } from "../../../shared/mobile-battery";
import { useSession } from "@/providers/session";
import { haptics } from "@/lib/haptics";
import { toast } from "@/components/toast";
import { pendingWrites } from "@/lib/pending-writes";
import { releasePendingOnRejection } from "@/lib/write-error";
import { autoUploadStagedBatteryPhotos } from "@/lib/auto-upload-staged";
import { useTheme, money } from "@/theme";
import { Button, Card, InlineError, KeyValueRow, StatusBadge } from "./ui";
import { CheckboxField, ChoiceField, FormField } from "./form-fields";
import { RentalDateTime } from "./rental-date-time";
import { ShiftNumberField } from "./shift-number-field";
import { ConfirmEdit } from "./editor-sheet";
export function BatteryActionForm({ context, mode, initialRenewalId }: { context: BatteryWorkflowContext; mode: 'renew' | 'collect_renewal' | 'return'; initialRenewalId?: string }) {
  const { api, session } = useSession(), cache = useQueryClient(), theme = useTheme(), contract = context.contract, base = contract.ends_at || contract.starts_at;
  const unpaidRenewals = context.history.filter(e => e.action === 'renew' && Number(e.remaining) > 0);
  const initialEvent = (initialRenewalId ? unpaidRenewals.find(e => e.request_id === initialRenewalId) : undefined) || (mode === 'collect_renewal' && unpaidRenewals.length === 1 ? unpaidRenewals[0] : undefined);
  const [unit, setUnit] = useState(contract.price_unit === 'ngày' ? 'day' : 'month'), [count, setCount] = useState(1), [ends, setEnds] = useState<string | null>(null), [amount, setAmount] = useState<number | null>(() => initialEvent?.remaining ?? null), [touched, setTouched] = useState(() => !!initialEvent), [choice, setChoice] = useState(''), [method, setMethod] = useState<BatteryCollectionMethod>('cash'), [account, setAccount] = useState(''), [now] = useState(() => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 16)), [paidAt, setPaidAt] = useState(now), [returnedAt, setReturnedAt] = useState(now), [received, setReceived] = useState(false), [renewal, setRenewal] = useState(() => initialEvent?.request_id || ''), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [pending, setPending] = useState(false), [error, setError] = useState('');
  const [photosBusy, setPhotosBusy] = useState(false); const photoNamespace = `battery-${contract.id}-${mode}`;
  const [exit, setExit] = useState<(() => void) | null>(null), [leaving, setLeaving] = useState(false);
  const alive = useRef(true), running = useRef(false); useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const dirty = Boolean(note.trim()) || received || touched || Boolean(choice) || ends !== null || count !== 1;
  const prevent = usePreventRemove(!leaving && (busy || pending || dirty), ({ repeat }) => { if (!busy) setExit(() => repeat); });
  const maxCount = unit === 'month' ? 120 : 365;
  const validCount = Number.isInteger(count) && count >= 1 && count <= maxCount, suggested = !validCount ? '' : unit === 'month' ? addRentalMonths(base, count) : new Date(Date.parse(`${base}:00+07:00`) + count * 86400000 + 7 * 3600000).toISOString().slice(0, 16), endsAt = ends ?? suggested;
  const matchingPrice = unit === 'month' && contract.price_unit === 'tháng' || unit === 'day' && contract.price_unit === 'ngày', fee = touched || mode !== 'renew' ? amount : matchingPrice && contract.rent_price !== null && validCount ? contract.rent_price * count : null;
  const accounts = batteryPaymentAccounts(context.accounts, contract.store_id, method), selected = account || (accounts.length === 1 ? String(accounts[0].id) : ''), collecting = mode === 'collect_renewal' || mode === 'renew' && Number(fee) > 0 && choice === 'received';
  const title = mode === 'renew' ? 'Gia hạn pin / sạc' : mode === 'return' ? 'Trả pin / sạc' : 'Thu nợ gia hạn pin / sạc';
  function review() {
    setError('');
    try {
      const trimmedNote = note.trim();
      if (mode === 'return') {
        if (!received) throw Error('Xác nhận đã nhận lại pin / sạc từ khách.');
        void save({ action: 'return', revision: contract.revision, returned_at: returnedAt, note: trimmedNote });
        return;
      }
      if (mode === 'renew' && !validCount) throw Error(`Số kỳ gia hạn phải là số nguyên từ 1 đến ${maxCount} ${unit === 'month' ? 'tháng' : 'ngày'}.`);
      if (mode === 'collect_renewal' && !renewal) throw Error('Chọn khoản gia hạn pin cần thu.');
      if (fee === null || !Number.isSafeInteger(fee) || fee < 0) throw Error('Nhập số tiền gia hạn nguyên không âm.');
      if (mode === 'collect_renewal' && fee <= 0) throw Error('Nhập số tiền thu nợ gia hạn lớn hơn 0.');
      if (mode === 'renew' && (!endsAt || endsAt <= base)) throw Error('Hạn mới phải sau hạn thuê hiện tại.');
      if (mode === 'renew' && fee > 0 && !choice) throw Error('Chọn đã thực nhận hoặc chưa nhận tiền gia hạn.');
      if (collecting && (!fee || !accounts.some(a => Number(a.id) === Number(selected)))) throw Error('Chọn đúng tài khoản thực nhận.');
      const receipt = { method: method as 'cash' | 'transfer' | 'company_transfer', account_id: Number(selected), paid_at: paidAt };
      void save(mode === 'renew' ? { action: 'renew', revision: contract.revision, note: trimmedNote, ends_at: endsAt, amount: fee, ...(collecting ? { receipt } : {}) } : { action: 'collect_renewal', revision: contract.revision, note: trimmedNote, renewal_id: renewal, amount: fee, receipt });
    } catch (cause) { setError((cause as Error).message); }
  }
  async function save(input: MobileBatteryAction) {
    if (!api || !session || running.current || photosBusy) return;
    running.current = true; setBusy(true); setError('');
    const scope = { origin: api.origin, userId: session.user.id, storeId: session.user.allStores ? null : session.user.storeId, allStores: session.user.allStores }, operation = `battery.${mode}:${contract.id}`;
    let reservedKey: string | null = null;
    try {
      await guardStagedPhotos(scope, photoNamespace);
      const intent = await pendingWrites.reserveExclusive(scope, operation, ['update', 'delete', 'renew', 'collect_renewal', 'return'].map(a => `battery.${a}:${contract.id}`), () => uuid.v4().toLowerCase());
      if (!alive.current) return;
      setPending(true);
      if (!intent.created) throw Error('Còn thao tác pin / sạc chưa đối chiếu. Mở Tài khoản để kiểm tra mã gốc.');
      reservedKey = intent.key;
      await linkStagedPhotos(scope, intent.key, photoNamespace);
      const result = await api.batteryAction(String(contract.id), input, intent.key);
      const photoBatchId = await bindStagedPhotos(scope, result.id, intent.key, photoNamespace);
      let photosUploaded = false;
      if (photoBatchId) {
        photosUploaded = await autoUploadStagedBatteryPhotos(api, scope, result.id, intent.key, intent.key, photoBatchId, photoNamespace);
      }
      if (!alive.current) return;
      if (!photoBatchId || photosUploaded) {
        await pendingWrites.complete(scope, operation, intent.key).catch(() => {});
        for (const key of [['batteries'], ['battery'], ['battery-media'], ['battery-telegram'], ['cashbook'], ['cashbook-accounts'], ['cashbook-account'], ['cashbook-account-transactions']]) void cache.invalidateQueries({ queryKey: key });
        setLeaving(true); prevent();
        haptics.success();
        toast.success(mode === 'return' ? 'Đã ghi nhận trả pin / sạc.' : mode === 'collect_renewal' ? 'Đã thu nợ gia hạn pin.' : 'Đã gia hạn pin / sạc.');
        router.replace({ pathname: '/battery/[id]', params: { id: String(result.id) } });
        return;
      }
      setLeaving(true); prevent(); router.replace({ pathname: '/battery-result/[key]', params: { key: intent.key } });
    } catch (cause) {
      if (reservedKey && await releasePendingOnRejection(scope, operation, reservedKey, cause)) {
        await unlinkStagedPhotos(scope, reservedKey, photoNamespace).catch(() => {});
        if (alive.current) setPending(false);
      }
      if (alive.current) setError((cause as Error).message);
    } finally { running.current = false; if (alive.current) setBusy(false); }
  }
  return <SafeAreaView edges={['bottom', 'left', 'right']} style={{ flex: 1, backgroundColor: theme.background }}><KeyboardFormScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 14, maxWidth: 760, width: '100%', alignSelf: 'center' }}>
    <Card style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: '800', flex: 1 }}>{title} · {contract.code}</Text>
        <StatusBadge status={contract.status} />
      </View>
      <KeyValueRow label="Cơ sở" value={contract.store_name} />
      <KeyValueRow label="Khách thuê" value={contract.customer_name} />
      <KeyValueRow label="Sản phẩm" value={contract.battery_name} />
      <KeyValueRow label="Giá hợp đồng" value={contract.rent_price === null ? 'Chưa ghi' : `${money(contract.rent_price)} / ${contract.price_unit}`} />
      <KeyValueRow label="Hạn hiện tại" value={base.replace('T', ' ')} />
      <KeyValueRow label="Công nợ gia hạn" value={money(context.renewal_remaining)} emphasize={context.renewal_remaining > 0} valueColor={context.renewal_remaining > 0 ? theme.danger : theme.text} />
    </Card>
    {mode === 'renew' && <Card style={{ gap: 16 }}><ChoiceField label="Gia hạn theo" value={unit} choices={[{ value: 'month', label: 'Tháng' }, { value: 'day', label: 'Ngày' }]} disabled={busy || pending} onChange={v => { setUnit(v); setEnds(null); setTouched(false); setAmount(null); }} /><ShiftNumberField label="Số kỳ gia hạn" value={count} disabled={busy || pending} onChange={v => { setCount(v as number); setEnds(null); setTouched(false); setAmount(null); }} />{!validCount && <InlineError message={`Nhập số nguyên từ 1 đến ${maxCount} ${unit === 'month' ? 'tháng' : 'ngày'}.`} />}<RentalDateTime label="hạn mới" value={endsAt} disabled={busy || pending} onChange={setEnds} /></Card>}
    {mode === 'collect_renewal' && <ChoiceField label="Khoản gia hạn pin cần thu" value={renewal} choices={unpaidRenewals.map(e => ({ value: e.request_id, label: `${e.ends_at?.replace('T', ' ')} · còn ${money(e.remaining || 0)}` }))} disabled={busy || pending} onChange={v => { setRenewal(v); setAmount(context.history.find(e => e.request_id === v)?.remaining ?? null); setTouched(true); }} />}
    {mode !== 'return' && <Card style={{ gap: 16 }}><ShiftNumberField label={mode === 'renew' ? 'Chi phí gia hạn (VNĐ)' : 'Số tiền thực nhận (VNĐ)'} value={fee} nullable disabled={busy || pending} onChange={v => { setAmount(v); setTouched(true); }} />{mode === 'renew' && Number(fee) > 0 && <ChoiceField label="Tình trạng thu tiền gia hạn" value={choice} choices={[{ value: 'received', label: 'Đã thực nhận tiền gia hạn — ghi phiếu thu cùng lúc lưu' }, { value: 'unpaid', label: 'Chưa nhận tiền — ghi công nợ gia hạn' }]} disabled={busy || pending} onChange={setChoice} />}{collecting && <><ChoiceField label="Hình thức thanh toán" value={method} choices={BATTERY_COLLECTION_METHODS.filter(m => m.value)} disabled={busy || pending} onChange={v => { setMethod(v as BatteryCollectionMethod); setAccount(''); }} /><ChoiceField label="Tài khoản nhận" value={selected} choices={accounts.map(a => ({ value: String(a.id), label: a.label }))} searchable disabled={busy || pending} onChange={setAccount} />{!accounts.length && <InlineError message="Chưa có tài khoản hoạt động phù hợp với hình thức và cơ sở này." />}<RentalDateTime label="thực thu" value={paidAt} disabled={busy || pending} onChange={setPaidAt} /></>}</Card>}
    {mode === 'return' && <Card style={{ gap: 16 }}>{context.renewal_remaining > 0 && <InlineError message={`Hợp đồng còn ${money(context.renewal_remaining)} công nợ gia hạn chưa thu — khoản nợ vẫn tiếp tục được theo dõi sau khi trả pin / sạc.`} />}<RentalDateTime label="nhận lại pin" value={returnedAt} disabled={busy || pending} onChange={setReturnedAt} /><CheckboxField label="Đã nhận lại pin / sạc từ khách" checked={received} disabled={busy || pending} onChange={setReceived} /><Text style={{ color: theme.muted, lineHeight: 24 }}>Thao tác ghi lịch sử nhận lại pin / sạc. Khoản gia hạn chưa thu vẫn được theo dõi riêng trong lịch sử.</Text></Card>}
    <StagedPhotoPicker namespace={photoNamespace} label="Bộ ảnh thao tác pin / sạc" disabled={busy || pending} onBusyChange={setPhotosBusy} />
    <FormField label="Ghi chú" value={note} onChangeText={setNote} multiline maxLength={2000} editable={!busy && !pending} />{!!error && <InlineError message={error} />}<Button label={mode === 'return' ? 'Xác nhận trả pin / sạc' : mode === 'collect_renewal' ? 'Lưu thu nợ gia hạn' : collecting ? 'Lưu và thu tiền gia hạn' : 'Lưu gia hạn'} disabled={pending || photosBusy || (collecting && !accounts.length)} loading={busy} onPress={review} />{pending && !busy && <Button secondary label="Đối chiếu thao tác pin trong Tài khoản" onPress={() => router.push('/(tabs)/account')} />}
    {exit && <ConfirmEdit title="Rời thao tác pin / sạc?" message={pending ? 'Mã gốc vẫn giữ trong Tài khoản để đối chiếu.' : 'Nội dung chưa lưu sẽ mất.'} confirmLabel="Rời màn hình" onCancel={() => setExit(null)} onConfirm={() => { const repeat = exit; setExit(null); setLeaving(true); prevent(); repeat(); }} />}
  </KeyboardFormScrollView></SafeAreaView>;
}
