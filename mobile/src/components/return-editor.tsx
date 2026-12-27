import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import { useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { Stack, router } from 'expo-router';
import { ChevronDown, ChevronRight } from 'lucide-react-native';
import { Keyboard, Linking, Pressable, RefreshControl, Text, View, type ScrollViewInstance } from 'react-native';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RefundQrReader } from './refund-qr-reader';
import { DEFAULT_LATE_HOURLY_RATE } from '@/lib/return-form';
import { contractReturnGuide } from '../../../shared/contract-return-guide';
import { pendingReturnRefund, returnRentalRefundable, validRefundAccount } from '../../../shared/return-refunds';
import { validDraftTime } from '@himoto/mobile-draft-validation';
import { gpsMapLink } from '../../../shared/gps';
import { mergeMobileRefundRecipient } from '../../../shared/mobile-refund-qr';
import type { MobileReturnPreview, MobileReturnPreviewInput } from '../../../shared/mobile-returns';
import type { MobileReturnReceiptMethod } from '../../../shared/mobile-return-settlement';
import { useSession } from '@/providers/session';
import { useReturnWrite } from '@/hooks/use-return-write';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { activeWork } from '@/lib/active-work';
import { clearFormDraft, readFormDraft, writeFormDraft } from '@/lib/form-draft-store';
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
import { CheckboxField, FormField, ChoiceField } from './form-fields';
import { RentalDateTime } from './rental-date-time';
import { DateField } from './date-field';
import { TimeField } from './time-field';
import { ConfirmEdit } from './editor-sheet';

const methods = [
  { value: 'cash', label: 'Tiền mặt' },
  { value: 'transfer', label: 'CK tài khoản cá nhân' },
  { value: 'company_transfer', label: 'CK tài khoản công ty' },
];
const quickCollectionDefs: { kind: ReturnReceiptDraft['kind']; title: string; toggleLabel: string }[] = [
  { kind: 'late_fee', title: 'Phí quá hạn', toggleLabel: 'Đã thu phí quá hạn' },
  { kind: 'repair_fee', title: 'Phí sửa chữa', toggleLabel: 'Đã thu tiền sửa chữa' },
  { kind: 'rental_debt', title: 'Công nợ tiền thuê', toggleLabel: 'Đã thu công nợ thuê xe' },
];
const currentNowMs = () => Date.now();

