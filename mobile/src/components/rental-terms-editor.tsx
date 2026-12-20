import { useRef, useState } from 'react';
import { Keyboard, Text, View, type ScrollViewInstance } from 'react-native';
import { Stack, router, usePreventRemove } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { MobileRentalTerms, MobileRentalTermsInput } from '../../../shared/mobile-rental-terms';
import { validDraftTime } from '../../../shared/mobile-draft-validation';
import { addRentalDays, rentalDayCount } from '../../../shared/rental-time';
import { canAdjustIssuedRentalWindow } from '../../../shared/access-permissions';
import { useSession } from '@/providers/session';
import { useRentalTermsWrite } from '@/hooks/use-rental-terms-write';
import { parseVietnamLocalDateTime } from '@/lib/write-error';
import { money, useTheme } from '@/theme';
import { Button, Card, InlineError, StateView } from './ui';
import { ChoiceField, FormField } from './form-fields';
import { RentalDateTime } from './rental-date-time';
import { KeyboardFormScrollView } from './keyboard-form-scroll-view';
import { ConfirmEdit } from './editor-sheet';

export function RentalTermsEditor({ id }: { id: string }) {
  const write = useRentalTermsWrite(id);
  const [dirty, setDirty] = useState(false);
  const [exit, setExit] = useState<(() => void) | null>(null);
  const disablePrevention = usePreventRemove(write.busy || dirty && !write.proof, ({ repeat }) => setExit(() => repeat));
  const profile = write.query.data?.profile;
  const close = () => {
    if (router.canGoBack()) router.back();
    else router.dismissTo({ pathname: '/record/[kind]/[id]', params: { kind: 'contracts', id } });
  };
  return <>
    <Stack.Screen options={{ title: 'Sửa tiền / ngày thuê' }} />
    {write.key || !profile ? <>
      {write.key ? <Card style={{ margin: 16, gap: 12 }}>
        {!!write.error && <InlineError message={write.error} />}
        {write.proof
          ? <><Text>Đã lưu tiền / ngày thuê.</Text><Button label="Đóng" loading={write.busy} onPress={() => void write.acknowledge(disablePrevention, close)} /></>
          : <><Text selectable>Mã lần sửa: {write.key}</Text><Button label="Đối chiếu kết quả sửa tiền / ngày thuê" loading={write.busy} onPress={() => void write.resolve()} /></>}
      </Card> : <StateView title={write.query.isPending ? 'Đang tải tiền và ngày thuê hiện tại…' : 'Chưa tải được tiền / ngày thuê'}
        loading={write.query.isPending} message={write.query.error?.message} retry={write.query.isError ? () => void write.query.refetch() : undefined} />}
    </> : <RentalTermsForm key={profile.revision} initial={profile} disabled={write.busy} serverError={write.error} notice={write.notice}
      onDirty={setDirty} onClose={close} onSave={input => void write.save(input, () => { disablePrevention(); close(); })} />}
    {exit && <ConfirmEdit title="Rời màn sửa tiền / ngày thuê?" message="Nội dung chưa gửi sẽ mất khi rời màn."
      confirmLabel="Rời màn sửa tiền / ngày thuê" busy={write.busy} onCancel={() => setExit(null)}
      onConfirm={() => { if (!write.busy) { setExit(null); disablePrevention(); exit(); } }} />}
  </>;
}

function defaults(initial: MobileRentalTerms, line: MobileRentalTerms['items'][number]): MobileRentalTermsInput {
  return { revision: initial.revision, item_id: line.id, item_revision: line.revision,
    start_at: line.start_at, end_at: line.end_at, unit_price: line.unit_price === null ? '' : String(line.unit_price),
    total_amount: String(initial.total_amount), reason: '' };
}

