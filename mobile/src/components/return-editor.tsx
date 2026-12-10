import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import { CollapsibleList } from './collapsible-list';
import { useEffect, useRef, useState } from 'react';
import { Keyboard, Linking, Pressable, RefreshControl, Text, View, type ScrollViewInstance } from 'react-native';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RefundQrReader } from './refund-qr-reader';
import { gpsMapLink } from '../../../shared/gps';
import { mergeMobileRefundRecipient } from '../../../shared/mobile-refund-qr';
import type { MobileReturnPreview, MobileReturnPreviewInput } from '../../../shared/mobile-returns';
import type { MobileReturnReceiptMethod, MobileReturnSettlementInput, MobileReturnSettlementPreview } from '../../../shared/mobile-return-settlement';
import { useSession } from '@/providers/session';
import { useReturnWrite } from '@/hooks/use-return-write';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { formatMoneyDigits } from '@/lib/write-error';
import { InlineRecordMedia } from './inline-record-media';
import {
  earlyEstimateText,
  emptyReturnMoney,
  estimateReturnLine,
  lateEstimateText,
  newReturnLine,
  returnFeeInput,
  returnLocalTime,
  returnSettlementInput,
  syncReturnLineTiming,
  type ReturnLineDraft,
  type ReturnMoneyDraft,
  type ReturnReceiptDraft,
} from '@/lib/return-form';
import { dateTime, money, useTheme } from '@/theme';
import { Button, Card, InfoBanner, InlineError, KeyValueRow, StateView } from './ui';
import { FormField, ChoiceField } from './form-fields';
import { RentalDateTime } from './rental-date-time';
import { ConfirmEdit } from './editor-sheet';

const methods = [
  { value: 'cash', label: 'Tiền mặt' },
  { value: 'transfer', label: 'CK tài khoản cá nhân' },
  { value: 'company_transfer', label: 'CK tài khoản công ty' },
];
const kinds = [
  { value: 'late_fee', label: 'Đã thu phí quá hạn' },
  { value: 'repair_fee', label: 'Đã thu tiền sửa chữa' },
  { value: 'rental_debt', label: 'Đã thu công nợ thuê xe' },
];
const quickCollectionDefs: { kind: ReturnReceiptDraft['kind']; title: string; toggleLabel: string }[] = [
  { kind: 'late_fee', title: 'Phí quá hạn', toggleLabel: 'Đã thu phí quá hạn' },
  { kind: 'repair_fee', title: 'Phí sửa chữa', toggleLabel: 'Đã thu tiền sửa chữa' },
  { kind: 'rental_debt', title: 'Công nợ tiền thuê', toggleLabel: 'Đã thu công nợ thuê xe' },
];

