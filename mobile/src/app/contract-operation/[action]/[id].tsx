import { useEffect, useRef, useState } from 'react';
import { Keyboard, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import {
  BATTERY_SWAP_FEE, BATTERY_SWAP_LOW_PERCENT, CONTRACT_OPERATIONS, CONTRACT_OPERATION_PERMISSIONS, isContractOperation, type ContractOperation,
  type ContractOperationAccount, type ContractOperationContext, type ContractOperationInput,
  type ContractSettlementMode, type ContractSettlementVehicle,
} from '../../../../../shared/mobile-contract-operations';
import { PAYMENT_METHODS, vietnamPaymentTime, type PaymentMethod } from '../../../../../shared/payment-methods';
import { validDraftTime } from '@himoto/mobile-draft-validation';
import { Button, Card, InlineError, KeyValueRow, StateView, StatusBadge } from '@/components/ui';
import { CheckboxField, ChoiceField, FormField } from '@/components/form-fields';
import { KeyboardFormScrollView } from '@/components/keyboard-form-scroll-view';
import { RentalDateTime } from '@/components/rental-date-time';
import { ConfirmEdit } from '@/components/editor-sheet';
import { InlineRecordMedia } from '@/components/inline-record-media';
import { useContractOperation } from '@/hooks/use-contract-operation';
import { useSession } from '@/providers/session';
import { formatMoneyDigits } from '@/lib/write-error';
import { dateTime, money, useTheme } from '@/theme';

type Write = ReturnType<typeof useContractOperation>;
type Context<T extends ContractOperation> = Extract<ContractOperationContext, { action: T }>;

function PaymentFields({ method, onMethod, account, onAccount, accounts, at, onAt, disabled, autoPickFirst = false }: {
  method: PaymentMethod; onMethod: (value: PaymentMethod) => void; account: string; onAccount: (value: string) => void;
  accounts: ContractOperationAccount[]; at: string; onAt: (value: string) => void; disabled: boolean; autoPickFirst?: boolean;
}) {
  const choices = accounts.filter(row => row.method === method).map(row => ({ value: String(row.id), label: row.label }));
  const effectiveAccount = account || (autoPickFirst ? choices[0]?.value ?? '' : choices.length === 1 ? choices[0].value : '');
  return <>
    <RentalDateTime label="thu thực tế" value={at} disabled={disabled} onChange={onAt} />
    <ChoiceField label="Hình thức thanh toán" choices={PAYMENT_METHODS.map(row => ({ ...row }))} value={method}
      disabled={disabled} onChange={value => {
        const nextMethod = value as PaymentMethod;
        onMethod(nextMethod);
        const nextChoices = accounts.filter(row => row.method === nextMethod);
        onAccount(autoPickFirst || nextChoices.length === 1 ? String(nextChoices[0]?.id ?? '') : '');
      }} />
    <ChoiceField label="Tài khoản hoặc két nhận" value={effectiveAccount} choices={choices}
      placeholder={choices.length ? 'Chọn tài khoản đã nhận' : 'Chưa có tài khoản phù hợp'} disabled={disabled || !choices.length}
      onChange={onAccount} searchable />
    {choices.length === 0 && <InlineError message="Chưa có tài khoản / két hoạt động phù hợp với hình thức này." />}
  </>;
}

function Reservation({ data, write }: { data: Context<'no_show' | 'delete_reservation'>; write: Write }) {
  const theme = useTheme(), [reason, setReason] = useState(''), [acknowledged, setAcknowledged] = useState(false), [confirm, setConfirm] = useState(false);
  const deletion = data.action === 'delete_reservation';
  const label = deletion ? 'Xóa hợp đồng cọc' : 'Chốt khách không đến';
  return <Card style={{ gap: 14 }}>
    <View style={{ gap: 2 }}>
      <KeyValueRow label="Tiền giữ xe đã nhận" value={money(data.paid)} emphasize />
      {!!data.appointment && <KeyValueRow label="Hẹn nhận xe" value={dateTime(data.appointment)} />}
    </View>
    <Text style={{ color: theme.muted, lineHeight: 22 }}>{deletion
      ? 'Ẩn hợp đồng giữ xe, giải phóng xe đủ điều kiện và giữ các phiếu đã ghi trong Sổ quỹ.'
      : 'Khoản giữ xe đã nhận được tính vào doanh thu cơ sở. Hệ thống đóng hợp đồng và giải phóng xe đủ điều kiện.'}</Text>
    {data.blocked_reason ? <InlineError message={data.blocked_reason} /> : <>
      {!deletion && <FormField label="Lý do / đối chiếu với khách" value={reason} onChangeText={setReason}
        multiline maxLength={1000} editable={!write.locked} />}
      {!deletion && (
        <CheckboxField
          label="Xác nhận khách không đến nhận xe và đồng ý chốt giữ tiền cọc theo thỏa thuận"
          checked={acknowledged}
          disabled={write.locked}
          onChange={setAcknowledged}
        />
      )}
      <Button label={label} danger={deletion} disabled={write.locked || (!deletion && !acknowledged)} onPress={() => { Keyboard.dismiss(); if (deletion) setConfirm(true); else void write.save({ revision: data.revision, reason: reason.trim() }); }} />
    </>}
    {confirm && <ConfirmEdit title={`${label}?`}
      message={`HĐ ${data.code} · ${money(data.paid)}\n${deletion
        ? 'Xác nhận ẩn hợp đồng và giữ các phiếu đã ghi trong Sổ quỹ.'
        : 'Xác nhận khách không đến và khoản tiền giữ xe được giữ lại theo thỏa thuận.'}`}
      confirmLabel={label} onCancel={() => setConfirm(false)} onConfirm={() => {
        setConfirm(false);
        void write.save({ revision: data.revision, ...(deletion ? {} : { reason: reason.trim() }) });
      }} />}
  </Card>;
}

function Swap({ data, write, initialSwap }: { data: Context<'battery_swap'>; write: Write; initialSwap?: string }) {
  const theme = useTheme(), id = String(data.id);
  const [item, setItem] = useState(''), [selected, setSelected] = useState(initialSwap ?? ''), [mediaBusy, setMediaBusy] = useState(false);
  const target = data.items.find(row => String(row.id) === item) ?? data.items[0];
  const swap = data.swaps.find(row => String(row.id) === (write.receipt?.revision ?? selected));
  const eligible = swap && data.items.some(row => row.id === swap.item_id);
  return <>
    {swap ? <Card style={{ gap: 14 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: '700', flex: 1 }}>Lượt #{swap.id} · {swap.license}</Text>
        <StatusBadge status={swap.status === 'confirmed' ? 'completed' : 'draft'} label={swap.status === 'confirmed' ? 'Đã xác nhận' : 'Bản nháp'} />
      </View>
      {swap.status === 'confirmed' ? <>
        <View style={{ gap: 2 }}>
          <KeyValueRow label="Phần trăm pin" value={`${swap.battery_percent}%`} />
          <KeyValueRow label="Phí đổi pin" value={money(swap.fee)} emphasize />
          <KeyValueRow label="Xác nhận lúc" value={dateTime(swap.confirmed_at ?? '')} />
        </View>
        <Button label="Kiểm tra và gửi Telegram đổi pin" disabled={write.busy || mediaBusy}
          onPress={() => router.push({ pathname: '/contract-telegram/[id]', params: { id, event: `battery-swap:${id}:${swap.id}`, onlyEvent: '1' } })} />
      </> : data.can_write && eligible ? <SwapForm key={swap.id} data={data} swap={swap} write={write} mediaBusy={mediaBusy} />
        : <Text style={{ color: theme.muted }}>Lượt đổi pin đang ở chế độ xem. Kiểm tra xe còn thuê và quyền gia hạn.</Text>}
      <InlineRecordMedia
        target={{ entity: 'contracts', id: Number(id), kind: 'battery_swap', referenceId: swap.id }}
        title="Ảnh biển số, pin & video đổi pin"
        description="Chụp ảnh biển số xe, % pin lúc nhận và quay video đổi pin ngay tại đây."
        defaultCollapsed
        disabled={write.busy}
        onBusyChange={setMediaBusy}
      />
      <Button secondary label="Về danh sách lượt đổi pin" disabled={write.busy || mediaBusy} onPress={() => { setSelected(''); write.clearReceipt(); }} />
    </Card> : <>
      {data.can_write && target && <Card style={{ gap: 12 }}>
        <ChoiceField label="Xe cần đổi pin" value={String(target.id)} choices={data.items.map(row => ({ value: String(row.id), label: `${row.license} · ${row.name}` }))}
          disabled={write.locked} onChange={setItem} />
        <Button label="Ghi nhận lượt đổi pin" disabled={write.locked} onPress={() => { void write.save({ action: 'prepare', item_id: target.id }); }} />
      </Card>}
      {!data.items.length && <Text style={{ color: theme.muted, lineHeight: 24 }}>Có thể đổi pin cho xe điện hoặc xe có hợp đồng pin liên kết đang thuê.</Text>}
      {data.swaps.map(row => <Card key={row.id} style={{ gap: 10 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <Text style={{ color: theme.text, fontWeight: '700', flex: 1 }}>Lượt #{row.id} · {row.license}</Text>
          <StatusBadge status={row.status === 'confirmed' ? 'completed' : 'draft'} label={row.status === 'confirmed' ? 'Đã xác nhận' : 'Chưa xác nhận'} />
        </View>
        {row.status === 'confirmed' && <>
          <KeyValueRow label="Pin & phí" value={`${row.battery_percent}% · Phí ${money(row.fee)}`} />
          {!!row.confirmed_at && <KeyValueRow label="Xác nhận lúc" value={dateTime(row.confirmed_at)} />}
        </>}
        <Button secondary label={row.status === 'draft' && data.can_write ? 'Tiếp tục lượt đổi pin' : 'Xem lượt đổi pin'} disabled={write.busy}
          onPress={() => { write.clearReceipt(); setSelected(String(row.id)); }} />
      </Card>)}
    </>}
  </>;
}

function SwapForm({ data, swap, write, mediaBusy = false }: { data: Context<'battery_swap'>; swap: Context<'battery_swap'>['swaps'][number]; write: Write; mediaBusy?: boolean }) {
  const theme = useTheme(), [percent, setPercent] = useState(''), [note, setNote] = useState('');
  const [collect, setCollect] = useState(false), [method, setMethod] = useState<PaymentMethod>('cash');
  const [selected, setSelected] = useState(''), [at, setAt] = useState(vietnamPaymentTime);
  const [confirm, setConfirm] = useState<ContractOperationInput>(), [error, setError] = useState('');
  const valid = /^\d{1,3}$/.test(percent) && Number(percent) <= 100;
  const fee = valid && Number(percent) < BATTERY_SWAP_LOW_PERCENT ? BATTERY_SWAP_FEE : 0;
  const accounts = data.accounts.filter(row => row.method === method);
  const account = accounts.find(row => String(row.id) === selected) ?? accounts[0];
  function review() {
    Keyboard.dismiss();
    if (!valid || fee && collect && (!account || !validDraftTime(at))) {
      setError('Nhập mức pin từ 0 đến 100 và kiểm tra tài khoản, thời điểm nếu đã thu phí.');
      return;
    }
    setError('');
    void write.save({
      action: 'confirm', id: swap.id, revision: swap.revision, order_revision: data.revision, battery_percent: Number(percent), note,
      ...(fee && collect && account ? { receipt: { method, account_id: account.id, paid_at: at } } : {}),
    });
  }
  return <>
    <FormField label="Phần trăm pin lúc nhận" value={percent} keyboardType="number-pad" maxLength={3}
      editable={!write.locked} onChangeText={value => setPercent(value.replace(/\D/g, ''))} />
    <Text style={{ color: theme.text }}>Phí đổi pin {valid ? money(fee) : 'theo mức pin thực tế'}</Text>
    {fee > 0 && <>
      <CheckboxField label={`Đã nhận phí đổi pin ${money(fee)} (pin dưới ${BATTERY_SWAP_LOW_PERCENT}%)`} checked={collect} disabled={write.locked} onChange={setCollect} />
      {collect && <PaymentFields method={method} onMethod={setMethod} account={selected} onAccount={setSelected} accounts={data.accounts}
        at={at} onAt={setAt} disabled={write.locked} autoPickFirst />}
    </>}
    <FormField label="Pin giao / nhận, ghi chú" value={note} maxLength={1000} multiline editable={!write.locked} onChangeText={setNote} />
    {!!error && <InlineError message={error} />}
    <Button label="Xác nhận đã đổi pin" disabled={write.locked || mediaBusy || !valid} onPress={review} />
    {confirm && <ConfirmEdit title="Xác nhận đã đổi pin?" message={`HĐ ${data.code} · ${swap.license}\nPin lúc nhận ${percent}% · Phí ${money(fee)}${fee ? ` · ${collect ? 'Đã thu' : 'Chưa thu'}` : ''}`}
      confirmLabel="Xác nhận đã đổi pin" onCancel={() => setConfirm(undefined)} onConfirm={() => {
        setConfirm(undefined);
        void write.save(confirm);
      }} />}
  </>;
}

function Settlement({ data, write, initialMode }: {
  data: Context<'payment_settlement'>;
  write: Write;
  initialMode?: ContractSettlementMode;
}) {
  const theme = useTheme(), id = String(data.id), closed = data.status === 'completed';
  const [mode, setMode] = useState<ContractSettlementMode>(closed && initialMode === 'close_unpaid' ? 'partial' : initialMode ?? 'partial');
  const [amount, setAmount] = useState(''), [method, setMethod] = useState<PaymentMethod>('cash');
  const [selected, setSelected] = useState(''), [at, setAt] = useState(vietnamPaymentTime), [note, setNote] = useState('');
  const [vehicles, setVehicles] = useState<Record<number, ContractSettlementVehicle>>({});
  const [confirmed, setConfirmed] = useState(false), [error, setError] = useState(''), [success, setSuccess] = useState('');
  const attempted = useRef<{ mode: ContractSettlementMode; amount: number } | undefined>(undefined);
  const closing = !closed && mode !== 'partial';
  const entered = mode === 'partial' ? amount : mode === 'full' ? String(data.remaining ?? '') : '0';
  const receives = Number(entered) > 0;
  const accounts = data.accounts.filter(row => row.method === method);
  const account = accounts.find(row => String(row.id) === selected) ?? (accounts.length === 1 ? accounts[0] : undefined);
  const current = data.items.flatMap(row => vehicles[row.id]?.revision === row.revision ? [vehicles[row.id]] : []);
  const title = mode === 'partial' ? 'Ghi nhận thanh toán một phần'
    : mode === 'full' ? (closed ? 'Thu đủ công nợ' : 'Thu đủ và đóng hợp đồng') : 'Đóng hợp đồng không thu tiền';
  const text = { color: theme.text, lineHeight: 22 };

  useEffect(() => {
    if (!write.receipt) return;
    const result = attempted.current;
    setSuccess(result?.mode === 'partial' ? `Đã thu ${money(result.amount)}. Tiếp tục theo dõi công nợ.`
      : result?.mode === 'close_unpaid' ? 'Đã đóng hợp đồng, không tạo phiếu thu. Công nợ và tiền cọc tiếp tục được theo dõi.'
        : result?.mode === 'full' ? 'Đã ghi nhận thanh toán toàn bộ công nợ.' : 'Đã đối chiếu thao tác thành công.');
    setConfirmed(false);
    setAmount('');
    setMode('partial');
    setVehicles({});
  }, [write.receipt]);

  function submit() {
    Keyboard.dismiss();
    if (write.locked || !confirmed || data.blocked_reason) return;
    if (!/^(0|[1-9]\d{0,12})$/.test(entered) || data.remaining === null ||
      (mode === 'partial' && (Number(entered) <= 0 || Number(entered) >= data.remaining)) ||
      !validDraftTime(at) || (receives && !account) ||
      (closing && (current.length !== data.items.length || current.some(row => row.status === 'returned' && !validDraftTime(row.returned_at))))) {
      setError('Kiểm tra số tiền, ngày giờ, tài khoản nhận và trạng thái thực tế của từng xe.');
      return;
    }
    setError('');
    setSuccess('');
    attempted.current = { mode, amount: Number(entered) };
    void write.save({
      revision: data.revision, mode, amount: entered, paid_at: at, note: note.trim(), confirmed: true,
      ...(receives && account ? { method, account_id: account.id } : {}),
      ...(closing ? { vehicles_confirmed: true, vehicles: current } : {}),
    });
  }

  return <>
    <Card style={{ gap: 8 }}>
      <KeyValueRow label="Hợp đồng" value={data.code} emphasize />
      <KeyValueRow label="Giá trị hợp đồng" value={data.total === null ? 'Chưa đối chiếu' : money(data.total)} />
      <KeyValueRow label="Đã thanh toán" value={data.paid === null ? 'Chưa đối chiếu' : money(data.paid)} />
      <KeyValueRow label="Công nợ còn lại" value={data.remaining === null ? 'Chưa đối chiếu' : money(data.remaining)} emphasize />
      <KeyValueRow label="Cọc đang giữ" value={money(data.held)} />
    </Card>
    {closed && <Text style={text}>Hợp đồng đã đóng. Có thể tiếp tục thu công nợ; lịch sử đóng được giữ nguyên.</Text>}
    {closed && data.items.length > 0 && <>
      <Text style={text}>Còn {data.items.length} xe chưa trả/thu hồi. Xe tiếp tục bị giữ, không được cho thuê hoặc điều chuyển như xe rảnh.</Text>
      <Button secondary label="Ghi nhận xe đã thu hồi" disabled={write.locked}
        onPress={() => router.push({ pathname: '/recovery-editor/[id]', params: { id } })} />
    </>}
    <Card style={{ gap: 15 }}>
      <Text accessibilityRole="header" style={{ ...text, fontWeight: '700' }}>Chọn cách xử lý</Text>
      <ChoiceField label="Thanh toán" value={mode} choices={[
        { value: 'partial', label: closed ? 'Thanh toán một phần công nợ' : 'Thanh toán một phần · giữ hợp đồng mở' },
        { value: 'full', label: closed ? 'Thanh toán toàn bộ công nợ' : 'Thanh toán toàn bộ · đóng hợp đồng' },
        ...(!closed ? [{ value: 'close_unpaid', label: 'Không thanh toán · vẫn đóng hợp đồng' }] : []),
      ]} disabled={write.locked} onChange={value => { setMode(value as ContractSettlementMode); setConfirmed(false); setError(''); setSuccess(''); }} />
      {mode === 'partial' && <FormField label="Số tiền thanh toán (VNĐ)" value={formatMoneyDigits(amount)} keyboardType="number-pad"
        maxLength={17} editable={!write.locked} onChangeText={value => { setAmount(value.replace(/\D/g, '').slice(0, 13)); setConfirmed(false); }} />}
      {mode === 'full' && <Text style={text}>Thu đúng số tiền còn lại: {data.remaining === null ? 'Chưa đối chiếu' : money(data.remaining)}. {closed ? 'Giữ nguyên ngày đóng trước đó.' : 'Sau khi ghi nhận, hợp đồng chuyển sang Đã đóng.'}</Text>}
      {mode === 'close_unpaid' && <Text style={text}>Số tiền thu lần này: 0 đ. Không tạo phiếu thu, không miễn nợ và không ghi tăng doanh thu. Công nợ hiện có và tiền cọc giữ nguyên.</Text>}
      {closing && <View style={{ gap: 12 }}>
        <Text accessibilityRole="header" style={{ ...text, fontWeight: '700' }}>Xác nhận trạng thái xe trước khi đóng</Text>
        {data.items.length ? data.items.map(row => <View key={row.id} style={{ gap: 10 }}>
          <ChoiceField label={row.license || row.name} value={vehicles[row.id]?.revision === row.revision ? vehicles[row.id].status : ''} placeholder="Chọn trạng thái thực tế"
            choices={[{ value: 'with_customer', label: 'Xe còn ở khách · tiếp tục theo dõi thu hồi' }, { value: 'returned', label: 'Xe đã trả / thu hồi về cơ sở' }]}
            disabled={write.locked} onChange={status => {
              setVehicles(previous => ({ ...previous, [row.id]: { item_id: row.id, revision: row.revision,
                status: status as ContractSettlementVehicle['status'], ...(status === 'returned' ? { returned_at: at } : {}) } }));
              setConfirmed(false);
            }} />
          {vehicles[row.id]?.revision === row.revision && vehicles[row.id].status === 'returned' &&
            <RentalDateTime label="thực tế trả / thu hồi" disabled={write.locked} value={vehicles[row.id].returned_at ?? ''}
              onChange={returned_at => {
                setVehicles(previous => ({ ...previous, [row.id]: { ...previous[row.id], returned_at } }));
                setConfirmed(false);
              }} />}
        </View>) : <Text style={text}>Đã ghi nhận trả/thu hồi đủ xe. Xác nhận bên dưới để đóng hợp đồng.</Text>}
        <Text style={text}>Đóng hợp đồng không tự xác nhận xe đã trả. Xe còn ở khách tiếp tục bị giữ cho đến khi ghi nhận thu hồi thực tế.</Text>
      </View>}
      <RentalDateTime label={receives ? 'thanh toán' : 'đóng hợp đồng'} value={at} disabled={write.locked} onChange={setAt} />
      {receives && <>
        <ChoiceField label="Hình thức thanh toán" choices={PAYMENT_METHODS.map(row => ({ ...row }))} value={method} disabled={write.locked}
          onChange={value => { setMethod(value as PaymentMethod); setSelected(''); setConfirmed(false); }} />
        <ChoiceField label="Tài khoản nhận" choices={accounts.map(row => ({ value: String(row.id), label: row.label }))}
          value={account ? String(account.id) : ''} placeholder="Chọn tài khoản nhận" disabled={write.locked}
          onChange={value => { setSelected(value); setConfirmed(false); }} />
        {!accounts.length && <InlineError message="Chưa có tài khoản nhận phù hợp với hình thức và cơ sở hợp đồng." />}
      </>}
      <FormField label="Ghi chú" value={note} onChangeText={setNote} multiline maxLength={1000} editable={!write.locked} />
      <CheckboxField label={(receives ? 'Tôi đã kiểm tra tiền thực nhận và xác nhận ghi phiếu thu.'
        : 'Tôi xác nhận đóng mà không thu tiền; tiếp tục theo dõi toàn bộ công nợ còn lại.') + (closing ? ' Tôi xác nhận đóng hợp đồng.' : '')}
        checked={confirmed} disabled={write.locked} onChange={setConfirmed} />
    </Card>
    {!!data.blocked_reason && <Text style={text}>{data.blocked_reason}</Text>}
    {!!error && <InlineError message={error} />}
    {!!success && <Text style={{ ...text, color: theme.success }} accessibilityLiveRegion="polite">{success}</Text>}
    <Button secondary label="Đóng cửa sổ" disabled={write.busy} onPress={() => router.back()} />
    <Button secondary label="Lịch sử / thu chi khác" disabled={write.locked} onPress={() =>
      router.push({ pathname: '/payment/[id]', params: { id, purpose: 'extra', fromMenu: '1' } })} />
    <Button label={title} loading={write.busy} disabled={write.locked || !!data.blocked_reason || !confirmed ||
      (closing && current.length !== data.items.length) || (receives && !accounts.length)} onPress={submit} />
  </>;
}

function Operation({ id, action, swapId, initialMode }: { id: string; action: ContractOperation; swapId?: string; initialMode?: ContractSettlementMode }) {
  const theme = useTheme(), write = useContractOperation(id, action), data = write.query.data;
  const settlement = action === 'payment_settlement';
  const receipt = write.receipt && action !== 'battery_swap' && !settlement;
  const telegramParams = {
    id,
    ...(action === 'no_show' ? { eventKind: 'reservation' } : {}),
  };
  return <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
    <Stack.Screen options={{ title: settlement ? 'Thanh toán & đóng hợp đồng' : CONTRACT_OPERATIONS[action] }} />
    <KeyboardFormScrollView contentContainerStyle={{ padding: 20, paddingBottom: 40, gap: 16, width: '100%', maxWidth: 760, alignSelf: 'center' }}>
      {!!data && !settlement && <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 21, fontWeight: '800' }}>HĐ {data.code}</Text>}
      {!!write.error && <InlineError message={write.error} />}
      {!!write.notice && <Text style={{ color: theme.text }} accessibilityLiveRegion="polite">{write.notice}</Text>}
      {write.pending.isError && <StateView title="Chưa kiểm tra được mã lần trước" message={write.pending.error.message} retry={() => { void write.pending.refetch(); }} />}
      {!!write.pending.data && <Card style={{ gap: 10 }}>
        <Text style={{ color: theme.text }} selectable>Mã thao tác {write.pending.data}</Text>
        <Button label="Đối chiếu với máy chủ" loading={write.busy} onPress={() => { void write.resolve(); }} />
      </Card>}
      {receipt ? <Card style={{ gap: 12 }}>
        <Text style={{ color: theme.success, fontWeight: '700' }} accessibilityLiveRegion="polite">Đã ghi nhận {CONTRACT_OPERATIONS[action].toLowerCase()}.</Text>
        <Button label={action === 'delete_reservation' ? 'Về danh sách hợp đồng' : 'Mở hợp đồng'}
          onPress={() => action === 'delete_reservation' ? router.dismissTo('/(tabs)/contracts')
            : router.dismissTo({ pathname: '/record/[kind]/[id]', params: { kind: 'contracts', id } })} />
        {action !== 'delete_reservation' && <Button secondary label="Gửi Telegram hợp đồng"
          onPress={() => router.push({ pathname: '/contract-telegram/[id]', params: telegramParams })} />}
      </Card> : <>
        {write.query.isPending && <StateView title="Đang tải dữ liệu hợp đồng" loading />}
        {write.query.isError && <StateView title="Chưa mở được thao tác" message={write.query.error.message} retry={() => { void write.query.refetch(); }} />}
        {data?.action === 'battery_swap' && <Swap data={data} write={write} initialSwap={swapId} />}
        {data?.action === 'payment_settlement' && <Settlement data={data} write={write} initialMode={initialMode} />}
        {(data?.action === 'no_show' || data?.action === 'delete_reservation') && <Reservation data={data} write={write} />}
        {data && action !== 'delete_reservation' && action !== 'battery_swap' && !settlement && <Button secondary label="Gửi Telegram hợp đồng" disabled={write.busy}
          onPress={() => router.push({ pathname: '/contract-telegram/[id]', params: telegramParams })} />}
        {data && !settlement && <Button secondary label="Tải lại dữ liệu" loading={write.query.isRefetching} disabled={write.busy}
          onPress={() => { void write.query.refetch(); }} />}
      </>}
    </KeyboardFormScrollView>
  </SafeAreaView>;
}

export default function Route() {
  const { id, action, swapId, mode } = useLocalSearchParams<{ id: string; action: string; swapId?: string; mode?: string }>(), { api, session } = useSession();
  const permissions = session?.user.permissions ?? [];
  const initialMode: ContractSettlementMode | undefined = mode === 'partial' || mode === 'full' || mode === 'close_unpaid' ? mode : undefined;
  if (!api || !session || !isContractOperation(action) || !/^[1-9]\d{0,14}$/.test(id) || !permissions.includes('contracts.read') ||
    action !== 'battery_swap' && !permissions.includes(CONTRACT_OPERATION_PERMISSIONS[action])) return <StateView title="Không mở được thao tác hợp đồng" />;
  return <Operation key={`${api.origin}:${session.user.id}:${session.user.storeId}:${session.user.allStores}:${id}:${action}:${swapId ?? ''}:${initialMode ?? ''}`}
    id={id} action={action} swapId={swapId} initialMode={initialMode} />;
}