function Disclosure({ title, children }: PropsWithChildren<{ title: string }>) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  return <View style={{ gap: 8 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(value => !value)}
      style={{ minHeight: 44, gap: 7, flexDirection: 'row', alignItems: 'center' }}>
      <Chevron size={16} color={theme.text} accessible={false} />
      <Text style={{ flex: 1, color: theme.text, fontWeight: '700' }}>{title}</Text>
    </Pressable>
    {open && children}
  </View>;
}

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
  const [page, setPage] = useState(1), [lines, setLines] = useState<ReturnLineDraft[]>([]);
  const [returnedDay, setReturnedDay] = useState(''), [returnedClock, setReturnedClock] = useState('');
  const [futureReturn, setFutureReturn] = useState(false);
  const [hourlyRate, setHourlyRate] = useState(String(DEFAULT_LATE_HOURLY_RATE));
  const [paidAt, setPaidAt] = useState(returnLocalTime);
  const returnedAt = returnedDay && returnedClock ? `${returnedDay}T${returnedClock}` : '';
  const [savedLines, setSavedLines] = useState<Record<number, ReturnLineDraft>>({});
  const [earlyModes, setEarlyModes] = useState<Record<number, 'none' | 'suggested' | 'custom'>>({});
  const autoPicked = useRef(false);
  const [autoPickedLineId, setAutoPickedLineId] = useState<number | null>(null);
  const [lineTouched, setLineTouched] = useState(false);
  const [fees, setFees] = useState<MobileReturnPreview | null>(null), [feeInput, setFeeInput] = useState<MobileReturnPreviewInput | null>(null), [feeSig, setFeeSig] = useState('');
  const [receipts, setReceipts] = useState<ReturnReceiptDraft[]>([]);
  const [rentalRefund, setRentalRefund] = useState<ReturnMoneyDraft | null>(null), [depositRefund, setDepositRefund] = useState<ReturnMoneyDraft | null>(null);
  const [reviewedDeposit, setReviewedDeposit] = useState('');
  const [depositRefundTransfer, setDepositRefundTransfer] = useState<ReturnMoneyDraft | null>(null);
  const [deferredRecipient, setDeferredRecipient] = useState({ bank: '', recipientAccount: '', recipientName: '' });
  const [initialRental, setInitialRental] = useState('');
  const [reviewedRental, setReviewedRental] = useState('');
  const [overpaymentPrompt, setOverpaymentPrompt] = useState<{ totalIncrease: number } | null>(null);
  const [overpaymentAck, setOverpaymentAck] = useState(false);
  const [submitting, setSubmitting] = useState(false), [error, setError] = useState(''), [resolving, setResolving] = useState(false);
  const [media, setMedia] = useState<Record<number, { busy?: boolean; pending?: boolean }>>({});
  const mediaBusy = Object.values(media).some(item => item.busy);
  const mediaPending = Object.values(media).some(item => item.pending);
  const [qrBusy, setQrBusy] = useState(false);
  const alive = useRef(true), running = useRef(false), abort = useRef<AbortController | null>(null);
  const hasUserChanges = mediaBusy || mediaPending || qrBusy || lineTouched
    || (lines.length > 0 && (lines.length !== 1 || lines[0].vehicle.id !== autoPickedLineId))
    || receipts.length > 0 || !!rentalRefund || !!depositRefund || !!depositRefundTransfer
    || Object.values(deferredRecipient).some(Boolean);
  const action = useReturnWrite(id, hasUserChanges);
  const draftKey = session ? `return_${session.user.id}_${session.user.storeId ?? 'all'}_${id}` : '';
  const draftRestored = useRef(false);
  const [draftNotice, setDraftNotice] = useState('');
  useEffect(() => {
    if (!hasUserChanges && !submitting) return;
    return activeWork.enterDirtyForm();
  }, [hasUserChanges, submitting]);
  const query = useQuery({
    queryKey: ['return-preparation', session?.user.id, session?.user.storeId, session?.user.allStores, id, page],
    queryFn: ({ signal }) => api!.returnPreparation(id, page, signal), enabled: !!api && action.checked && !action.key, placeholderData: keepPreviousData,
    staleTime: 30_000, gcTime: 300_000, refetchOnWindowFocus: false, refetchOnReconnect: false
  });
  const data = query.data, writeLocked = submitting || action.busy || !action.checked || !!action.key;
  useEffect(() => {
    if (!draftKey || !data || draftRestored.current) return;
    draftRestored.current = true;
    let active = true;
    type SavedReturnDraft = {
      returnedDay?: string; returnedClock?: string; hourlyRate?: string;
      earlyModes?: Record<number, 'none' | 'suggested' | 'custom'>;
      deferredRecipient?: { bank: string; recipientAccount: string; recipientName: string };
      lineEdits?: Record<number, { lateOverride: string; earlyDiscount: string; earlyTouched?: boolean; repairFee: string; repairNote: string }>;
    };
    void readFormDraft<SavedReturnDraft>(draftKey).then(saved => {
      if (!active || !saved) return;
      if (saved.returnedDay) setReturnedDay(saved.returnedDay);
      if (saved.returnedClock) setReturnedClock(saved.returnedClock);
      if (saved.hourlyRate) setHourlyRate(saved.hourlyRate);
      if (saved.earlyModes) setEarlyModes(saved.earlyModes);
      if (saved.deferredRecipient) setDeferredRecipient(saved.deferredRecipient);
      if (saved.lineEdits) {
        const nextAt = saved.returnedDay && saved.returnedClock ? `${saved.returnedDay}T${saved.returnedClock}` : '';
        setLines(prev => prev.map(row => {
          const patch = saved.lineEdits?.[row.vehicle.id];
          if (!patch) return nextAt ? syncReturnLineTiming(row, nextAt, data.ownership) : row;
          return { ...row, returnedAt: nextAt || row.returnedAt, hourlyRate: saved.hourlyRate || row.hourlyRate, ...patch };
        }));
      }
      if (saved.returnedDay || saved.returnedClock || saved.deferredRecipient?.recipientAccount) {
        setDraftNotice('Đã khôi phục nội dung trả xe đang nhập dở trên máy. Kiểm tra lại trước khi xác nhận.');
      }
    });
    return () => { active = false; };
  }, [draftKey, data]);
  useEffect(() => {
    if (!draftKey || !draftRestored.current || !hasUserChanges) return;
    const timer = setTimeout(() => {
      const lineEdits: Record<number, { lateOverride: string; earlyDiscount: string; earlyTouched?: boolean; repairFee: string; repairNote: string }> = {};
      for (const row of lines) {
        lineEdits[row.vehicle.id] = { lateOverride: row.lateOverride, earlyDiscount: row.earlyDiscount, earlyTouched: row.earlyTouched, repairFee: row.repairFee, repairNote: row.repairNote };
      }
      void writeFormDraft(draftKey, { returnedDay, returnedClock, hourlyRate, earlyModes, deferredRecipient, lineEdits });
    }, 500);
    return () => clearTimeout(timer);
  }, [draftKey, hasUserChanges, returnedDay, returnedClock, hourlyRate, earlyModes, deferredRecipient, lines]);
  const locked = mediaBusy || qrBusy || writeLocked, vehicleChoiceLocked = locked || mediaPending;
  const pull = usePullToRefresh(query.refetch);
  useEffect(() => { alive.current = true; return () => { alive.current = false; abort.current?.abort(); }; }, []);
  // Auto-select single available vehicle matching Web ContractRowReturnDialog.tsx.
  useEffect(() => {
    if (!data || autoPicked.current || lines.length > 0) return;
    const available = data.items.rows.filter(r => r.available && !r.completedAt);
    if ((data.activeItemCount ?? data.items.total) === 1 && available.length === 1) {
      const created: ReturnLineDraft = syncReturnLineTiming({ ...newReturnLine(available[0]), hourlyRate }, returnedAt, data.ownership);
      const timer = setTimeout(() => {
        autoPicked.current = true;
        setAutoPickedLineId(available[0].id);
        setLines(prev => (prev.length === 0 ? [created] : prev));
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [data, lines.length, hourlyRate, returnedAt]);
  const currentLineSig = data && lines.length > 0
    ? JSON.stringify([data.revision, lines.map(l => [l.vehicle.id, l.vehicle.revision, l.returnedAt, l.hourlyRate, l.lateOverride, l.earlyDiscount, l.repairFee, l.repairNote])])
    : '';
  const top = () => { Keyboard.dismiss(); scroll.current?.scrollTo({ y: 0, animated: !reducedMotion }); };
  function resetLineDependentRefund() {
    setRentalRefund(current => (current ? null : current));
    setInitialRental('');
    setReviewedRental('');
  }
  function clearReview() { setOverpaymentPrompt(null); setOverpaymentAck(false); setError(''); }
  function editLine(itemId: number, patch: Partial<ReturnLineDraft>) {
    if (locked) return;
    setLineTouched(true);
    setLines(rows => rows.map(row => row.vehicle.id === itemId ? { ...row, ...patch } : row));
    resetLineDependentRefund();
    clearReview();
  }
  function changeReturnedAt(day: string, clock: string) {
    if (locked) return;
    setLineTouched(true);
    setReturnedDay(day);
    setReturnedClock(clock);
    const next = day && clock ? `${day}T${clock}` : '';
    setFutureReturn(!!next && Date.parse(next + ':00+07:00') > Date.now());
    setLines(rows => {
      const updated = rows.map(row => syncReturnLineTiming(row, next, Boolean(data?.ownership)));
      setEarlyModes(prev => {
        const copy = { ...prev };
        for (const row of updated) {
          if (!row.earlyTouched) delete copy[row.vehicle.id];
        }
        return copy;
      });
      return updated;
    });
    resetLineDependentRefund();
    clearReview();
  }
  function changeRate(value: string) {
    if (locked) return;
    setLineTouched(true);
    setHourlyRate(value);
    setLines(rows => rows.map(row => ({ ...row, hourlyRate: value })));
    resetLineDependentRefund();
    clearReview();
  }
  function updateMedia(itemId: number, field: 'busy' | 'pending', value: boolean) {
    setMedia(current => Boolean(current[itemId]?.[field]) === value
      ? current : { ...current, [itemId]: { ...current[itemId], [field]: value } });
  }
  function applyReceipts(nextReceipts: ReturnReceiptDraft[]) {
    setReceipts(nextReceipts);
    clearReview();
  }
  function defaultMoney(suggestedAmount = '', preferTransfer = false): ReturnMoneyDraft {
    const preferredMethod: ReturnMoneyDraft['method'] = preferTransfer ? 'transfer' : 'cash';
    const first = data?.accounts.find(row => row.method === preferredMethod);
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
      }
      return;
    }
    if (mode === 'offset') {
      const otherOffsets = receipts.reduce((sum, r, idx) => sum + (idx !== existingIdx && r.method === 'deposit_offset' && /^\d+$/.test(r.amount || '') ? Number(r.amount) : 0), 0);
      const available = Math.max((data?.depositHeld ?? 0) - otherOffsets, 0);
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
      } else {
        applyReceipts([...receipts, nextRow]);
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
    } else {
      applyReceipts([...receipts, nextRow]);
    }
  }
  async function handleSubmit() {
    if (!api || !data || locked || running.current || badSettlement) return;
    if (qrBusy) {
      setError('Đang tải ảnh QR — chờ hoàn tất rồi bấm lại.');
      top();
      return;
    }
    if (mediaPending) {
      setError('Lưu hoặc bỏ các tệp đã chọn trước khi xác nhận trả xe.');
      return;
    }
    Keyboard.dismiss();
    setError('');
    try {
      const latestFeeInput = returnFeeInput(data, lines);
      running.current = true;
      setSubmitting(true);
      abort.current = new AbortController();
      let activeFees = fees;
      if (!activeFees || !feeInput || feeSig !== currentLineSig) {
        activeFees = await api.returnPreview(id, latestFeeInput, abort.current.signal);
        if (!alive.current) return;
        setFees(activeFees);
        setFeeInput(latestFeeInput);
        setFeeSig(currentLineSig);
      }
      if (activeFees.totals.earlyDiscount !== earlyDiscount || activeFees.totals.lateFee !== suggestedLate ||
          activeFees.totals.repairFee !== suggestedRepair || activeFees.after.depositHeld !== depositHeld ||
          activeFees.after.rentalRefundable !== rentalRefundable || activeFees.after.rentalRemaining !== remaining) {
        setInitialRental('');
        setReviewedRental('');
        setError('Số liệu đối chiếu đã thay đổi. Kiểm tra lại phần thu và hoàn tiền trước khi xác nhận.');
        top();
        return;
      }
      const settlementInput = returnSettlementInput(
        data,
        activeFees,
        latestFeeInput,
        receipts.filter(row => suggestedByKind[row.kind] > 0).map(row => ({ ...row, paidAt })),
        rentalRefund && { ...rentalRefund, ...deferredRecipient, paidAt },
        activeDepositRefund && effectiveDepositHeld > 0 ? { ...activeDepositRefund, ...deferredRecipient, paidAt } : null,
        overpaymentAck,
        currentNowMs(),
        deferredRecipient,
        activeDepositRefundTransfer && effectiveDepositHeld > 0 ? { ...activeDepositRefundTransfer, ...deferredRecipient, paidAt } : null,
      );
      const reviewed = await api.returnSettlementPreview(id, settlementInput, abort.current.signal);
      if (!alive.current) return;
      if (reviewed.overpayment && !reviewed.overpaymentAcknowledged) {
        setOverpaymentPrompt({ totalIncrease: reviewed.totals.totalIncrease });
        setError(`Tiền thực thu vượt phần còn thiếu (+${money(reviewed.totals.totalIncrease)}). Tick xác nhận khoản thu vượt bên dưới rồi bấm lại.`);
        return;
      }
      await action.submit({ ...settlementInput, settlement_snapshot: reviewed.snapshot });
      if (draftKey) void clearFormDraft(draftKey);
    } catch (cause) {
      if (alive.current) {
        setError((cause as Error).message);
        top();
      }
    } finally {
      running.current = false;
      if (alive.current) setSubmitting(false);
    }
  }
  const timeIssue = !validDraftTime(returnedAt) ? 'Chưa nhập ngày giờ khách trả thực tế.'
    : futureReturn ? 'Thời gian trả xe không được nằm trong tương lai.' : '';
  const freshFees = feeSig === currentLineSig ? fees : null;
  const activeItemCount = data?.activeItemCount ?? data?.items.rows.filter(row => !row.completedAt).length ?? 0;
  const estimates = lines.map(line => ({ line, estimate: estimateReturnLine(line.vehicle, returnedAt, hourlyRate) }));
  const suggestedLate = freshFees?.totals.lateFee ?? estimates.reduce((total, { line, estimate }) =>
    total + (estimate.late ? Number(line.lateOverride || estimate.suggested) : 0), 0);
  const suggestedRepair = freshFees?.totals.repairFee ?? lines.reduce((total, line) => total + Number(line.repairFee || 0), 0);
  const earlyDiscount = freshFees?.totals.earlyDiscount ?? lines.reduce((total, line) => total + Number(line.earlyDiscount || 0), 0);
  const adjustment = suggestedLate + suggestedRepair - earlyDiscount;
  const baseTotal = data?.totalAmount ?? null, paid = data?.rentalPaid ?? null;
  const total = freshFees?.after.totalAmount ?? (baseTotal === null ? null : baseTotal + adjustment);
  const due = total === null || paid === null ? null : total - paid;
  const initialRemaining = data?.rentalRemaining ?? null;
  const remaining = freshFees?.after.rentalRemaining ?? (initialRemaining === null ? null : Math.max(Math.round(initialRemaining + adjustment), 0));
  const depositHeld = freshFees?.after.depositHeld ?? data?.depositHeld ?? 0;
  const rentalRefundable = freshFees?.after.rentalRefundable ?? returnRentalRefundable({
    total_amount: baseTotal, paid_amount: paid, rental_refundable: data?.rentalRefundable,
  }, earlyDiscount, adjustment);
  const closes = freshFees?.after.closesRental ?? (lines.length > 0 && lines.length === activeItemCount);
  const suggestedByKind = { late_fee: suggestedLate, repair_fee: suggestedRepair, rental_debt: Math.max((remaining ?? 0) - suggestedLate - suggestedRepair, 0) };
  const includedReceipts = receipts.filter(row => suggestedByKind[row.kind] > 0);
  const collectedTotal = includedReceipts.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const depositOffsetAllowed = data?.depositOffsetAllowed !== false && freshFees?.depositOffsetAllowed !== false && depositHeld > 0;
  const depositOffsetTotal = includedReceipts.filter(row => row.method === 'deposit_offset').reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const depositOffsetOverError = depositOffsetTotal > depositHeld ? `Tổng khấu trừ vào cọc vượt cọc đang giữ (${money(depositHeld)}).` : '';
  const effectiveDepositHeld = Math.max(depositHeld - depositOffsetTotal, 0);
  const outstandingAfterReceipts = remaining === null ? null : Math.max(remaining - collectedTotal, 0);
  const rentalRefundSelected = Number(rentalRefund?.amount || 0);
  const depositRefundAllowed = closes && outstandingAfterReceipts === 0;
  const activeDepositRefund = depositRefundAllowed ? depositRefund : null;
  const activeDepositRefundTransfer = depositRefundAllowed ? depositRefundTransfer : null;
  const depositRefundSelected = Number(activeDepositRefund?.amount || 0) + Number(activeDepositRefundTransfer?.amount || 0);
  const depositRefundBlockReason = depositRefundAllowed || effectiveDepositHeld <= 0 ? '' : !closes
    ? 'Chưa thể tick đã hoàn cọc vì hợp đồng còn xe chưa nhận lại.'
    : outstandingAfterReceipts === null ? 'Chưa thể tick đã hoàn cọc: cần đối chiếu tiền hợp đồng.'
      : `Chưa thể tick «Đã hoàn cọc»: còn ${money(outstandingAfterReceipts)} chưa ghi nhận thu. Nếu chưa thu thì chọn chưa hoàn cọc.`;
  const depositOverLimitError = activeDepositRefund && depositRefundSelected > effectiveDepositHeld
    ? `Số tiền hoàn cọc vượt cọc còn giữ ${money(effectiveDepositHeld)}. Tiền thuê trả sớm ghi vào mục hoàn tiền thuê.` : '';
  const rentalKey = (value: number) => JSON.stringify([currentLineSig, rentalRefundable, value]);
  const currentRentalKey = rentalKey(rentalRefundSelected);
  const showRentalReview = rentalRefundSelected > 0 && initialRental !== currentRentalKey;
  const reviewRental = showRentalReview && reviewedRental !== currentRentalKey;
  const rentalAnomalyExcess = Math.max(rentalRefundSelected - rentalRefundable, 0);
  const refundDeferred = !activeDepositRefund && effectiveDepositHeld > 0;
  const transferSelected = Boolean(activeDepositRefund && (activeDepositRefundTransfer || activeDepositRefund.method !== 'cash')
    || rentalRefund && rentalRefund.method !== 'cash');
  const recipientError = deferredRecipient.recipientAccount.trim() && !validRefundAccount(deferredRecipient.recipientAccount)
    ? 'STK cần 3–34 chữ/số hoặc dấu gạch nối; chấp nhận dấu chấm và khoảng trắng phân nhóm.' : '';
  const readyMoney = (row: ReturnMoneyDraft | ReturnReceiptDraft) => /^[1-9]\d{0,12}$/.test(row.amount)
    && (row.method === 'deposit_offset' ? depositOffsetAllowed : data?.accounts.some(account => account.method === row.method && String(account.id) === row.account));
  const depositReviewKey = data?.depositWarning && (closes || depositOffsetTotal > 0) ? `${data.id}/${data.revision}/${data.depositWarning}/${depositHeld}` : '';
  const earlyOverTotalError = earlyDiscount > 0 && (total === null || total < 0)
    ? 'Tiền giảm do trả sớm vượt tổng tiền thuê hoặc tiền thuê chưa được đối chiếu.' : '';
  const receiptBlockReason = (() => {
    for (const row of includedReceipts) {
      const label = quickCollectionDefs.find(d => d.kind === row.kind)?.title ?? 'khoản thu';
      if (!/^[1-9]\d{0,12}$/.test(row.amount)) return `Nhập số tiền lớn hơn 0 đ cho mục «${label}».`;
      if (row.method === 'deposit_offset') {
        if (!depositOffsetAllowed) return 'Hợp đồng đã thu qua tài khoản công ty không được khấu trừ vào cọc.';
      } else if (!data?.accounts.some(account => account.method === row.method && String(account.id) === row.account)) {
        return `Chọn tài khoản / két nhận tiền cho mục «${label}».`;
      }
    }
    return '';
  })();
  const depositMoneyBlockReason = !activeDepositRefund || effectiveDepositHeld <= 0 ? ''
    : !depositRefundAllowed ? depositRefundBlockReason
      : !/^[1-9]\d{0,12}$/.test(activeDepositRefund.amount) || (activeDepositRefundTransfer && !/^[1-9]\d{0,12}$/.test(activeDepositRefundTransfer.amount))
        ? 'Nhập số tiền cọc đã hoàn lớn hơn 0 đ cho từng hình thức.'
        : !readyMoney(activeDepositRefund) || (activeDepositRefundTransfer && !readyMoney(activeDepositRefundTransfer))
          ? 'Chọn tài khoản / két thực tế đã chi hoàn cọc.' : '';
  const rentalMoneyBlockReason = !rentalRefund ? ''
    : !/^[1-9]\d{0,12}$/.test(rentalRefund.amount) ? 'Nhập số tiền thuê thực tế đã hoàn lớn hơn 0 đ.'
      : !readyMoney(rentalRefund) ? 'Chọn tài khoản / két thực tế đã chi hoàn tiền thuê.' : '';
  const settlementBlockReason = depositReviewKey && reviewedDeposit !== depositReviewKey
    ? 'Đối chiếu cọc hợp đồng với phiếu thu trước khi xác nhận trả xe.'
    : earlyOverTotalError || depositOffsetOverError || receiptBlockReason || depositOverLimitError || depositMoneyBlockReason
      || (reviewRental ? 'Kiểm tra lại số tiền thuê đã hoàn hoặc bỏ chọn hoàn thuê.' : '')
      || rentalMoneyBlockReason
      || ((refundDeferred || transferSelected) && recipientError ? recipientError : '')
      || ((includedReceipts.length || rentalRefund || activeDepositRefund) && !validDraftTime(paidAt) ? 'Nhập thời điểm thực tế thu / hoàn hợp lệ.' : '');
  const badSettlement = Boolean(settlementBlockReason);
  const pendingRefundAmount = pendingReturnRefund(effectiveDepositHeld, rentalRefundable - rentalRefundSelected, outstandingAfterReceipts);

  function changeDepositRefundMethod(next: ReturnMoneyDraft['method'] | 'split') {
    if (!depositRefund) return;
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
        <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '700' }}>
          Tổng hoàn cọc {money(depositRefundSelected)} / {money(effectiveDepositHeld)}.
        </Text>
      </>}
    </View>;
  }

  function moneyFields<T extends ReturnMoneyDraft | ReturnReceiptDraft>(value: T, onChange: (next: T) => void, refund = false) {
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
    </View>;
  }
  const overlays = <>
    {resolving && <ConfirmEdit title="Đối chiếu trả xe?" message="Nếu đã ghi, mở phiếu gốc để kiểm tra. Nếu chưa ghi, khóa mã cũ và giữ biểu mẫu để kiểm tra lại."
      confirmLabel="Đối chiếu với máy chủ" onCancel={() => setResolving(false)} onConfirm={() => {
        setResolving(false); void action.resolve().then(() => {
          if (alive.current) { setFees(null); setFeeInput(null); setFeeSig(''); clearReview(); }
        });
      }} />}
    {action.exit && <ConfirmEdit title={action.busy || mediaBusy || qrBusy ? 'Đang xử lý lượt trả xe' : 'Rời bước trả xe?'} busy={action.busy || mediaBusy || qrBusy}
      message={action.busy || mediaBusy || qrBusy ? 'Chờ máy chủ xác nhận kết quả.' : 'Nội dung chưa gửi sẽ mất. Mã yêu cầu đã gửi vẫn được giữ để đối chiếu.'}
      confirmLabel="Rời bước trả xe" onCancel={action.dismissExit} onConfirm={() => { if (!mediaBusy && !qrBusy) action.leave(); }} />}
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
  const openRows = data.items.rows.filter(row => !row.completedAt);
  const doneRows = data.items.rows.filter(row => row.completedAt);
  const callout = { color: theme.muted, fontSize: 13, lineHeight: 20 };
  const bodyText = { color: theme.text, fontSize: 14, lineHeight: 21 };
  const heading = { color: theme.text, fontSize: 17, fontWeight: '700' as const };
  const canSelect = (row: (typeof openRows)[number]) => !vehicleChoiceLocked && row.available && !query.isPlaceholderData;
  const noReturn = !data.available || activeItemCount === 0;
  const footerIssue = mediaBusy ? 'Đang tải ảnh / video — chờ hoàn tất rồi xác nhận.'
    : qrBusy ? 'Đang đọc / lưu ảnh QR — chờ hoàn tất rồi xác nhận.'
      : mediaPending ? 'Lưu hoặc bỏ tệp đang chờ trước khi xác nhận.'
        : !lines.length ? (noReturn ? '' : 'Chọn ít nhất 1 xe cần trả.')
          : timeIssue || settlementBlockReason
            || (query.isError ? 'Cần tải lại thông tin hợp đồng để đối chiếu.'
              : overpaymentPrompt && !overpaymentAck ? 'Xác nhận khoản thu vượt trước khi trả xe.' : '');
  const footer = <View style={{ gap: 8, padding: 12, borderTopWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
    {!!footerIssue && <Text accessibilityLiveRegion="polite" style={callout}>{footerIssue}</Text>}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
      <Button size="sm" secondary label={noReturn ? 'Đóng' : 'Hủy'} disabled={submitting || action.busy} onPress={() => router.back()} />
      {!noReturn && <Button size="sm" label={`Xác nhận trả ${lines.length} xe`} loading={submitting || action.busy}
        disabled={locked || mediaPending || !lines.length || !!timeIssue || query.isError || !!depositOverLimitError ||
          !!depositOffsetOverError || badSettlement || Boolean(overpaymentPrompt && !overpaymentAck)}
        onPress={() => { void handleSubmit(); }} />}
    </View>
  </View>;
  return <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
    <Stack.Screen options={{ title: `Trả xe · ${data.code}` }} />
    <KeyboardFormScrollView ref={scroll} footer={footer} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      contentContainerStyle={{ padding: 16, paddingBottom: 24, gap: 14, maxWidth: 760, width: '100%', alignSelf: 'center' }}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={theme.primary} />}>
      {!!data.customerName && <Text style={callout}>{data.code} · {data.customerName}</Text>}
      {!!draftNotice && <InfoBanner tone="info" title="Khôi phục bản nhập tạm" message={draftNotice} />}
      {!!error && <InlineError message={error} />}
      {!!action.error && <InlineError message={action.error} />}
      {!!action.notice && <Text accessibilityLiveRegion="polite" style={bodyText}>{action.notice}</Text>}
      {query.isError && <InlineError message="Chưa cập nhật được dữ liệu trả xe. Giữ nội dung và tải lại trước khi lưu." />}
      {noReturn && (doneRows.length > 0 && activeItemCount === 0
        ? <>
          <Text style={bodyText}>Tất cả xe trong hợp đồng đã được trả. Chọn thao tác trên hồ sơ bên dưới.</Text>
          <Disclosure title="Xem tình trạng xe sau trả">
            {doneRows.map(row => <KeyValueRow key={row.id} label={row.license || row.name} value={`Đã trả ${dateTime(row.completedAt ?? '')}`} />)}
          </Disclosure>
        </> : <InlineError message={data.blockedReason || 'Hợp đồng chưa cho phép trả xe.'} />)}

      {!noReturn && <>
        <Card style={{ gap: 14 }}>
          <Text accessibilityRole="header" style={heading}>1. Xe trả và phí thực tế</Text>
          {activeItemCount > 1 && <Text style={callout}>Chỉ tích xe khách thực tế trả. Xe chưa chọn tiếp tục thuê; trả từng xe không tự giảm doanh số tổng của hợp đồng.</Text>}
          <Text style={{ ...bodyText, fontWeight: '700' }}>Ngày giờ khách trả thực tế (24h) *</Text>
          <DateField label="Ngày khách trả thực tế" value={returnedDay} disabled={locked} onChange={day => changeReturnedAt(day, returnedClock)} />
          <TimeField label="Giờ khách trả thực tế" value={returnedClock} disabled={locked} onChange={clock => changeReturnedAt(returnedDay, clock)} />
          <Text style={callout}>Nhập đúng giờ khách trả xe. Không lấy giờ hiện tại nếu khách đã trả trước mà giờ mới ghi nhận.</Text>
          {!!timeIssue && <InlineError message={returnedAt ? timeIssue : 'Chưa nhập ngày giờ khách trả.'} />}
          <FormField label="Đơn giá trễ / giờ — gợi ý (VNĐ)" value={hourlyRate} keyboardType="number-pad" editable={!locked} maxLength={7}
            hint="Chỉ để gợi ý phí quá hạn. Số tiền thu thực tế nhập bên dưới / mục thu phí, không bắt khớp gợi ý."
            onChangeText={value => changeRate(value.replace(/\D/g, ''))}
            onBlur={() => { if (!hourlyRate) changeRate(String(DEFAULT_LATE_HOURLY_RATE)); }} />
        </Card>
        {openRows.map(row => {
          const line = lines.find(item => item.vehicle.id === row.id);
          const estimate = estimateReturnLine(row, returnedAt, hourlyRate);
          const label = [row.name, row.license].filter(Boolean).join(' · ') || `Xe #${row.vehicleId}`;
          return <Card key={row.id} style={{ gap: 7 }}>
            <CheckboxField label={label} checked={!!line} disabled={!canSelect(row)} onChange={checked => {
              if (!canSelect(row) || (checked && lines.length >= 50)) {
                if (checked && lines.length >= 50) setError('Mỗi lượt chọn tối đa 50 xe.');
                return;
              }
              setLineTouched(true);
              if (checked) {
                const draft = { ...(savedLines[row.id] ?? newReturnLine(row)), vehicle: row, hourlyRate };
                setLines(previous => [...previous, syncReturnLineTiming(draft, returnedAt, data.ownership)]);
              } else if (line) {
                setSavedLines(previous => ({ ...previous, [row.id]: line }));
                setLines(previous => previous.filter(item => item.vehicle.id !== row.id));
              }
              resetLineDependentRefund();
              clearReview();
            }} />
            <Disclosure title="Thời gian thuê / hạn trả">
              <Text style={bodyText}>Thuê {dateTime(row.startsAt ?? '')} → hạn {dateTime(row.returnAt ?? '')}</Text>
            </Disclosure>
            {!!row.blockedReason && <Text style={callout}>{row.blockedReason}</Text>}
            {line && <>
              <Disclosure title="Xem vị trí GPS"><ReturnVehicleGps vehicleId={row.vehicleId} /></Disclosure>
              <Text style={bodyText}>{estimate.late ? lateEstimateText(estimate) : estimate.early
                ? earlyEstimateText(estimate, row.dailyPrice) : 'Trả đúng hạn · không điều chỉnh'}</Text>
              {estimate.late && <>
                {estimate.missingDayPrice && !line.lateOverride && <InlineError message="Chưa có giá ngày để gợi ý. Nhập phí thực tế, kể cả 0đ." />}
                {estimate.suggested > 0 && <Text style={callout}>Gợi ý phí quá hạn: {money(estimate.suggested)} — chỉ tham khảo, nhập đúng số khách đã trả.</Text>}
                <FormField label="Phí quá hạn ghi vào hợp đồng (+)"
                  value={formatMoneyDigits(line.lateOverride || (estimate.missingDayPrice ? '' : String(estimate.suggested)))}
                  keyboardType="number-pad" editable={!locked} maxLength={17}
                  onChangeText={lateOverride => editLine(row.id, { lateOverride: lateOverride.replace(/\D/g, '').slice(0, 13) })} />
                <Button size="sm" secondary label="Không thu phí quá hạn (0đ)" disabled={locked} onPress={() => editLine(row.id, { lateOverride: '0' })} />
              </>}
              {estimate.early && !data.ownership && (() => {
                const currentAmount = Number(line.earlyDiscount || 0);
                const mode = earlyModes[row.id] ?? (currentAmount === 0 ? 'none' : estimate.suggested > 0 && currentAmount === estimate.suggested ? 'suggested' : 'custom');
                const selectMode = (nextMode: 'none' | 'suggested' | 'custom') => {
                  setEarlyModes(prev => ({ ...prev, [row.id]: nextMode }));
                  if (nextMode === 'none') editLine(row.id, { earlyDiscount: '0', earlyTouched: true });
                  else if (nextMode === 'suggested') editLine(row.id, { earlyDiscount: String(estimate.suggested), earlyTouched: true });
                  else editLine(row.id, { earlyDiscount: currentAmount > 0 ? String(currentAmount) : '', earlyTouched: true });
                };
                return <View style={{ gap: 8, paddingTop: 4 }}>
                  <Text style={{ ...bodyText, fontWeight: '800' }}>
                    {`KHÁCH TRẢ SỚM${estimate.unusedDays ? ` ${estimate.unusedDays} NGÀY` : ' (DƯỚI 1 NGÀY)'}`}
                  </Text>
                  {estimate.suggested > 0 && <Text style={callout}>Mức giảm tham khảo: {money(estimate.suggested)}</Text>}
                  <Text style={{ color: theme.muted, fontSize: 12, fontWeight: '700', letterSpacing: 0.4 }}>XỬ LÝ TIỀN THUÊ</Text>
                  <SettlementOption label="Không giảm tiền thuê (0đ)" selected={mode === 'none'} disabled={locked} onPress={() => selectMode('none')} />
                  {estimate.suggested > 0 && <SettlementOption label={`Giảm theo gợi ý ${money(estimate.suggested)}`} selected={mode === 'suggested'} disabled={locked} onPress={() => selectMode('suggested')} />}
                  <SettlementOption label="Nhập số tiền khác" selected={mode === 'custom'} disabled={locked} onPress={() => selectMode('custom')} />
                  {mode === 'custom' && <FormField label="Giảm tiền thuê do trả sớm (−)"
                    value={formatMoneyDigits(line.earlyDiscount)} keyboardType="number-pad" editable={!locked} maxLength={17}
                    onChangeText={earlyDiscount => {
                      setEarlyModes(prev => ({ ...prev, [row.id]: 'custom' }));
                      editLine(row.id, { earlyDiscount: earlyDiscount.replace(/\D/g, '').slice(0, 13), earlyTouched: true });
                    }} />}
                  <Text style={callout}>{currentAmount > 0 ? 'Đang giảm ' + money(currentAmount) : 'Giữ nguyên tiền thuê'}. Chỉ ghi hoàn thuê khi đã trả tiền cho khách.</Text>
                </View>;
              })()}
              <Disclosure title={Number(line.repairFee) ? `Phí sửa chữa · ${money(Number(line.repairFee))}` : 'Phí sửa chữa (nếu có)'}>
                <FormField label="Thu sửa chữa do khách làm hỏng (VNĐ)" value={formatMoneyDigits(line.repairFee)} keyboardType="number-pad"
                  editable={!locked} maxLength={17} onChangeText={repairFee => editLine(row.id, { repairFee: repairFee.replace(/\D/g, '').slice(0, 13) })} />
                {Number(line.repairFee) > 0 && <FormField label="Nội dung hư hỏng / sửa chữa" value={line.repairNote} editable={!locked}
                  maxLength={1000} onChangeText={repairNote => editLine(row.id, { repairNote })} />}
              </Disclosure>
            </>}
          </Card>;
        })}
        {!!lines.length && <>
          <Disclosure title={`Đối chiếu tiền thuê · Cọc giữ ${money(depositHeld)}${due === null ? '' : ` · ${due < 0 ? 'Thu thừa' : 'Còn thiếu'} ${money(Math.abs(due))}`}`}>
            <KeyValueRow label="Điều chỉnh tiền thuê" value={`${adjustment > 0 ? '+' : adjustment < 0 ? '−' : ''}${money(Math.abs(adjustment))}`} />
            <KeyValueRow label="Tiền thuê sau trả xe" value={total === null ? 'Chưa có' : money(total)} />
            <KeyValueRow label="Đã thu tiền thuê" value={money(paid ?? 0)} />
            <KeyValueRow label={due !== null && due < 0 ? 'Thu thừa' : 'Còn thiếu (không trừ cọc)'} value={due === null ? '—' : money(Math.abs(due))} />
            <KeyValueRow label="Cọc đang giữ" value={money(depositHeld)} />
          </Disclosure>
          <Card style={{ gap: 12 }}>
            <Text accessibilityRole="header" style={heading}>2. Thu phí và hoàn tiền</Text>
            {!!data.depositWarning && <InfoBanner tone="warning" title="Đối chiếu tiền cọc" message={`${data.depositWarning} Nếu sai, sửa phiếu thu trước khi trả xe.`} />}
            {!!depositReviewKey && <CheckboxField label="Đã kiểm tra chứng từ, cọc thực thu đúng với phiếu" checked={reviewedDeposit === depositReviewKey} disabled={locked}
              onChange={checked => { setReviewedDeposit(checked ? depositReviewKey : ''); clearReview(); }} />}
            <Disclosure title="Hồ sơ cần kiểm tra khi trả xe">
              {contractReturnGuide(data.depositOffsetAllowed === false, estimates.some(row => row.estimate.early), estimates.some(row => row.estimate.late))
                .map(item => <Text key={item} style={callout}>• {item}</Text>)}
            </Disclosure>
            <Text style={bodyText}>Chỉ chọn khoản đã thực nhận hoặc đã hoàn cho khách. Mỗi khoản tạo một phiếu thu/chi cùng lượt xác nhận. Số tiền gợi ý chỉ tham khảo — nhập đúng số khách đã trả, không bắt khớp.</Text>
            {data.depositOffsetAllowed === false && depositHeld > 0 && <Text style={callout}>Hợp đồng có giao dịch qua TK công ty: cần hoàn nguyên cọc ({money(depositHeld)}) và thu riêng phí trả xe (không khấu trừ vào cọc).</Text>}
            {depositOffsetTotal > 0 && <Text style={bodyText}>Đã chọn Trừ vào cọc: {money(depositOffsetTotal)} · Cọc còn lại sau khấu trừ: {money(effectiveDepositHeld)}.</Text>}
            {!!depositOffsetOverError && <InlineError message={depositOffsetOverError} />}
            <Disclosure title="Sửa thời điểm thu / hoàn">
              <RentalDateTime label="thực tế thu / hoàn (24h)" value={paidAt} disabled={locked} onChange={value => { setPaidAt(value); clearReview(); }} />
            </Disclosure>
          </Card>

          {quickCollectionDefs.filter(def => suggestedByKind[def.kind] > 0).map(def => {
            const suggested = suggestedByKind[def.kind];
            const idx = receipts.findIndex(row => row.kind === def.kind);
            const row = receipts[idx];
            const isOffset = row?.method === 'deposit_offset';
            return <Card key={def.kind} style={{ gap: 10 }}>
              <Text accessibilityRole="header" style={heading}>{def.title} · gợi ý {money(suggested)}</Text>
              <Text style={callout}>Gợi ý {money(suggested)} — có thể sửa theo số khách đã trả; không bắt khớp.</Text>
              <CheckboxField label={def.toggleLabel} checked={!!row && !isOffset} disabled={locked}
                onChange={enabled => selectQuickReceiptMode(def.kind, enabled ? 'cash_bank' : 'none', suggested)} />
              {depositOffsetAllowed && <CheckboxField label="Trừ vào cọc (ghi nhận doanh thu, không sinh giao dịch ngân hàng/két)"
                checked={isOffset} disabled={locked} onChange={enabled => selectQuickReceiptMode(def.kind, enabled ? 'offset' : 'none', suggested)} />}
              {row && moneyFields(row, next => applyReceipts(receipts.map((item, index) => index === idx ? next : item)))}
            </Card>;
          })}

          {(estimates.some(row => row.estimate.early) || rentalRefundable > 0 || Boolean(rentalRefund)) ? (
            <Card style={{ gap: 10 }}>
              <Text accessibilityRole="header" style={heading}>XỬ LÝ TIỀN THUÊ · Hoàn tiền thuê theo đối chiếu: {money(rentalRefundable)}</Text>
              <CheckboxField label="Đã hoàn tiền thuê do trả sớm" checked={Boolean(rentalRefund)} disabled={locked}
                onChange={checked => {
                  setInitialRental(checked && rentalRefundable ? rentalKey(rentalRefundable) : '');
                  setReviewedRental('');
                  setRentalRefund(checked ? defaultMoney(rentalRefundable ? String(rentalRefundable) : '', true) : null); clearReview(); }} />
              <Text style={callout}>{rentalRefundable > 0
                ? 'Ghi riêng tiền thuê đã hoàn, cộng với hoàn cọc thành tổng tiền trả khách. Chưa hoàn thì để trống; có thể ghi phiếu chi sau.'
                : 'Mức đối chiếu hiện là 0 đ. Nếu đã hoàn, khoản chi sẽ được ghi vào Bất thường HĐ.'}</Text>
              {rentalAnomalyExcess > 0 && <Text style={callout}>Khoản vượt {money(rentalAnomalyExcess)} sẽ được lưu vào Bất thường HĐ.</Text>}
              {rentalRefund && moneyFields(rentalRefund, setRentalRefund, true)}
              {showRentalReview && <CheckboxField label={'Tôi xác nhận đã hoàn ' + money(rentalRefundSelected) + ' tiền thuê, ngoài tiền cọc.'}
                checked={!reviewRental} disabled={locked} onChange={checked => setReviewedRental(checked ? currentRentalKey : '')} />}
            </Card>
          ) : (
            <Card style={{ gap: 8 }}>
              <Disclosure title="Hoàn tiền thuê ngoài đối chiếu (nếu có)">
                <CheckboxField label="Đã hoàn tiền thuê do trả sớm" checked={false} disabled={locked}
                  onChange={checked => {
                    if (!checked) return;
                    setInitialRental('');
                    setReviewedRental('');
                    setRentalRefund(defaultMoney('', true));
                    clearReview();
                  }} />
                <Text style={callout}>Mức đối chiếu hiện là 0 đ. Chỉ chọn nếu thực tế đã hoàn tiền thuê; khoản chi sẽ được ghi vào Bất thường HĐ.</Text>
              </Disclosure>
            </Card>
          )}

          {effectiveDepositHeld > 0 && <Card style={{ gap: 12 }}>
            <Text accessibilityRole="header" style={heading}>{depositOffsetTotal > 0
              ? `XỬ LÝ TIỀN CỌC · Cọc còn lại sau khấu trừ (gốc ${money(depositHeld)}): ${money(effectiveDepositHeld)}`
              : `XỬ LÝ TIỀN CỌC · Cọc còn giữ: ${money(effectiveDepositHeld)}`}</Text>
            <SettlementOption label={`Chưa hoàn cọc — trả xe ngay, tổng chờ kế toán hoàn ${money(pendingRefundAmount)}`}
              selected={refundDeferred} disabled={locked} onPress={() => { setDepositRefund(null); setDepositRefundTransfer(null); clearReview(); }} />
            <SettlementOption label="Đã hoàn cọc cho khách" selected={Boolean(activeDepositRefund)}
              disabled={locked || !depositRefundAllowed}
              onPress={() => {
                if (!activeDepositRefund) {
                  setDepositRefund(defaultMoney(String(effectiveDepositHeld), true));
                  setDepositRefundTransfer(null);
                  clearReview();
                }
              }} />
            {!!depositRefundBlockReason && <Text style={callout}>{depositRefundBlockReason}</Text>}
            {!!depositOverLimitError && <InlineError message={depositOverLimitError} />}
            {refundDeferred && <Text style={callout}>Mặc định giữ cọc để xác nhận trả xe. Gửi QR hoặc STK bên dưới lên Telegram nếu kế toán hoàn sau; khi đã chuyển tiền mới ghi phiếu chi.</Text>}
            {activeDepositRefund && depositRefundFields()}
          </Card>}

          {(refundDeferred || transferSelected) && <Card style={{ gap: 12 }}>
            <Text style={callout}>{refundDeferred && !transferSelected
              ? 'Không bắt buộc. Có QR đã lưu thì để trống; khách đưa STK thì nhập tại đây. Không cần chọn tài khoản chi khi chưa hoàn tiền.'
              : 'Thông tin khách nhận dùng chung cho hoàn cọc và hoàn tiền thuê. Không bắt buộc; tải QR để tự điền hoặc nhập ngân hàng / số TK / tên chủ TK nếu khách đã cung cấp.'}</Text>
            <RefundQrReader key={lines[0].vehicle.id} id={id} itemId={lines[0].vehicle.id} value={deferredRecipient}
              onPendingChange={setQrBusy} onRead={(fields, before) => { setDeferredRecipient(old => mergeMobileRefundRecipient(old, fields, before)); clearReview(); }} />
            <FormField label="Ngân hàng nhận của khách (tuỳ chọn)" value={deferredRecipient.bank} editable={!locked} maxLength={150}
              onChangeText={bank => { setDeferredRecipient(old => ({ ...old, bank })); clearReview(); }} />
            <FormField label="Số tài khoản khách nhận (tuỳ chọn)" value={deferredRecipient.recipientAccount} editable={!locked} maxLength={64}
              error={recipientError || undefined}
              onChangeText={recipientAccount => { setDeferredRecipient(old => ({ ...old, recipientAccount })); clearReview(); }} />
            <FormField label="Tên chủ tài khoản nhận (tuỳ chọn)" value={deferredRecipient.recipientName} editable={!locked} maxLength={150}
              onChangeText={recipientName => { setDeferredRecipient(old => ({ ...old, recipientName })); clearReview(); }} />
          </Card>}
          <Card style={{ gap: 8 }}>
            <Text accessibilityRole="header" style={heading}>TỔNG KẾT QUYẾT TOÁN</Text>
            <KeyValueRow label="Giảm tiền thuê" value={money(earlyDiscount)} />
            <KeyValueRow label="Hoàn tiền thuê" value={money(rentalRefundSelected)} />
            <KeyValueRow label="Hoàn tiền cọc" value={money(depositRefundSelected)} />
            <KeyValueRow label="Phí phát sinh" value={money(suggestedLate + suggestedRepair)} />
            <View style={{ borderTopWidth: 1, borderColor: theme.border, paddingTop: 8, marginTop: 2 }}>
              <KeyValueRow label="TỔNG THỰC CHI" value={money(depositRefundSelected + rentalRefundSelected)} emphasize valueColor={theme.primary} />
            </View>
            <Text style={callout}>
              Đã chọn thu: {money(collectedTotal)} · Còn phải thu sau lượt này: {outstandingAfterReceipts === null ? 'Chưa đối chiếu' : money(outstandingAfterReceipts)}
            </Text>
            <Text style={callout}>
              Cọc còn giữ sau lượt này: {money(Math.max(0, effectiveDepositHeld - depositRefundSelected))}
              {rentalRefundable - rentalRefundSelected > 0 ? ` · Tiền thuê còn chờ hoàn: ${money(Math.max(0, rentalRefundable - rentalRefundSelected))}` : ''}
            </Text>
          </Card>
          <Text style={callout}>Chuyển khoản hoàn tiền: đối chiếu QR / số tài khoản khách trong ảnh hồ sơ. Ứng dụng ghi nhận khoản đã hoàn, không tự chuyển tiền ngân hàng.</Text>
          {lines.map(({ vehicle }) => <InlineRecordMedia key={vehicle.id}
            target={{ entity: 'contracts', id: Number(id), kind: 'return', referenceId: vehicle.id }}
            title={`Ảnh trả xe và hồ sơ · ${vehicle.license || vehicle.name}`}
            description="Tải nhanh ảnh xe. Ảnh hợp đồng đã ký và bill chuyển khoản nằm ở tab Tải ảnh chi tiết. Lưu ảnh ở đây; gửi cả bộ Telegram ở bước cuối."
            returnDocuments
            onBusyChange={busy => updateMedia(vehicle.id, 'busy', busy)}
            onPendingChange={pending => updateMedia(vehicle.id, 'pending', pending)}
            disabled={writeLocked} />)}
          <Text style={callout}>Chỉ ghi phiếu cho khoản đã chọn thu / hoàn. Còn nợ: giữ hợp đồng Chờ tất toán.</Text>
        </>}
      </>}
      {doneRows.length > 0 && <Card style={{ gap: 12 }}>
        <Text accessibilityRole="header" style={heading}>Hồ sơ xe đã trả</Text>
        {doneRows.map(row => {
          const itemId = String(row.id);
          return <View key={row.id} style={{ gap: 8 }}>
            <KeyValueRow label={row.license || row.name} value={`${data.code} · ${dateTime(row.completedAt ?? '')}`} />
            <Button size="sm" secondary label="Sửa hồ sơ trả xe" disabled={vehicleChoiceLocked}
              onPress={() => router.push({ pathname: '/return-correction/[id]', params: { id, itemId } })} />
            {data.status === 'completed' && <Button size="sm" secondary label="Bổ sung hoàn cọc" disabled={vehicleChoiceLocked}
              onPress={() => router.push({ pathname: '/deposit-refund/[id]/[itemId]', params: { id, itemId } })} />}
            <Button size="sm" label="Gửi Telegram trả xe" disabled={vehicleChoiceLocked}
              onPress={() => router.push({ pathname: '/contract-telegram/[id]', params: { id, eventKind: 'return', returnItemId: itemId } })} />
          </View>;
        })}
      </Card>}
      {data.items.pages > 1 && <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button size="sm" equalWidth label="Trang trước" secondary disabled={page <= 1 || vehicleChoiceLocked || query.isFetching} onPress={() => setPage(p => p - 1)} />
        <Button size="sm" equalWidth label="Trang tiếp" secondary disabled={page >= data.items.pages || vehicleChoiceLocked || query.isFetching} onPress={() => setPage(p => p + 1)} />
      </View>}
      {!!overpaymentPrompt && <Card style={{ gap: 10 }}>
        <InfoBanner tone="warning" title="Tiền thực thu vượt phần còn thiếu" message={`Tổng phí tăng thêm ${money(overpaymentPrompt.totalIncrease)}. Chỉ xác nhận khi đúng khoản khách đã trả.`} />
        <CheckboxField label="Xác nhận khoản thu vượt số tiền còn thiếu" checked={overpaymentAck} disabled={locked}
          onChange={checked => { setOverpaymentAck(checked); if (checked) setError(''); }} />
      </Card>}
    </KeyboardFormScrollView>
    {overlays}
  </SafeAreaView>;
}