/** Explicit visible 1-tap option button matching Web ReturnSettlementFields radio/checkbox controls (never collapses into a dropdown). */
function SettlementOption({
  label,
  selected,
  disabled,
  onPress,
}: {
  label: string;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected, disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 12,
        minHeight: 48,
        borderRadius: 10,
        borderWidth: selected ? 1.5 : 1,
        borderColor: selected ? theme.primary : theme.border,
        backgroundColor: selected ? theme.tint : theme.surface,
        opacity: disabled ? 0.5 : pressed ? 0.72 : 1,
      })}
    >
      <View
        style={{
          width: 18,
          height: 18,
          borderRadius: 9,
          borderWidth: 2,
          borderColor: selected ? theme.primary : theme.muted,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {selected && <View style={{ width: 9, height: 9, borderRadius: 4.5, backgroundColor: theme.primary }} />}
      </View>
      <Text
        style={{
          color: selected ? theme.primary : theme.text,
          fontSize: 14,
          fontWeight: selected ? '700' : '500',
          lineHeight: 20,
          flex: 1,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function ReturnVehicleGps({vehicleId}: {vehicleId: number}) {
  const {api, session} = useSession();
  const allowed = Boolean(api && session?.user.permissions.includes('vehicles.read'));
  const query = useQuery({
    queryKey: ['return-vehicle-gps', api?.origin, session?.user.id, session?.user.storeId, vehicleId],
    queryFn: ({signal}) => api!.vehicleProfile(String(vehicleId), signal),
    enabled: allowed,
    retry: false,
  });
  const [error, setError] = useState('');
  if (!allowed) return null;
  const gps = query.data?.gps;
  const link = gps && gpsMapLink(gps.lastLatitude, gps.lastLongitude);
  return <Card style={{gap: 6}}>
    <KeyValueRow label="Vị trí GPS gần nhất" value={gps?.positionRecordedAt ? dateTime(gps.positionRecordedAt) : 'Chưa có vị trí'} />
    {link && <Button size="sm" secondary label="Mở vị trí xe trên bản đồ"
      onPress={() => void Linking.openURL(link).catch(() => setError('Thiết bị chưa mở được bản đồ.'))} />}
    {error && <InlineError message={error} />}
  </Card>;
}

export function ReturnEditor({ id }: { id: string }) {
  const { session, api } = useSession();
  if (!api || !session || !/^[1-9]\d{0,14}$/.test(id) || !session.user.permissions.includes('contracts.read') || !session.user.permissions.includes('contracts.return'))
    return <StateView title="Không mở được trả xe" message="Tài khoản cần quyền xem hợp đồng và trả/đổi xe." />;
  return <ReturnForm key={[api.origin, session.token, session.user.storeId, session.user.allStores, session.user.permissions.join(','), id].join(':')} id={id} />;
}

function ReturnForm({ id }: { id: string }) {
  const { api, session } = useSession(), theme = useTheme(), reducedMotion = useReducedMotion(), scroll = useRef<ScrollViewInstance>(null);
  const [page, setPage] = useState(1), [step, setStep] = useState(0), [lines, setLines] = useState<ReturnLineDraft[]>([]), [lineIndex, setLineIndex] = useState(0);
  const autoPicked = useRef(false);
  const [autoPickedLineId, setAutoPickedLineId] = useState<number | null>(null);
  const [lineTouched, setLineTouched] = useState(false);
  const [fees, setFees] = useState<MobileReturnPreview | null>(null), [feeInput, setFeeInput] = useState<MobileReturnPreviewInput | null>(null);
  const [receipts, setReceipts] = useState<ReturnReceiptDraft[]>([]), [receiptIndex, setReceiptIndex] = useState(0);
  const [rentalRefund, setRentalRefund] = useState<ReturnMoneyDraft | null>(null), [depositRefund, setDepositRefund] = useState<ReturnMoneyDraft | null>(null);
  const [depositRefundTransfer, setDepositRefundTransfer] = useState<ReturnMoneyDraft | null>(null);
  const [deferredRecipient, setDeferredRecipient] = useState({ bank: '', recipientAccount: '', recipientName: '' });
  const [review, setReview] = useState<MobileReturnSettlementPreview | null>(null), [reviewInput, setReviewInput] = useState<MobileReturnSettlementInput | null>(null);
  const [previewing, setPreviewing] = useState(false), [error, setError] = useState(''), [confirm, setConfirm] = useState(false), [resolving, setResolving] = useState(false);
  const alive = useRef(true), running = useRef(false), abort = useRef<AbortController | null>(null);
  const hasUserChanges = (lines.length > 0 && (lineTouched || lines.length !== 1 || lines[0].vehicle.id !== autoPickedLineId)) || receipts.length > 0 || !!rentalRefund || !!depositRefund || !!depositRefundTransfer;
  const action = useReturnWrite(id, hasUserChanges);
  const query = useQuery({
    queryKey: ['return-preparation', session?.user.id, session?.user.storeId, session?.user.allStores, id, page],
    queryFn: ({ signal }) => api!.returnPreparation(id, page, signal), enabled: !!api && action.checked && !action.key, placeholderData: keepPreviousData,
    staleTime: 30_000, gcTime: 300_000, refetchOnWindowFocus: false, refetchOnReconnect: false
  });
  const [mediaBusy, setMediaBusy] = useState(false);
  const data = query.data, locked = mediaBusy || previewing || action.busy || !action.checked || !!action.key;
  const pull = usePullToRefresh(query.refetch);
  const [qrPending, setQrPending] = useState<Record<string, boolean>>({});
  useEffect(() => { alive.current = true; return () => { alive.current = false; abort.current?.abort(); }; }, []);
  // Auto-select single available vehicle and jump straight to Step 1 matching Web ContractRowReturnDialog.tsx:80-81.
  useEffect(() => {
    if (!data || autoPicked.current || lines.length > 0) return;
    const available = data.items.rows.filter(r => r.available && !r.completedAt);
    if (data.items.total === 1 && available.length === 1) {
      autoPicked.current = true;
      const created: ReturnLineDraft = { ...newReturnLine(available[0]), returnedAt: '' };
      const timer = setTimeout(() => {
        setAutoPickedLineId(available[0].id);
        setLines(prev => (prev.length === 0 ? [created] : prev));
        setStep(prev => (prev === 0 ? 1 : prev));
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [data, lines.length]);
  const top = () => { Keyboard.dismiss(); scroll.current?.scrollTo({ y: 0, animated: !reducedMotion }); };
  function clearReview() { setReview(null); setReviewInput(null); setError(''); }
  function editLine(patch: Partial<ReturnLineDraft>) {
    if (locked) return;
    setLineTouched(true);
    setLines(rows => rows.map((row, i) => i === lineIndex ? { ...row, ...patch } : row));
    setFees(null); setFeeInput(null); clearReview();
  }
  function changeReturnedAt(nextReturnedAt: string) {
    if (locked) return;
    setLineTouched(true);
    setLines(rows => rows.map((row, i) => i === lineIndex ? syncReturnLineTiming(row, nextReturnedAt, Boolean(data?.ownership)) : row));
    setFees(null); setFeeInput(null); clearReview();
  }
  function applyReceipts(nextReceipts: ReturnReceiptDraft[]) {
    setReceipts(nextReceipts);
    if (depositRefund && fees) {
      const nextCollected = nextReceipts.reduce((sum, row) => sum + (/^\d+$/.test(row.amount || '') ? Number(row.amount) : 0), 0);
      const nextOffset = nextReceipts.filter(row => row.method === 'deposit_offset').reduce((sum, row) => sum + (/^\d+$/.test(row.amount || '') ? Number(row.amount) : 0), 0);
      const nextEffectiveDeposit = Math.max(fees.after.depositHeld - nextOffset, 0);
      const nextRemaining = fees.after.rentalRemaining !== null ? Math.max(fees.after.rentalRemaining - nextCollected, 0) : null;
      if (!fees.after.closesRental || nextRemaining !== 0 || nextEffectiveDeposit <= 0) {
        setDepositRefund(null);
        setDepositRefundTransfer(null);
        setQrPending(old => ({ ...old, 'Hoàn cọc cho khách': false }));
      }
    }
    clearReview();
  }
  function defaultMoney(suggestedAmount = '', preferTransfer = false): ReturnMoneyDraft {
    const preferredMethod: ReturnMoneyDraft['method'] = preferTransfer
      ? (data?.accounts.some(row => row.method === 'transfer') ? 'transfer' : 'cash')
      : (data?.accounts.some(row => row.method === 'cash') ? 'cash' : 'transfer');
    const first = data?.accounts.find(row => row.method === preferredMethod) ?? data?.accounts[0];
    return {
      ...emptyReturnMoney(),
      amount: suggestedAmount,
      method: (first?.method ?? preferredMethod) as ReturnMoneyDraft['method'],
      account: String(first?.id ?? ''),
    };
  }
  function selectQuickReceiptMode(kind: ReturnReceiptDraft['kind'], mode: 'none' | 'offset' | 'cash_bank', suggestedAmount: number) {
    if (locked) return;
    const existingIdx = receipts.findIndex(r => r.kind === kind);
    if (mode === 'none') {
      if (existingIdx >= 0) {
        applyReceipts(receipts.filter((_, idx) => idx !== existingIdx));
        setReceiptIndex(0);
      }
      return;
    }
    if (mode === 'offset') {
      const otherOffsets = receipts.reduce((sum, r, idx) => sum + (idx !== existingIdx && r.method === 'deposit_offset' && /^\d+$/.test(r.amount || '') ? Number(r.amount) : 0), 0);
      const available = Math.max((fees?.after.depositHeld ?? 0) - otherOffsets, 0);
      const chosenAmount = suggestedAmount > 0 ? Math.min(suggestedAmount, available > 0 ? available : suggestedAmount) : available;
      const nextRow: ReturnReceiptDraft = {
        ...emptyReturnMoney(),
        amount: chosenAmount > 0 ? String(chosenAmount) : '',
        method: 'deposit_offset',
        account: '0',
        kind,
      };
      if (existingIdx >= 0) {
        applyReceipts(receipts.map((r, idx) => idx === existingIdx ? nextRow : r));
        setReceiptIndex(existingIdx);
      } else {
        applyReceipts([...receipts, nextRow]);
        setReceiptIndex(receipts.length);
      }
      return;
    }
    const nextRow: ReturnReceiptDraft = {
      ...defaultMoney(suggestedAmount > 0 ? String(suggestedAmount) : '', true),
      kind,
    };
    if (existingIdx >= 0) {
      if (receipts[existingIdx].method !== 'deposit_offset') return;
      applyReceipts(receipts.map((r, idx) => idx === existingIdx ? nextRow : r));
      setReceiptIndex(existingIdx);
    } else {
      applyReceipts([...receipts, nextRow]);
      setReceiptIndex(receipts.length);
    }
  }
  async function calculateFees() {
    if (!api || !data || locked || running.current) return;
    Keyboard.dismiss(); setError('');
    try {
      const input = returnFeeInput(data, lines); running.current = true; setPreviewing(true); abort.current = new AbortController();
      const result = await api.returnPreview(id, input, abort.current.signal); if (!alive.current) return;
      setFees(result); setFeeInput(input); clearReview(); setStep(2); top();
    } catch (cause) { if (alive.current) { setError((cause as Error).message); top(); } }
    finally { running.current = false; if (alive.current) setPreviewing(false); }
  }
  async function calculateSettlement(acknowledged = false) {
    if (!api || !data || !fees || !feeInput || locked || running.current) return;
    if (Object.values(qrPending).some(Boolean)) { setError('Còn ảnh QR chưa lưu. Lưu hoặc bỏ ảnh chưa gửi ở phần người nhận trước khi rà soát quyết toán.'); top(); return; }
    Keyboard.dismiss(); setError('');
    try {
      const input = returnSettlementInput(data, fees, feeInput, receipts, rentalRefund, depositRefund, acknowledged, Date.now(), deferredRecipient, depositRefundTransfer);
      running.current = true; setPreviewing(true); abort.current = new AbortController();
      const result = await api.returnSettlementPreview(id, input, abort.current.signal); if (!alive.current) return;
      setReview(result); setReviewInput(input); setStep(3); top();
    } catch (cause) { if (alive.current) { setError((cause as Error).message); top(); } }
    finally { running.current = false; if (alive.current) setPreviewing(false); }
  }
  const selected = lines[lineIndex];
  const estimate = selected ? estimateReturnLine(selected.vehicle, selected.returnedAt, selected.hourlyRate) : null;
  const suggestedLate = fees ? fees.items.reduce((sum, item) => sum + item.lateFee, 0) : 0;
  const suggestedRepair = fees ? fees.items.reduce((sum, item) => sum + item.repairFee, 0) : 0;
  const suggestedDebt = fees ? Math.max((fees.after.rentalRemaining ?? 0) - suggestedLate - suggestedRepair, 0) : 0;
  const suggestedByKind: Record<ReturnReceiptDraft['kind'], number> = {
    late_fee: suggestedLate,
    repair_fee: suggestedRepair,
    rental_debt: suggestedDebt,
  };
  const collectedTotal = receipts.reduce((sum, row) => sum + (/^\d+$/.test(row.amount || '') ? Number(row.amount) : 0), 0);
  const depositOffsetAllowed = Boolean(fees && data?.depositOffsetAllowed !== false && fees.depositOffsetAllowed !== false && fees.after.depositHeld > 0);
  const depositOffsetTotal = receipts.filter(row => row.method === 'deposit_offset').reduce((sum, row) => sum + (/^\d+$/.test(row.amount || '') ? Number(row.amount) : 0), 0);
  const depositOffsetOverError = fees && depositOffsetTotal > fees.after.depositHeld
    ? `Tổng khấu trừ vào cọc (${money(depositOffsetTotal)}) vượt cọc đang giữ (${money(fees.after.depositHeld)}).`
    : '';
  const effectiveDepositHeld = fees ? Math.max(fees.after.depositHeld - depositOffsetTotal, 0) : 0;
  const outstandingAfterReceipts = fees && fees.after.rentalRemaining !== null
    ? Math.max(fees.after.rentalRemaining - collectedTotal, 0)
    : null;
  const rentalRefundSelected = rentalRefund && /^\d+$/.test(rentalRefund.amount || '') ? Number(rentalRefund.amount) : 0;
  const depositRefundCash = depositRefund && /^\d+$/.test(depositRefund.amount || '') ? Number(depositRefund.amount) : 0;
  const depositRefundBank = depositRefund && depositRefundTransfer && /^\d+$/.test(depositRefundTransfer.amount || '') ? Number(depositRefundTransfer.amount) : 0;
  const depositRefundSelected = depositRefundCash + depositRefundBank;
  // Exact Web ReturnSettlementFields.tsx:60,80-86,132 logic.
  const depositRefundAllowed = Boolean(fees && fees.after.closesRental && outstandingAfterReceipts === 0 && effectiveDepositHeld > 0);
  const depositRefundBlockReason = fees && !depositRefundAllowed && effectiveDepositHeld > 0
    ? (!fees.after.closesRental
      ? 'Chưa thể tick đã hoàn cọc vì hợp đồng còn xe chưa nhận lại.'
      : outstandingAfterReceipts === null
        ? 'Chưa thể tick đã hoàn cọc: cần đối chiếu tiền hợp đồng.'
        : `Chưa thể tick «Đã hoàn cọc cho khách»: còn ${money(outstandingAfterReceipts)} chưa ghi nhận thu. Nếu đã nhận, tick khoản thu phía trên rồi hoàn cọc; nếu chưa thu thì chọn chưa hoàn cọc.`)
    : '';
  const pendingRefundAmount = fees
    ? Math.max(effectiveDepositHeld + Math.max(fees.after.rentalRefundable - rentalRefundSelected, 0) - (outstandingAfterReceipts ?? 0), 0)
    : 0;
  const depositOverLimitError = fees && depositRefund && depositRefundSelected > effectiveDepositHeld
    ? `Số tiền hoàn cọc vượt cọc còn giữ ${money(effectiveDepositHeld)} (vượt ${money(depositRefundSelected - effectiveDepositHeld)}). Tiền thuê trả sớm ghi ở mục «Đã hoàn tiền thuê do trả sớm».`
    : '';
  const rentalAnomalyExcess = fees && rentalRefund && rentalRefundSelected > fees.after.rentalRefundable
    ? rentalRefundSelected - fees.after.rentalRefundable
    : 0;

  function changeDepositRefundMethod(next: ReturnMoneyDraft['method'] | 'split') {
    if (!depositRefund) return;
    setQrPending(old => ({ ...old, 'Hoàn cọc cho khách': false }));
    if (next === 'split') {
      const cashAcc = data?.accounts.find(row => row.method === 'cash');
      const bankMethod: 'transfer' | 'company_transfer' = depositRefund.method === 'company_transfer' ? 'company_transfer' : 'transfer';
      const bankAcc = data?.accounts.find(row => row.method === bankMethod) ?? data?.accounts.find(row => row.method !== 'cash');
      setDepositRefund({
        ...depositRefund,
        method: 'cash',
        account: cashAcc ? String(cashAcc.id) : '',
        amount: '',
      });
      setDepositRefundTransfer({
        ...emptyReturnMoney(),
        method: (bankAcc?.method === 'company_transfer' ? 'company_transfer' : bankMethod),
        account: bankAcc ? String(bankAcc.id) : '',
        paidAt: depositRefund.paidAt,
        bank: depositRefund.bank,
        recipientAccount: depositRefund.recipientAccount,
        recipientName: depositRefund.recipientName,
      });
    } else {
      const first = data?.accounts.find(row => row.method === next);
      const wasSplit = Boolean(depositRefundTransfer);
      setDepositRefund({
        ...depositRefund,
        method: next,
        account: first ? String(first.id) : '',
        ...(wasSplit ? { amount: String(effectiveDepositHeld) } : {}),
        ...(wasSplit && depositRefundTransfer ? {
          bank: depositRefundTransfer.bank,
          recipientAccount: depositRefundTransfer.recipientAccount,
          recipientName: depositRefundTransfer.recipientName,
        } : {}),
      });
      setDepositRefundTransfer(null);
    }
    clearReview();
  }

  function depositRefundFields() {
    if (!depositRefund) return null;
    const isSplit = Boolean(depositRefundTransfer);
    const changeCash = (patch: Partial<ReturnMoneyDraft>) => {
      setDepositRefund(old => (old ? { ...old, ...patch } : old));
      clearReview();
    };
    const changeBank = (patch: Partial<ReturnMoneyDraft>) => {
      setDepositRefundTransfer(old => (old ? { ...old, ...patch } : old));
      clearReview();
    };
    const transferTarget = depositRefundTransfer ?? depositRefund;
    const showRecipient = isSplit || depositRefund.method !== 'cash';
    const bankMethods = methods.filter(m => m.value !== 'cash');
    const primaryAccounts = (data?.accounts ?? []).filter(row => row.method === depositRefund.method);
    const splitBankAccounts = depositRefundTransfer ? (data?.accounts ?? []).filter(row => row.method === depositRefundTransfer.method) : [];
    return <View style={{ gap: 14 }}>
      <FormField
        label={isSplit ? 'Tiền mặt đã hoàn (VNĐ)' : 'Số tiền thực tế (VNĐ)'}
        value={formatMoneyDigits(depositRefund.amount)}
        onChangeText={amount => changeCash({ amount: amount.replace(/\D/g, '') })}
        keyboardType="number-pad"
        editable={!locked}
        maxLength={17}
      />
      <ChoiceField
        label="Hình thức hoàn"
        value={isSplit ? 'split' : depositRefund.method}
        choices={[...methods, { value: 'split', label: 'Tiền mặt + Chuyển khoản' }]}
        disabled={locked}
        onChange={value => changeDepositRefundMethod(value as ReturnMoneyDraft['method'] | 'split')}
      />
      <ChoiceField
        label={isSplit ? 'Két chi tiền mặt' : 'Tài khoản / két chi hoàn'}
        value={depositRefund.account}
        disabled={locked}
        choices={primaryAccounts.map(row => ({ value: String(row.id), label: row.label }))}
        onChange={account => changeCash({ account })}
      />
      {primaryAccounts.length === 0 && (
        <InlineError message="Chưa có tài khoản / két hoạt động phù hợp với hình thức này." />
      )}
      <RentalDateTime label={isSplit ? 'chi tiền mặt' : 'thực tế thu / hoàn'} value={depositRefund.paidAt} disabled={locked} onChange={paidAt => changeCash({ paidAt })} />
      {isSplit && depositRefundTransfer && <>
        <FormField
          label="Tiền chuyển khoản đã hoàn (VNĐ)"
          value={formatMoneyDigits(depositRefundTransfer.amount)}
          onChangeText={amount => changeBank({ amount: amount.replace(/\D/g, '') })}
          keyboardType="number-pad"
          editable={!locked}
          maxLength={17}
        />
        <ChoiceField
          label="Hình thức chuyển khoản"
          value={depositRefundTransfer.method}
          choices={bankMethods}
          disabled={locked}
          onChange={method => {
            const first = data?.accounts.find(row => row.method === method);
            changeBank({ method: method as ReturnMoneyDraft['method'], account: first ? String(first.id) : '' });
          }}
        />
        <ChoiceField
          label="Tài khoản chi chuyển khoản"
          value={depositRefundTransfer.account}
          disabled={locked}
          choices={splitBankAccounts.map(row => ({ value: String(row.id), label: row.label }))}
          onChange={account => changeBank({ account })}
        />
        {splitBankAccounts.length === 0 && (
          <InlineError message="Chưa có tài khoản ngân hàng hoạt động phù hợp với hình thức này." />
        )}
        <RentalDateTime label="chuyển khoản" value={depositRefundTransfer.paidAt} disabled={locked} onChange={paidAt => changeBank({ paidAt })} />
        <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '700' }}>
          Tổng hoàn cọc {money(depositRefundSelected)} / {money(effectiveDepositHeld)}.
        </Text>
      </>}
      {showRecipient && <>
        {lines[0] && (
          <RefundQrReader
            id={id}
            itemId={lines[0].vehicle.id}
            value={transferTarget}
            onPendingChange={pending => setQrPending(old => old['Hoàn cọc cho khách'] === pending ? old : { ...old, 'Hoàn cọc cho khách': pending })}
            onRead={(fields, before) => {
              const merged = mergeMobileRefundRecipient(transferTarget, fields, before);
              if (isSplit) setDepositRefundTransfer(merged);
              else setDepositRefund(merged);
              clearReview();
            }}
          />
        )}
        <FormField
          label="Ngân hàng nhận của khách (tuỳ chọn)"
          value={transferTarget.bank}
          editable={!locked}
          onChangeText={bank => (isSplit ? changeBank({ bank }) : changeCash({ bank }))}
          maxLength={150}
        />
        <FormField
          label="Số tài khoản khách nhận (tuỳ chọn)"
          value={transferTarget.recipientAccount}
          editable={!locked}
          onChangeText={recipientAccount => (isSplit ? changeBank({ recipientAccount }) : changeCash({ recipientAccount }))}
          maxLength={64}
          error={(() => {
            const stripped = transferTarget.recipientAccount.trim().replace(/[\s.]/g, '');
            return stripped && !/^[A-Z0-9-]{3,34}$/i.test(stripped) ? 'Số tài khoản chỉ gồm chữ, số, dấu - (3–34 ký tự).' : undefined;
          })()}
        />
        <FormField
          label="Tên chủ tài khoản nhận (tuỳ chọn)"
          value={transferTarget.recipientName}
          editable={!locked}
          onChangeText={recipientName => (isSplit ? changeBank({ recipientName }) : changeCash({ recipientName }))}
          maxLength={150}
        />
      </>}
    </View>;
  }

  function moneyFields<T extends ReturnMoneyDraft | ReturnReceiptDraft>(value: T, onChange: (next: T) => void, label: string, refund = false) {
    const change = (patch: Partial<T>) => { onChange({ ...value, ...patch }); clearReview(); };
    const isOffset = !refund && value.method === 'deposit_offset';
    const methodChoices = !refund && (depositOffsetAllowed || isOffset)
      ? [...methods, { value: 'deposit_offset', label: 'Trừ vào cọc' }]
      : methods;
    const methodAccounts = isOffset ? [] : (data?.accounts ?? []).filter(row => row.method === value.method);
    return <View style={{ gap: 14 }}>
      <FormField label="Số tiền thực tế (VNĐ)" value={formatMoneyDigits(value.amount)} onChangeText={amount => change({ amount: amount.replace(/\D/g, '') } as Partial<T>)} keyboardType="number-pad" editable={!locked} maxLength={17} />
      <ChoiceField label={refund ? 'Hình thức hoàn' : 'Hình thức thu'} value={value.method} choices={methodChoices} disabled={locked} onChange={method => {
        if (method === 'deposit_offset') {
          change({ method: 'deposit_offset' as MobileReturnReceiptMethod, account: '0' } as Partial<T>);
          return;
        }
        const first = data?.accounts.find(row => row.method === method);
        change({ method: method as ReturnMoneyDraft['method'], account: first ? String(first.id) : '' } as Partial<T>);
      }} />
      {isOffset ? (
        <InfoBanner
          tone="info"
          title="Trừ trực tiếp vào tiền cọc"
          message="Ghi nhận doanh thu đúng ngày trả xe và giảm cọc còn giữ; không sinh giao dịch ngân hàng / két tiền mặt."
        />
      ) : (
        <>
          <ChoiceField label={refund ? 'Tài khoản / két chi hoàn' : 'Tài khoản / két nhận tiền'} value={value.account} disabled={locked} choices={methodAccounts.map(row => ({ value: String(row.id), label: row.label }))} onChange={account => change({ account } as Partial<T>)} />
          {methodAccounts.length === 0 && (
            <InlineError message="Chưa có tài khoản / két hoạt động phù hợp với hình thức này." />
          )}
        </>
      )}
      <RentalDateTime label="thực tế thu / hoàn" value={value.paidAt} disabled={locked} onChange={paidAt => change({ paidAt } as Partial<T>)} />
      {refund && value.method !== 'cash' && <>
        {lines[0] && <RefundQrReader id={id} itemId={lines[0].vehicle.id} value={value} onPendingChange={pending => setQrPending(old => old[label] === pending ? old : { ...old, [label]: pending })} onRead={(fields, before) => { onChange(mergeMobileRefundRecipient(value as ReturnMoneyDraft, fields, before) as T); clearReview(); }} />}
        <FormField label="Ngân hàng nhận của khách (tuỳ chọn)" value={value.bank} editable={!locked} onChangeText={bank => change({ bank } as Partial<T>)} maxLength={150} />
        <FormField
          label="Số tài khoản khách nhận (tuỳ chọn)"
          value={value.recipientAccount}
          editable={!locked}
          onChangeText={recipientAccount => change({ recipientAccount } as Partial<T>)}
          maxLength={64}
          error={(() => {
            const stripped = value.recipientAccount.trim().replace(/[\s.]/g, '');
            return stripped && !/^[A-Z0-9-]{3,34}$/i.test(stripped) ? 'Số tài khoản chỉ gồm chữ, số, dấu - (3–34 ký tự).' : undefined;
          })()}
        />
        <FormField label="Tên chủ tài khoản nhận (tuỳ chọn)" value={value.recipientName} editable={!locked} onChangeText={recipientName => change({ recipientName } as Partial<T>)} maxLength={150} />
      </>}
    </View>;
  }
  const overlays = <>
    {resolving && <ConfirmEdit title="Đối chiếu trả xe?" message="Nếu đã ghi, mở phiếu gốc để kiểm tra. Nếu chưa ghi, khóa mã cũ và giữ biểu mẫu để rà soát lại."
      confirmLabel="Đối chiếu với máy chủ" onCancel={() => setResolving(false)} onConfirm={() => {
        setResolving(false); void action.resolve().then(() => {
          if (alive.current) { setFees(null); setFeeInput(null); clearReview(); setStep(lines.length ? 1 : 0); }
        });
      }} />}
    {action.exit && <ConfirmEdit title={action.busy ? 'Đang ghi trả xe' : 'Rời bước trả xe?'} busy={action.busy}
      message={action.busy ? 'Chờ máy chủ xác nhận kết quả.' : 'Nội dung chưa gửi sẽ mất. Mã yêu cầu đã gửi vẫn được giữ để đối chiếu.'}
      confirmLabel="Rời bước trả xe" onCancel={action.dismissExit} onConfirm={action.leave} />}
    {confirm && review && reviewInput && <ConfirmEdit title={`Xác nhận trả ${review.fees.items.length} xe?`}
      message={'Nhận ' + review.fees.items.length + ' xe · thực thu ' + money(review.totals.income) + ' · hoàn thuê ' + money(review.totals.rentalRefund) + ' · hoàn cọc ' + money(review.totals.depositRefund) + '. Kiểm tra tiền thực tế trước khi xác nhận.'}
      confirmLabel={`Xác nhận trả ${review.fees.items.length} xe`} onCancel={() => setConfirm(false)} onConfirm={() => { setConfirm(false); if (Object.values(qrPending).some(Boolean)) { setError('Còn ảnh QR chưa lưu. Lưu hoặc bỏ ảnh trước khi xác nhận.'); return; } if (!mediaBusy) void action.submit({ ...reviewInput, settlement_snapshot: review.snapshot }); }} />}
  </>;
  if (!action.checked) return <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
    <KeyboardFormScrollView contentContainerStyle={{ padding: 16 }}><Card style={{ gap: 14 }}>
      <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: '700' }}>Kiểm tra thao tác trên thiết bị</Text>
      {!!action.error && <InlineError message={action.error} />}
      <Button label="Đọc lại thao tác trả xe" loading={action.checking} onPress={() => { void action.checkPending(); }} />
      <Button label="Mở Tài khoản để đối chiếu" secondary disabled={action.checking} onPress={action.openAccount} />
    </Card></KeyboardFormScrollView>{overlays}
  </SafeAreaView>;
  if (action.key) return <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
    <KeyboardFormScrollView contentContainerStyle={{ padding: 16 }}><Card style={{ gap: 14 }}>
      <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: '800' }}>Trả xe đang chờ đối chiếu</Text>
      <Text style={{ color: theme.muted, fontSize: 14, lineHeight: 21 }}>Kiểm tra phiếu gốc trước khi trả hoặc ghi tiền thêm. Nội dung đang nhập được giữ trong màn hình này.</Text>
      {!!action.error && <InlineError message={action.error} />}
      <Button label="Đối chiếu trả xe với máy chủ" loading={action.busy} onPress={() => setResolving(true)} />
      <Button label="Mở phiếu trả xe" secondary disabled={action.busy} onPress={action.openReceipt} />
    </Card></KeyboardFormScrollView>{overlays}
  </SafeAreaView>;
  if (!data) return <><StateView title="Chuẩn bị trả xe" loading={query.isPending} message={query.isError ? (query.error as Error).message : undefined} retry={query.isError ? () => { void query.refetch(); } : undefined} />{overlays}</>;
  const stepTitles = ['Chọn xe cần trả', '1. Xe trả và phí thực tế', '2. Thu phí và hoàn tiền', '3. Xác nhận trả xe'];
  return <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
    <KeyboardFormScrollView
      ref={scroll}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      contentContainerStyle={{ padding: 20, gap: 18, maxWidth: 760, width: '100%', alignSelf: 'center' }}
      refreshControl={
        <RefreshControl
          refreshing={pull.refreshing}
          onRefresh={pull.onRefresh}
          tintColor={theme.primary}
        />
      }
    >
      <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: '800' }}>{stepTitles[step]}</Text>
      <Text style={{ color: theme.muted, fontSize: 14, lineHeight: 21 }}>{data.code} · đã chọn {lines.length} xe{data.ownership ? ' · thuê sở hữu' : ''}</Text>
      {!!error && <InlineError message={error} />}
      {!!action.error && <InlineError message={action.error} />}
      {!!action.notice && <Text accessibilityLiveRegion="polite" style={{ color: theme.text, fontSize: 14, lineHeight: 21 }}>{action.notice}</Text>}
      {query.isError && <InlineError message="Chưa cập nhật được dữ liệu trả xe. Giữ nội dung và tải lại trước khi rà soát." />}
      {!data.available && <InlineError message={data.blockedReason || 'Hợp đồng chưa cho phép trả xe.'} />}
      {step === 0 && <>
        <Card style={{ gap: 14 }}>
          <Text style={{ color: theme.text, fontSize: 14, lineHeight: 21 }}>Chỉ tích xe khách thực tế trả. Xe chưa chọn tiếp tục thuê; tối đa 50 xe mỗi lượt.</Text>
          <CollapsibleList title="Danh sách xe để trả" count={data.items.total}
            summary={`${data.items.total} xe · Đã chọn ${lines.length} · Trang ${data.items.page}/${data.items.pages}`}>
            {data.items.rows.map(row => {
              const checked = lines.some(line => line.vehicle.id === row.id);
              return <Pressable key={row.id} accessibilityRole="checkbox" accessibilityLabel={'Chọn trả xe ' + (row.license || row.name || row.vehicleId)} accessibilityState={{ checked, disabled: locked || !row.available || query.isPlaceholderData }}
                disabled={locked || !row.available || query.isPlaceholderData} onPress={() => {
                  if (!checked && lines.length >= 50) { setError('Mỗi lượt chọn tối đa 50 xe.'); return; }
                  setLineTouched(true);
                  setLines(old => {
                    if (checked) return old.filter(line => line.vehicle.id !== row.id);
                    return [...old, { ...newReturnLine(row), returnedAt: '' }];
                  });
                  setFees(null); setFeeInput(null); clearReview();
                }} style={({ pressed }) => ({ padding: 14, gap: 5, minHeight: 64, borderWidth: 1, borderColor: checked ? theme.primary : theme.border, borderRadius: 12, backgroundColor: checked ? theme.tint : theme.surface, opacity: pressed ? 0.7 : row.available ? 1 : 0.6 })}>
                <Text style={{ color: theme.text, fontSize: 16, fontWeight: '700' }}>{checked ? 'Đã chọn · ' : ''}{row.license || row.name || ('Xe #' + row.vehicleId)}</Text>
                <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>{row.returnAt ? 'Hạn trả ' + dateTime(row.returnAt) : 'Chưa có hạn trả'}{row.completedAt ? ' · đã trả' : ''}</Text>
                {!!row.blockedReason && <Text style={{ color: theme.danger, fontSize: 13.5, lineHeight: 20 }}>{row.blockedReason}</Text>}
              </Pressable>;
            })}
          </CollapsibleList>
          {!data.items.rows.length && <Text style={{ color: theme.muted }}>Không có dòng xe để trả.</Text>}
        </Card>
        <Text style={{ color: theme.muted, fontSize: 13.5 }}>Trang {data.items.page}/{data.items.pages}</Text>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button size="sm" equalWidth label="Trang xe trước" secondary disabled={page <= 1 || locked || query.isFetching} onPress={() => { setPage(p => p - 1); top(); }} />
          <Button size="sm" equalWidth label="Trang xe tiếp" secondary disabled={page >= data.items.pages || locked || query.isFetching} onPress={() => { setPage(p => p + 1); top(); }} />
        </View>
        <Button label="Tiếp tục: Xe trả và phí thực tế" disabled={!lines.length || locked || !data.available || query.isFetching || query.isError} onPress={() => { setLineIndex(0); setStep(1); top(); }} />
      </>}
      {step === 1 && selected && estimate && <>
        <Card style={{ gap: 16 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: '800' }}>Xe {lineIndex + 1}/{lines.length} · {selected.vehicle.license || selected.vehicle.name}</Text>
          <Text style={{ color: theme.muted, fontSize: 14, lineHeight: 21 }}>
            Hạn trả {dateTime(selected.vehicle.returnAt ?? '')} · giá ngày {selected.vehicle.dailyPrice === null ? 'cần đối chiếu' : money(selected.vehicle.dailyPrice)}
          </Text>
          <ReturnVehicleGps vehicleId={selected.vehicle.vehicleId} />
          <RentalDateTime label="khách trả thực tế" value={selected.returnedAt} disabled={locked} onChange={changeReturnedAt} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button size="sm" secondary label="Đặt giờ hiện tại" disabled={locked} onPress={() => changeReturnedAt(returnLocalTime())} />
          </View>
          <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
            Nhập đúng giờ khách trả thực tế. Không lấy giờ hiện tại nếu khách đã trả trước mà giờ mới ghi nhận.
          </Text>

          {/* Live Web-Matched Early / Late / On-time Auto-Calculation Banner */}
          {!selected.returnedAt ? (
            <InfoBanner
              tone="info"
              title="Chưa nhập giờ trả thực tế"
              message="Chọn ngày giờ khách trả hoặc bấm «Đặt giờ hiện tại» để hệ thống đối chiếu trả sớm / trả trễ."
            />
          ) : estimate.late ? (
            <InfoBanner
              tone="warning"
              title={lateEstimateText(estimate)}
              message={
                estimate.missingDayPrice
                  ? 'Chưa có giá ngày để gợi ý. Nhập phí quá hạn thực tế, kể cả 0đ.'
                  : estimate.suggested > 0
                    ? `Gợi ý phí quá hạn: ${money(estimate.suggested)} — chỉ tham khảo, nhập đúng số khách đã trả.`
                    : 'Gợi ý phí quá hạn: 0 đ — có thể sửa theo thực tế.'
              }
            />
          ) : estimate.early ? (
            <InfoBanner
              tone="info"
              title={earlyEstimateText(estimate, selected.vehicle.dailyPrice)}
              message={
                data.ownership
                  ? 'Tiền thuê sở hữu được đối chiếu theo lịch đóng tiền; không tự giảm vào kỳ đầu.'
                  : estimate.suggested > 0
                    ? `Gợi ý giảm tiền thuê do trả sớm: ${money(estimate.suggested)} (${estimate.unusedDays} ngày chưa dùng × ${money(selected.vehicle.dailyPrice)}/ngày) — đã điền sẵn, có thể sửa theo thỏa thuận.`
                    : estimate.unusedDays > 0 && !selected.vehicle.dailyPrice
                      ? `Hợp đồng chưa có đơn giá theo ngày để tự tính gợi ý (còn ${estimate.unusedDays} ngày chưa dùng). Nhập số tiền giảm thỏa thuận nếu có.`
                      : 'Trả sớm dưới 1 ngày (gợi ý 0 đ). Có thể nhập số giảm thỏa thuận nếu có.'
              }
            />
          ) : (
            <InfoBanner tone="success" title="Trả đúng hạn · không điều chỉnh" message="Không phát sinh phí quá hạn hay giảm tiền thuê do trả sớm." />
          )}

          {/* Late fee fields — only shown when returning late (exact Web ContractRowReturnDialog behavior) */}
          {estimate.late && (
            <>
              <FormField
                label="Đơn giá trễ / giờ — gợi ý (VNĐ)"
                hint="Chỉ để gợi ý phí quá hạn. Số tiền thu thực tế nhập bên dưới, không bắt khớp gợi ý."
                value={formatMoneyDigits(selected.hourlyRate)}
                keyboardType="number-pad"
                editable={!locked}
                maxLength={10}
                onChangeText={hourlyRate => editLine({ hourlyRate: hourlyRate.replace(/\D/g, '') })}
                onBlur={() => { if (!selected.hourlyRate.trim()) editLine({ hourlyRate: '20000' }); }}
              />
              <FormField
                label="Phí quá hạn ghi vào hợp đồng (+)"
                hint={estimate.suggested > 0 ? `Để trống sẽ áp dụng gợi ý ${money(estimate.suggested)}. Nhập 0 nếu không thu.` : 'Nhập phí quá hạn thực tế (0 nếu không thu).'}
                value={formatMoneyDigits(selected.lateOverride)}
                keyboardType="number-pad"
                editable={!locked}
                maxLength={17}
                onChangeText={lateOverride => editLine({ lateOverride: lateOverride.replace(/\D/g, '') })}
              />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {estimate.suggested > 0 && (
                  <Button
                    size="sm"
                    secondary
                    label={`Dùng gợi ý (${money(estimate.suggested)})`}
                    disabled={locked}
                    onPress={() => editLine({ lateOverride: String(estimate.suggested) })}
                  />
                )}
                <Button
                  size="sm"
                  secondary
                  label={selected.lateOverride === '0' ? 'Đã miễn phí quá hạn (0đ)' : 'Không thu phí quá hạn (0đ)'}
                  disabled={locked}
                  onPress={() => editLine({ lateOverride: selected.lateOverride === '0' ? '' : '0' })}
                />
              </View>
            </>
          )}

          {/* Early return discount field — only shown when returning early and not ownership (exact Web behavior) */}
          {estimate.early && !data.ownership && (
            <>
              <FormField
                label="Giảm tiền thuê do trả sớm (−)"
                hint={
                  estimate.suggested > 0
                    ? `Gợi ý theo số ngày chưa dùng: ${money(estimate.suggested)}. Có thể sửa hoặc chọn 0đ.`
                    : 'Nhập số tiền giảm do trả sớm (VNĐ), để trống hoặc 0 nếu không giảm.'
                }
                value={formatMoneyDigits(selected.earlyDiscount)}
                keyboardType="number-pad"
                editable={!locked}
                maxLength={17}
                onChangeText={earlyDiscount => editLine({ earlyDiscount: earlyDiscount.replace(/\D/g, ''), earlyTouched: true })}
              />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {estimate.suggested > 0 && (
                  <Button
                    size="sm"
                    secondary
                    label={`Dùng gợi ý (${money(estimate.suggested)})`}
                    disabled={locked}
                    onPress={() => editLine({ earlyDiscount: String(estimate.suggested), earlyTouched: false })}
                  />
                )}
                <Button
                  size="sm"
                  secondary
                  label={selected.earlyDiscount === '0' || !selected.earlyDiscount ? 'Không giảm (0đ)' : 'Đặt về 0đ'}
                  disabled={locked}
                  onPress={() => editLine({ earlyDiscount: '0', earlyTouched: true })}
                />
              </View>
            </>
          )}

          <FormField label="Thu sửa chữa do khách làm hỏng (VNĐ)" value={formatMoneyDigits(selected.repairFee)} keyboardType="number-pad" editable={!locked} maxLength={17} onChangeText={repairFee => editLine({ repairFee: repairFee.replace(/\D/g, '') })} />
          {(Number(selected.repairFee || 0) > 0 || Boolean(selected.repairNote.trim())) && (
            <FormField label="Nội dung hư hỏng / sửa chữa" value={selected.repairNote} multiline editable={!locked} maxLength={1000} onChangeText={repairNote => editLine({ repairNote })} />
          )}
        </Card>
        {lines.length > 1 && <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button size="sm" equalWidth label="Xe trước" secondary disabled={lineIndex <= 0 || locked} onPress={() => { setLineIndex(i => i - 1); top(); }} />
          <Button size="sm" equalWidth label="Xe tiếp" secondary disabled={lineIndex >= lines.length - 1 || locked} onPress={() => { setLineIndex(i => i + 1); top(); }} />
        </View>}
        <InlineRecordMedia
          target={{ entity: 'contracts', id: Number(id), kind: 'return', referenceId: selected.vehicle.id }}
          title={`Ảnh & video trả xe (${selected.vehicle.license || selected.vehicle.name})`}
          description="Tùy chọn chụp ảnh/quay video xe lúc khách trả tại đây."
          defaultCollapsed
          onBusyChange={setMediaBusy}
          disabled={locked}
        />
        <Button label="Tiếp tục: Thu phí và hoàn tiền" loading={previewing} disabled={locked && !previewing || !data.available || query.isError} onPress={() => { void calculateFees(); }} />
        <Button label="Sửa lựa chọn xe" secondary disabled={locked} onPress={() => { setStep(0); top(); }} />
      </>}
      {step === 2 && fees && <>
        <Card style={{ gap: 10 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: '700' }}>Đối chiếu tiền thuê sau trả xe</Text>
          <View style={{ gap: 2 }}>
            {fees.items.map(row => <KeyValueRow key={row.id} label={row.license || row.name} value={`Trễ ${money(row.lateFee)} · Sửa ${money(row.repairFee)} · Giảm sớm ${money(row.earlyDiscount)}`} />)}
            <KeyValueRow label="Tiền thuê sau trả xe" value={money(fees.after.totalAmount)} />
            <KeyValueRow label="Đã thu tiền thuê" value={money(fees.after.rentalPaid)} />
            <KeyValueRow
              label={fees.after.rentalRemaining === 0 && fees.after.rentalRefundable > 0 ? 'Thu thừa' : 'Còn thiếu (không trừ cọc)'}
              value={money(fees.after.rentalRemaining === 0 && fees.after.rentalRefundable > 0 ? fees.after.rentalRefundable : fees.after.rentalRemaining)}
              emphasize
            />
            <KeyValueRow label="Cọc đang giữ & xe còn lại" value={`${money(fees.after.depositHeld)} · Còn ${fees.after.remainingItems} xe`} />
          </View>
          <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
            Chỉ chọn khoản đã thực nhận hoặc đã hoàn cho khách. Mỗi khoản tạo một phiếu thu/chi cùng lượt xác nhận.
          </Text>
          {!depositOffsetAllowed && fees.after.depositHeld > 0 && (
            <InfoBanner
              tone="info"
              title="Hợp đồng thu qua TK công ty"
              message={`Hoàn nguyên cọc (${money(fees.after.depositHeld)}) và thu riêng phí trả xe (không khấu trừ vào cọc).`}
            />
          )}
          {depositOffsetTotal > 0 && (
            <InfoBanner
              tone="success"
              title={`Trừ vào cọc: ${money(depositOffsetTotal)}`}
              message={`Ghi nhận doanh thu đúng ngày trả xe · Cọc còn lại sau khấu trừ: ${money(effectiveDepositHeld)}.`}
            />
          )}
          {!!depositOffsetOverError && <InlineError message={depositOffsetOverError} />}
        </Card>

        {/* Web-matched 1-tap suggested collections (Phí quá hạn, Phí sửa chữa, Công nợ tiền thuê) */}
        {quickCollectionDefs.filter(def => suggestedByKind[def.kind] > 0 || receipts.some(r => r.kind === def.kind)).map(def => {
          const suggested = suggestedByKind[def.kind];
          const idx = receipts.findIndex(r => r.kind === def.kind);
          const enabled = idx >= 0;
          const activeReceipt = enabled ? receipts[idx] : null;
          const isOffset = activeReceipt?.method === 'deposit_offset';
          return (
            <Card key={def.kind} style={{ gap: 12 }}>
              <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 17, fontWeight: '700' }}>
                {def.title} · gợi ý {money(suggested)}
              </Text>
              <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
                Gợi ý {money(suggested)} — có thể sửa theo số khách đã trả; không bắt khớp.
              </Text>
              <View style={{ gap: 8 }}>
                <SettlementOption
                  label="Chưa thu khoản này"
                  selected={!enabled}
                  disabled={locked}
                  onPress={() => selectQuickReceiptMode(def.kind, 'none', suggested)}
                />
                {depositOffsetAllowed && (
                  <SettlementOption
                    label="Trừ vào cọc (ghi nhận doanh thu)"
                    selected={enabled && isOffset}
                    disabled={locked}
                    onPress={() => selectQuickReceiptMode(def.kind, 'offset', suggested)}
                  />
                )}
                <SettlementOption
                  label={def.toggleLabel}
                  selected={enabled && !isOffset}
                  disabled={locked}
                  onPress={() => selectQuickReceiptMode(def.kind, 'cash_bank', suggested)}
                />
              </View>
              {activeReceipt && moneyFields(
                activeReceipt,
                next => applyReceipts(receipts.map((r, i) => i === idx ? { ...next, kind: r.kind } : r)),
                def.title,
              )}
            </Card>
          );
        })}

        {/* Optional additional receipt for split payments / edge cases */}
        <Card style={{ gap: 12 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16.5, fontWeight: '700' }}>
            Khoản thực thu khác ({receipts.length} phiếu)
          </Text>
          <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
            Đã chọn thu: {money(collectedTotal)} · Còn phải thu sau lượt này: {outstandingAfterReceipts === null ? 'Chưa đối chiếu' : money(outstandingAfterReceipts)}
          </Text>
          {receipts.length > 1 && receipts.map((row, i) => (
            <Button
              key={i}
              size="sm"
              secondary
              label={`Phiếu thu #${i + 1} · ${kinds.find(k => k.value === row.kind)?.label || row.kind} · ${row.amount ? money(Number(row.amount)) : 'chưa nhập tiền'}`}
              disabled={locked}
              onPress={() => setReceiptIndex(i)}
            />
          ))}
          {receipts[receiptIndex] && !quickCollectionDefs.some(def => def.kind === receipts[receiptIndex].kind && receipts.findIndex(r => r.kind === def.kind) === receiptIndex) && (
            <>
              <ChoiceField label="Loại khoản thu" value={receipts[receiptIndex].kind} choices={kinds} disabled={locked} onChange={kind => { applyReceipts(receipts.map((r, i) => i === receiptIndex ? { ...r, kind: kind as ReturnReceiptDraft['kind'] } : r)); }} />
              {moneyFields(receipts[receiptIndex], next => applyReceipts(receipts.map((r, i) => i === receiptIndex ? { ...next, kind: r.kind } : r)), 'Khoản thu ' + (receiptIndex + 1))}
              <Button size="sm" label="Bỏ khoản thu này" secondary danger disabled={locked} onPress={() => { applyReceipts(receipts.filter((_, i) => i !== receiptIndex)); setReceiptIndex(0); }} />
            </>
          )}
          <Button size="sm" label="Thêm khoản thực thu" secondary disabled={locked || receipts.length >= 50} onPress={() => { setReceiptIndex(receipts.length); applyReceipts([...receipts, { ...defaultMoney('', true), kind: 'rental_debt' }]); }} />
        </Card>

        {/* Early-return rental refund — Explicit 1-tap Radio Options matching Web ReturnSettlementFields */}
        <Card style={{ gap: 12 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 17, fontWeight: '700' }}>
            Tiền thuê được hoàn do trả sớm: {money(fees.after.rentalRefundable)}
          </Text>
          <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
            {fees.after.rentalRefundable > 0
              ? 'Ghi riêng tiền thuê đã hoàn, cộng với hoàn cọc thành tổng tiền trả khách. Chưa hoàn thì để trống; có thể ghi phiếu chi sau.'
              : 'Mức đối chiếu hiện là 0 đ. Nếu đã hoàn, khoản chi sẽ được ghi vào Bất thường HĐ.'}
          </Text>
          <View style={{ gap: 8 }}>
            <SettlementOption
              label="Chưa hoàn tiền thuê"
              selected={!rentalRefund}
              disabled={locked}
              onPress={() => { setRentalRefund(null); clearReview(); }}
            />
            <SettlementOption
              label="Đã hoàn tiền thuê do trả sớm"
              selected={Boolean(rentalRefund)}
              disabled={locked}
              onPress={() => {
                if (!rentalRefund) {
                  setRentalRefund({
                    ...defaultMoney(fees.after.rentalRefundable > 0 ? String(fees.after.rentalRefundable) : '', true),
                    bank: depositRefund?.bank || depositRefundTransfer?.bank || deferredRecipient.bank,
                    recipientAccount: depositRefund?.recipientAccount || depositRefundTransfer?.recipientAccount || deferredRecipient.recipientAccount,
                    recipientName: depositRefund?.recipientName || depositRefundTransfer?.recipientName || deferredRecipient.recipientName,
                  });
                  clearReview();
                }
              }}
            />
          </View>
          {rentalAnomalyExcess > 0 && (
            <InfoBanner
              tone="warning"
              title="Khoản hoàn vượt mức đối chiếu"
              message={`Khoản vượt ${money(rentalAnomalyExcess)} sẽ được lưu vào Bất thường HĐ.`}
            />
          )}
          {rentalRefund && moneyFields(rentalRefund, setRentalRefund, 'Hoàn tiền thuê do trả sớm', true)}
        </Card>

        {/* Deposit refund — Hidden when effectiveDepositHeld === 0 (exact Web ReturnSettlementFields) */}
        {effectiveDepositHeld > 0 && (
          <Card style={{ gap: 12 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 17, fontWeight: '700' }}>
              {depositOffsetTotal > 0 ? `Cọc còn lại sau khấu trừ: ${money(effectiveDepositHeld)}` : `Cọc còn giữ: ${money(effectiveDepositHeld)}`}
            </Text>
            <View style={{ gap: 8 }}>
              <SettlementOption
                label={`Chưa hoàn cọc — trả xe ngay, tổng chờ kế toán hoàn ${money(pendingRefundAmount)}`}
                selected={!depositRefund}
                disabled={locked}
                onPress={() => { setDepositRefund(null); setDepositRefundTransfer(null); setQrPending(old => ({ ...old, 'Hoàn cọc cho khách': false })); clearReview(); }}
              />
              <SettlementOption
                label="Đã hoàn cọc cho khách"
                selected={Boolean(depositRefund)}
                disabled={locked || !depositRefundAllowed}
                onPress={() => {
                  if (!depositRefund && depositRefundAllowed) {
                    setDepositRefund({
                      ...defaultMoney(String(effectiveDepositHeld), false),
                      bank: deferredRecipient.bank || rentalRefund?.bank || '',
                      recipientAccount: deferredRecipient.recipientAccount || rentalRefund?.recipientAccount || '',
                      recipientName: deferredRecipient.recipientName || rentalRefund?.recipientName || '',
                    });
                    setDepositRefundTransfer(null);
                    clearReview();
                  }
                }}
              />
            </View>
            {!!depositRefundBlockReason && <InlineError message={depositRefundBlockReason} />}
            {!!depositOverLimitError && <InlineError message={depositOverLimitError} />}
            {depositRefund ? depositRefundFields() : <>
              <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
                Mặc định giữ cọc để xác nhận trả xe. Gửi QR hoặc STK bên dưới lên Telegram nếu kế toán hoàn sau; khi đã chuyển tiền mới ghi phiếu chi.
              </Text>
              {lines[0] && <RefundQrReader id={id} itemId={lines[0].vehicle.id} value={deferredRecipient} onPendingChange={pending => setQrPending(old => old.deferred === pending ? old : { ...old, deferred: pending })} onRead={(fields, before) => { setDeferredRecipient(old => mergeMobileRefundRecipient(old, fields, before)); clearReview(); }} />}
              <FormField label="Ngân hàng nhận của khách (tuỳ chọn)" value={deferredRecipient.bank} editable={!locked} onChangeText={bank => { setDeferredRecipient(old => ({ ...old, bank })); clearReview(); }} maxLength={150} />
              <FormField
                label="Số tài khoản khách nhận (tuỳ chọn)"
                value={deferredRecipient.recipientAccount}
                editable={!locked}
                onChangeText={recipientAccount => { setDeferredRecipient(old => ({ ...old, recipientAccount })); clearReview(); }}
                maxLength={64}
                error={(() => {
                  const stripped = deferredRecipient.recipientAccount.trim().replace(/[\s.]/g, '');
                  return stripped && !/^[A-Z0-9-]{3,34}$/i.test(stripped) ? 'Số tài khoản chỉ gồm chữ, số, dấu - (3–34 ký tự).' : undefined;
                })()}
              />
              <FormField label="Tên chủ tài khoản nhận (tuỳ chọn)" value={deferredRecipient.recipientName} editable={!locked} onChangeText={recipientName => { setDeferredRecipient(old => ({ ...old, recipientName })); clearReview(); }} maxLength={150} />
            </>}
          </Card>
        )}

        {(fees.after.rentalRefundable > 0 || Boolean(rentalRefund) || Boolean(depositRefund)) && (
          <Card style={{ gap: 4 }}>
            <KeyValueRow label="Tổng tiền đã chọn hoàn" strong valueColor={theme.primary} value={money(depositRefundSelected + rentalRefundSelected)} />
            <KeyValueRow label="Hoàn cọc · Hoàn thuê trả sớm" value={`${money(depositRefundSelected)} · ${money(rentalRefundSelected)}`} />
          </Card>
        )}

        <Button label="Rà soát & Xác nhận trả xe" loading={previewing} disabled={locked && !previewing || query.isError || Boolean(depositOverLimitError) || Boolean(depositOffsetOverError) || Boolean(depositRefund && !depositRefundAllowed)} onPress={() => { void calculateSettlement(); }} />
        <Button label="Sửa giờ và phí xe" secondary disabled={locked} onPress={() => { setStep(1); clearReview(); top(); }} />
      </>}
      {step === 3 && review && <>
        <Card style={{ gap: 12 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: '700' }}>Xác nhận tiền thực tế</Text>
          <View style={{ gap: 2 }}>
            <KeyValueRow label="Số xe nhận & còn lại" value={`Nhận ${review.fees.items.length} xe · Còn ${review.after.remainingItems} xe`} emphasize />
            {review.payments.map((row, i) => <KeyValueRow key={i} label={`${row.kind === 'rental_refund' ? 'Đã hoàn tiền thuê do trả sớm' : row.kind === 'deposit_refund' ? 'Đã hoàn cọc cho khách' : kinds.find(k => k.value === row.kind)?.label} (${row.label})`} value={`${money(Number(row.amount))} · ${dateTime(row.paid_at + ':00+07:00')}`} emphasize />)}
            <KeyValueRow label="Tiền thuê sau trả xe" value={money(review.after.totalAmount)} />
            <KeyValueRow label="Còn thiếu" value={money(review.after.rentalRemaining)} emphasize />
            <KeyValueRow label="Cọc còn giữ" value={money(review.after.depositHeld)} />
          </View>
          {!review.payments.length && <Text style={{ color: theme.muted, fontSize: 13.5 }}>Không ghi khoản thu/hoàn trong lượt này.</Text>}
          {review.settlement.refund_deferred && <Text style={{ color: theme.warning, fontSize: 13.5 }}>Chưa hoàn cọc — cọc được giữ để kế toán hoàn sau.</Text>}
          {review.overpayment && <Text accessibilityRole="alert" style={{ color: theme.warning, fontSize: 13.5, lineHeight: 20 }}>Tiền thực thu vượt phần còn thiếu. Tổng phí tăng thêm {money(review.totals.totalIncrease)}. Chỉ xác nhận khi đúng khoản khách đã trả.</Text>}
        </Card>
        {review.overpayment && !review.overpaymentAcknowledged && <Button label="Xác nhận khoản thu vượt và rà soát lại" loading={previewing} onPress={() => { void calculateSettlement(true); }} />}
        <Button label={`Xác nhận trả ${review.fees.items.length} xe`} loading={action.busy} disabled={locked || query.isError || !reviewInput || review.overpayment && !review.overpaymentAcknowledged} onPress={() => { if (!reviewInput) return; if (Object.values(qrPending).some(Boolean)) { setError('Đang tải ảnh QR — chờ hoàn tất rồi bấm lại.'); return; } if (!mediaBusy) void action.submit({ ...reviewInput, settlement_snapshot: review.snapshot }); }} />
        <Button label="Sửa khoản thu và hoàn" secondary disabled={locked} onPress={() => { setStep(2); clearReview(); top(); }} />
      </>}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button size="sm" equalWidth label="Tải lại dữ liệu trả xe" secondary loading={query.isFetching} disabled={locked} onPress={() => { void query.refetch(); }} />
        <Button size="sm" equalWidth label="Ẩn bàn phím" secondary disabled={action.busy} onPress={() => Keyboard.dismiss()} />
      </View>
    </KeyboardFormScrollView>
    {overlays}
  </SafeAreaView>;
}