function RentalTermsForm({ initial, disabled, serverError, notice, onDirty, onSave, onClose }: {
  initial: MobileRentalTerms; disabled: boolean; serverError: string; notice: string;
  onDirty: (value: boolean) => void; onSave: (input: MobileRentalTermsInput) => void; onClose: () => void;
}) {
  const theme = useTheme();
  const editTime = canAdjustIssuedRentalWindow(useSession().session?.user);
  const scroll = useRef<ScrollViewInstance>(null);
  const defaultItem = initial.items.find(i => !i.completed_at) || initial.items[0];
  const [input, setInput] = useState(() => defaultItem ? defaults(initial, defaultItem) : null);
  const [daysDraft, setDaysDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const line = initial.items.find(i => i.id === input?.item_id);
  const muted = { color: theme.muted, fontSize: 13, lineHeight: 19 };
  function change(next: MobileRentalTermsInput) {
    if (disabled) return;
    setInput(next);
    onDirty(Boolean(defaultItem && JSON.stringify(next) !== JSON.stringify(defaults(initial, defaultItem))));
    setError('');
  }
  function submit() {
    if (!input || !line || disabled) return;
    Keyboard.dismiss();
    const start = parseVietnamLocalDateTime(input.start_at);
    const end = parseVietnamLocalDateTime(input.end_at);
    const currentRate = String(line.unit_price ?? '');
    const unit_price = input.unit_price === currentRate ? '' : input.unit_price;
    const reason = input.reason.trim();
    const message = !reason ? 'Nhập lý do sửa tiền / ngày thuê rồi bấm Lưu.'
      : !validDraftTime(input.start_at) || !validDraftTime(input.end_at) || end <= start ? 'Nhập thời gian hợp lệ; hẹn trả phải sau ngày nhận xe.'
      : (input.start_at !== line.start_at || input.end_at !== line.end_at) && line.completed_at && start >= Date.parse(line.completed_at)
        ? 'Ngày nhận phải trước thời điểm xe đã thực tế trả.'
      : !/^(0|[1-9]\d{0,12})$/.test(input.total_amount) || unit_price && !/^(0|[1-9]\d{0,12})$/.test(unit_price)
        ? 'Nhập số tiền nguyên VNĐ từ 0 đến 9.999.999.999.999.' : '';
    if (message) {
      setError(message);
      scroll.current?.scrollToEnd({ animated: true });
      return;
    }
    setError('');
    onSave({ ...input, unit_price, reason });
  }

  const total = input && /^\d+$/.test(input.total_amount) ? Number(input.total_amount) : null;
  const overpaid = total !== null && total !== initial.total_amount && initial.paid_amount !== null && total < initial.paid_amount;
  const footer = <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, padding: 12, backgroundColor: theme.surface, borderTopWidth: 1, borderColor: theme.border }}>
    <Button size="sm" secondary label="Đóng" disabled={disabled} onPress={onClose} />
    <Button size="sm" label="Lưu tiền / ngày thuê" loading={disabled} disabled={!line || disabled} onPress={submit} />
  </View>;
  return <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
    <KeyboardFormScrollView ref={scroll} footer={footer} contentContainerStyle={{ padding: 16, gap: 12, maxWidth: 760, width: '100%', alignSelf: 'center' }}>
      <Text style={muted}>{initial.code}</Text>
      <View style={{ alignItems: 'flex-start' }}>
        <Button size="sm" secondary label="Sửa tiền cọc / chia khoản đã thu" disabled={disabled} onPress={() =>
          router.push({ pathname: '/contract-correction/[kind]/[id]', params: { kind: 'receipts', id: String(initial.id) } })} />
      </View>
      {input && line ? <Card style={{ gap: 12, padding: 12 }}>
        <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: '700' }}>Thông tin cần sửa</Text>
        <ChoiceField label="Xe trong hợp đồng" mode="modal" value={String(line.id)} disabled={disabled}
          choices={initial.items.map(item => ({ value: String(item.id), label: `${item.license || `Xe #${item.vehicle_id}`}${item.completed_at ? ' · Đã trả' : ''}` }))}
          onChange={value => {
            const selected = initial.items.find(i => String(i.id) === value);
            if (!selected) return;
            setDaysDraft(null);
            change({ ...defaults(initial, selected), total_amount: input.total_amount, reason: input.reason });
          }} />
        <RentalDateTime label="bắt đầu thuê" combinedLabel="Ngày giờ bắt đầu thuê *" value={input.start_at} disabled={disabled || !editTime}
          onChange={start_at => { setDaysDraft(null); change({ ...input, start_at }); }} />
        <RentalDateTime label="hẹn trả" combinedLabel="Ngày giờ hẹn trả *" value={input.end_at} disabled={disabled || !editTime}
          onChange={end_at => { setDaysDraft(null); change({ ...input, end_at }); }} />
        <FormField label="Số ngày thuê" value={daysDraft ?? rentalDayCount(input.start_at, input.end_at)} keyboardType="number-pad" maxLength={4}
          editable={!disabled && editTime} onChangeText={value => {
            const days = value.replace(/\D/g, '');
            setDaysDraft(days);
            const end_at = addRentalDays(input.start_at, days);
            if (end_at) change({ ...input, end_at });
          }} />
        {!editTime && <Text style={muted}>Chỉ quản lý được sửa thời gian thuê sau khi hợp đồng đã phát hành.</Text>}
        <FormField label="Đơn giá áp dụng (VNĐ)" value={input.unit_price} keyboardType="number-pad" maxLength={13} editable={!disabled}
          placeholder="Để trống để giữ đơn giá hiện tại" onChangeText={v => change({ ...input, unit_price: v.replace(/\D/g, '') })}
          hint="Theo đơn vị thuê của hợp đồng. Để trống nếu chỉ sửa ngày hoặc tổng tiền." />
        <FormField label="Tổng tiền thuê hợp đồng (gồm phí đã cộng, không gồm cọc)" value={input.total_amount}
          keyboardType="number-pad" maxLength={13} editable={!disabled} onChangeText={v => change({ ...input, total_amount: v.replace(/\D/g, '') })}
          hint={`Hiện tại: ${money(initial.total_amount)}. Đơn giá hoặc số ngày thay đổi không tự ghi đè tổng tiền thỏa thuận.`} />
        <FormField label="Lý do sửa *" value={input.reason} multiline maxLength={500} editable={!disabled}
          onChangeText={reason => change({ ...input, reason })} placeholder="Ví dụ: Nhập nhầm đơn giá, sửa theo giá đã thỏa thuận với khách"
          hint="Bắt buộc nhập lý do để lưu thay đổi số tiền / ngày thuê." />
        <Text style={muted}>Lưu lịch sử trước–sau và người sửa. Phiếu thu/chi, tiền cọc, trạng thái và cơ sở xe giữ nguyên. Tin Telegram đã gửi nằm trong lịch sử để đối chiếu; bản xem trước sẽ dùng thông tin đã sửa.</Text>
        {overpaid && <InlineError message={`Đã thu ${money(initial.paid_amount)}, cao hơn tiền thuê sau sửa. Cần đối chiếu khoản thu dư trong Sổ quỹ; thao tác này không tạo phiếu hoàn tiền.`} />}
      </Card> : <StateView title="Hợp đồng chưa có dòng xe để sửa" />}
      {!!(error || serverError) && <InlineError message={error || serverError} />}
      {!!notice && <Text accessibilityLiveRegion="polite" style={muted}>{notice}</Text>}
    </KeyboardFormScrollView>
  </SafeAreaView>;
}
