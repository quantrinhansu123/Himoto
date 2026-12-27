import { useScreenActive } from '@/hooks/use-screen-active';
import { paymentDelay } from '@/lib/poll-delay';
import { useEffect, useRef, useState } from "react";
import {
  Keyboard,
  RefreshControl,
  ScrollView,
  Text,
  View,
  type ScrollViewInstance,
} from "react-native";
import { router } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, MessageCircle, QrCode, ReceiptText, Wallet } from "lucide-react-native";
import type { MobileCollectionMethod } from "@himoto/mobile-contract";
import { validateBackfillPayment } from "../../../shared/mobile-backfill";
import { validDraftTime } from "@himoto/mobile-draft-validation";
import {
  PAYMENT_PURPOSE_LABELS,
  defaultCashbookPaymentPurpose,
  paymentImpact,
  type MobileFinanceContext,
  type MobilePaymentInput,
  type MobilePaymentPurpose,
} from "../../../shared/mobile-finance";
import {
  paymentRenewalLines,
  paymentRenewalTotal,
  suggestedPaymentRenewal,
} from "@/lib/payment-renewal-form";
import { PaymentRenewalFields } from "./payment-renewal-fields";
import { useSession } from "@/providers/session";
import { activeWork } from "@/lib/active-work";
import { haptics } from "@/lib/haptics";
import { toast } from "./toast";
import { usePaymentWrite } from "@/hooks/use-payment-write";
import { usePullToRefresh } from "@/hooks/use-pull-to-refresh";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { formatMoneyDigits } from "@/lib/write-error";
import { dateTime, money, useTheme } from "@/theme";
import {
  Button,
  Card,
  InfoBanner,
  InlineError,
  KeyValueRow,
  SkeletonList,
  StateView,
  StatusBadge,
} from "./ui";
import { CheckboxField, ChoiceField, FormField } from "./form-fields";
import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import { RentalDateTime } from "./rental-date-time";
import { ConfirmEdit } from "./editor-sheet";
import { BillPhoto } from "./bill-photo";
import { isContractDocumentPhoto } from '../../../shared/contract-photos';
import { transferQr } from '../../../shared/transfer-qr';
import { InlineRecordMedia } from "./inline-record-media";

const paymentNow = () =>
  new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 16);
const methods = [
  { value: "cash", label: "Tiền mặt" },
  { value: "transfer", label: "CK tài khoản cá nhân" },
  { value: "company_transfer", label: "CK tài khoản công ty" },
];

function isRefundPurpose(p: MobilePaymentPurpose | null | undefined) {
  return p === "deposit_refund" || p === "rental_refund" || p === "outside_expense";
}

function defaultAmountFor(
  data: MobileFinanceContext,
  purpose: MobilePaymentPurpose,
): string {
  if (purpose === "debt") {
    return data.rentalRemaining && data.rentalRemaining > 0
      ? String(data.rentalRemaining)
      : "";
  }
  if (purpose === "deposit") {
    return data.depositRemaining > 0 ? String(data.depositRemaining) : "";
  }
  if (purpose === "deposit_refund") {
    return data.depositHeld > 0 ? String(data.depositHeld) : "";
  }
  if (purpose === "rental_refund") {
    return data.rentalRefundable > 0 ? String(data.rentalRefundable) : "";
  }
  return "";
}

export function PaymentEditor({
  id,
  backfill = false,
  initialPurpose,
  fromCashbook = false,
  fromSwap = false,
  fromContractMenu = false,
  swapId,
}: {
  id: string;
  backfill?: boolean;
  initialPurpose?: MobilePaymentPurpose;
  fromCashbook?: boolean;
  fromSwap?: boolean;
  fromContractMenu?: boolean;
  swapId?:number;
}) {
  const { session } = useSession();
  if (
    !/^[1-9]\d{0,14}$/.test(id) ||
    !session?.user.permissions.includes("contracts.read") ||
    !session.user.permissions.includes(swapId===undefined?'finance.write':'contracts.return')
  )
    return (
      <StateView
        title="Không mở được bước ghi thu/chi"
        message="Tài khoản cần quyền tài chính để ghi khoản đã thu hoặc hoàn."
      />
    );
  return (
    <PaymentForm
      key={`${session.token}:${session.user.storeId}:${session.user.allStores}:${session.user.permissions.join(",")}:${id}:${backfill}:${initialPurpose ?? ""}:${fromCashbook}:${fromContractMenu}:${swapId??''}`}
      id={id}
      backfill={backfill}
      initialPurpose={initialPurpose}
      fromCashbook={fromCashbook}
      fromSwap={fromSwap}
      fromContractMenu={fromContractMenu}
      swapId={swapId}
    />
  );
}

function PaymentForm({
  id,
  backfill,
  initialPurpose,
  fromCashbook,
  fromSwap,
  fromContractMenu,
  swapId,
}: {
  id: string;
  backfill: boolean;
  initialPurpose?: MobilePaymentPurpose;
  fromCashbook: boolean;
  fromSwap: boolean;
  fromContractMenu: boolean;
  swapId?:number;
}) {
  const theme = useTheme(),
    { api, session } = useSession();
  const [purpose, setPurpose] = useState<MobilePaymentPurpose | null>(
    initialPurpose ?? null,
  );
  const [amount, setAmount] = useState("");
  const [amountTouched, setAmountTouched] = useState(false);
  const [method, setMethod] = useState<MobileCollectionMethod>("cash");
  const [account, setAccount] = useState("");
  const [initialTime] = useState(() => (backfill ? "" : paymentNow()));
  const [paidAt, setPaidAt] = useState(initialTime);
  const [note, setNote] = useState<string | null>(null);
  const [renewalDays, setRenewalDays] = useState("1");
  const [renewalPicks, setRenewalPicks] = useState<Record<
    string,
    string
  > | null>(null);
  const [backfillConfirmed, setBackfillConfirmed] = useState(false);
  const [localError, setLocalError] = useState("");
  const [confirm, setConfirm] = useState<MobilePaymentInput | null>(null);
  const [resolving, setResolving] = useState(false);
  const [savedPurpose, setSavedPurpose] =
    useState<MobilePaymentPurpose | null>(null);

  const dirty =
    (amountTouched && !!amount) ||
    purpose !== (initialPurpose ?? null) ||
    method !== "cash" ||
    !!account ||
    paidAt !== initialTime ||
    note !== null ||
    backfillConfirmed ||
    renewalDays !== "1" ||
    !!Object.keys(renewalPicks || {}).length;

  const action = usePaymentWrite(id, dirty,swapId!==undefined);
  useEffect(() => {
    if (!dirty && !action.busy) return;
    return activeWork.enterDirtyForm();
  }, [dirty, action.busy]);
  const form = useRef<ScrollViewInstance>(null),
    reducedMotion = useReducedMotion();

  useEffect(() => {
    if (!localError && !action.error && !action.key) return;
    const frame = requestAnimationFrame(() =>
      form.current?.scrollTo({ y: 0, animated: !reducedMotion }),
    );
    return () => cancelAnimationFrame(frame);
  }, [localError, action.error, action.key, reducedMotion]);

  const query = useQuery({
    queryKey: [
      "finance",
      session?.user.id,
      session?.user.storeId,
      session?.user.allStores,
      id,
      "editor",
      swapId,
    ],
    queryFn: ({ signal }) => api!.finance(id, 1, signal,swapId),
    enabled: !!api,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const pull = usePullToRefresh(async () => {
    setLocalError("");
    await query.refetch();
  });

  const data = query.data;
  const availablePurposes = (data?.purposes ?? []).filter(
    (p) => !backfill || p !== "renewal",
  );
  const preferred = purpose ?? (fromCashbook && data
    ? defaultCashbookPaymentPurpose(data.rentalRemaining, data.depositHeld) : null);
  const selected: MobilePaymentPurpose =
    preferred && (!data || availablePurposes.includes(preferred))
      ? preferred
      : availablePurposes[0] ?? "debt";
  const isRefund = isRefundPurpose(selected);
  const effectiveAmount = amountTouched
    ? amount
    : data
      ? defaultAmountFor(data, selected)
      : "";
  const rentalRefundOverage =
    selected === "rental_refund" &&
    data &&
    /^[1-9]\d{0,12}$/.test(effectiveAmount) &&
    Number(effectiveAmount) > data.rentalRefundable
      ? Number(effectiveAmount) - data.rentalRefundable
      : 0;
  const submitLabel =
    selected === "outside_expense" ? "Ghi phiếu chi ngoài" : selected === "deposit_refund"
      ? "Ghi phiếu chi trả cọc"
      : selected === "rental_refund"
        ? "Ghi nhận đã hoàn tiền thuê"
        : selected === "renewal"
          ? "Thu tiền và gia hạn"
          : selected === "extra"
            ? "Ghi phiếu thu vào Sổ quỹ"
            : "Ghi nhận thanh toán";
  const picks =
    renewalPicks ??
    (data?.renewalItems?.length === 1
      ? {
          [String(data.renewalItems[0].id)]: suggestedPaymentRenewal(
            data.renewalItems[0].dailyPrice,
            renewalDays,
          ),
        }
      : {});
  const locked =
    action.busy ||
    action.checking ||
    !!action.key ||
    !action.checked ||
    !!action.receipt;
  const defaultNoteForPurpose = (p: MobilePaymentPurpose, code: string) => {
    if (p === "debt") return `Thanh toán cho hợp đồng ${code}`;
    if (p === "deposit") return `Thu cọc hợp đồng_${code}`;
    if (p === "renewal") return `Gia hạn hợp đồng_${code}`;
    if (p === "deposit_refund") return `Hoàn cọc hợp đồng_${code}`;
    if (p === "rental_refund") return `Hoàn tiền thuê hợp đồng_${code}`;
    return `${PAYMENT_PURPOSE_LABELS[p]} · ${code}`;
  };
  const effectiveNote =
    note ?? (backfill ? "" : data ? defaultNoteForPurpose(selected, data.code) : "");
  const available = data?.accounts.filter((row) => row.method === method) ?? [];
  const effectiveAccount =
    account || (available.length === 1 ? `${method}:${available[0].id}` : "");
  const chosenAccountId = effectiveAccount.includes(":") ? effectiveAccount.split(":")[1] : "";
  const showInlineQr =
    !isRefund &&
    !backfill &&
    (method === "transfer" || method === "company_transfer") &&
    Boolean(data && chosenAccountId);
  const [debtQrRequested, setDebtQrRequested] = useState(false);
  const [debtPaidBaseline, setDebtPaidBaseline] = useState<number | null>(null);
  const qrScreenActive = useScreenActive();
  const debtQrEnabled = qrScreenActive && showInlineQr && selected === "debt" && debtQrRequested;
  const qrQuery = useQuery({
    queryKey: ["payment-inline-qr", api?.origin, session?.user.id, id, chosenAccountId],
    queryFn: ({ signal }) =>
      api!.contractQr(id, new URLSearchParams(chosenAccountId ? { account_id: chosenAccountId } : {}), signal),
    enabled: Boolean(api && debtQrEnabled && !action.receipt && !action.key),
    staleTime: 0,
    gcTime: 0,
    refetchInterval: q => {
      if (!debtQrEnabled || action.receipt || action.key) return false;
      const d = q.state.data;
      if (d && !d.configured) return false;
      if (debtPaidBaseline !== null && Math.max(data?.rentalPaid ?? 0, d?.paid ?? 0) > debtPaidBaseline) return false;
      return paymentDelay(q.state);
    },
    refetchIntervalInBackground: false,
  });
  const debtOverpay =
    selected === "debt" &&
    data?.rentalRemaining != null &&
    /^[1-9]\d{0,12}$/.test(effectiveAmount) &&
    Number(effectiveAmount) > data.rentalRemaining;

  const credited = debtPaidBaseline !== null &&
    Math.max(data?.rentalPaid ?? 0, qrQuery.data?.paid ?? 0) > debtPaidBaseline;
  const qrAccount = available.find(row => String(row.id) === chosenAccountId);
  let qrUrl: string | undefined;
  let qrMemo: string | undefined;
  let qrError: string | undefined;
  if (showInlineQr && data) {
    try {
      if (selected === "debt") {
        const qr = qrQuery.data;
        if (debtQrEnabled && !credited && !qrQuery.isError && qr?.qrUrl &&
            /^[1-9]\d{0,12}$/.test(effectiveAmount) && Number(effectiveAmount) <= qr.amount) {
          const url = new URL(qr.qrUrl);
          url.searchParams.set("amount", effectiveAmount);
          qrUrl = url.toString();
          qrMemo = qr.memo;
        }
      } else if (qrAccount && (selected === "renewal" || effectiveAmount)) {
        let amount = effectiveAmount;
        if (selected === "renewal") {
          try {
            const total = paymentRenewalTotal(paymentRenewalLines(data, picks, renewalDays));
            amount = total > 0 ? String(total) : "";
          } catch {
            amount = "";
          }
        }
        if (amount) {
          const qr = transferQr({
            bank_name: qrAccount.bankName,
            account_number: qrAccount.accountNumber?.replace(/\s/g, ""),
            owner_name: qrAccount.ownerName,
          }, { amount, note: defaultNoteForPurpose(selected, data.code) }, data.code);
          qrUrl = qr.url;
          qrMemo = qr.content;
        }
      }
    } catch (cause) {
      qrError = (cause as Error).message;
    }
  }
  const debtQrActive = debtQrEnabled && !qrQuery.isError && qrQuery.data?.configured !== false && Boolean(qrUrl || qrQuery.isFetching);
  const debtWriteBlocked = selected === "debt" && (credited || debtQrActive);
  function review(at: number) {
    Keyboard.dismiss();
    setLocalError("");
    if (!data || locked || query.isFetching || query.isError || debtWriteBlocked) return;
    try {
      if (backfill) validateBackfillPayment(paidAt, backfillConfirmed, at);
      if (!data.canWrite || !data.purposes.includes(selected))
        throw Error("Chọn nghiệp vụ còn khả dụng của hợp đồng.");
      const lines =
        selected === "renewal"
          ? paymentRenewalLines(data, picks, renewalDays)
          : undefined;
      const recordedAmount = lines
        ? String(paymentRenewalTotal(lines))
        : effectiveAmount;
      if (
        !/^[1-9]\d{0,12}$/.test(recordedAmount) ||
        !Number.isSafeInteger(Number(recordedAmount))
      )
        throw Error("Nhập số tiền nguyên dương bằng VND, tối đa 13 chữ số.");
      const destination = available.find(
        (row) => `${row.method}:${row.id}` === effectiveAccount,
      );
      if (!destination)
        throw Error("Chọn đúng tài khoản đã thực nhận hoặc thực chi tiền.");
      if (
        !validDraftTime(paidAt) ||
        Date.parse(`${paidAt}:00+07:00`) > at + 5 * 60000
      )
        throw Error(
          "Kiểm tra thời điểm thực thu/chi; không chọn ngày giờ tương lai.",
        );
      const limit =
        selected === "deposit"
          ? data.depositRemaining
          : selected === "deposit_refund"
            ? data.depositHeld
            : null;
      if (limit !== null && Number(recordedAmount) > limit)
        throw Error(
          `Số tiền nhập vượt giới hạn ${money(limit)} của nghiệp vụ đã chọn.`,
        );
      if (effectiveNote.trim().length > 2000)
        throw Error("Nội dung thu/chi tối đa 2.000 ký tự.");
      if (debtOverpay) throw Error('Số tiền vượt công nợ. Chọn khoản thu khác cho phần phát sinh.');
      const impact = paymentImpact(data, selected, Number(recordedAmount));
      if (impact.totalAfter !== null && impact.totalAfter > 9_999_999_999_999)
        throw Error("Tổng hợp đồng sau thu vượt giới hạn lưu trữ.");
      const input: MobilePaymentInput = {
        revision: data.revision,
        expected_total: data.totalAmount,
        expected_remaining: data.rentalRemaining,
        purpose: selected,
        amount: recordedAmount,
        method,
        account_id: destination.id,
        paid_at: paidAt,
        note: effectiveNote.trim(),
        ...(swapId===undefined?{}:{vehicle_swap_id:swapId}),
        ...(lines ? { items: lines } : {}),
        ...(impact.overpayment ? { acknowledge_overpayment: true } : {}),
      };
      if (input.purpose === 'debt' && debtWriteBlocked) return;
      setSavedPurpose(input.purpose);
      void action.submit(input);
    } catch (cause) {
      setLocalError((cause as Error).message);
    }
  }

  const autoCompletedRef = useRef(false);
  useEffect(() => {
    if (!action.receipt || autoCompletedRef.current) return;
    autoCompletedRef.current = true;
    haptics.success();
    toast.success("Đã ghi nhận phiếu thu/chi.");
    void action.openReceipt();
  }, [action]);

  if (action.receipt) {
    const showPostSaveVat =
      method === "company_transfer" &&
      !isRefundPurpose(savedPurpose ?? selected);
    return (
      <SafeAreaView
        edges={["left", "right", "bottom"]}
        style={{ flex: 1, backgroundColor: theme.background }}
      >
        <ScrollView
          contentContainerStyle={{
            padding: 16,
            paddingBottom: 32,
            gap: 12,
            maxWidth: 760,
            width: "100%",
            alignSelf: "center",
          }}
        >
          <Card style={{ gap: 12 }}>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <Text
                accessibilityRole="header"
                style={{ color: theme.text, fontSize: 20, fontWeight: "800" }}
              >
                Thu/chi đã được ghi nhận
              </Text>
              <StatusBadge status="confirmed" label="Đã lưu" />
            </View>
            <KeyValueRow
              label="Mã phiếu"
              value={`#${action.receipt.transactionId}`}
              strong
              selectable
            />
            <InfoBanner
              tone="success"
              message="Kết quả đã lưu trên máy chủ. Kiểm tra lịch sử thu/chi trước khi ghi một khoản khác."
            />
            {showPostSaveVat && (
              <InfoBanner
                tone="warning"
                title="Hợp đồng cần xuất VAT"
                message="Khoản thu qua TK công ty đã lưu. Kiểm tra danh sách Hợp đồng cần xuất VAT để xuất hóa đơn kịp thời."
                action={
                  <Button
                    size="sm"
                    secondary
                    loading={action.checking}
                    icon={<ReceiptText size={14} color={theme.text} />}
                    label="Mở danh sách HĐ cần xuất VAT"
                    onPress={() => {
                      void action.openReceipt(() =>
                        router.push({
                          pathname: "/contracts-workspace/[scope]",
                          params: { scope: "vat" },
                        }),
                      );
                    }}
                  />
                }
              />
            )}
            {!!action.error && <InlineError message={action.error} />}
            <View style={{ gap: 8, paddingTop: 2 }}>
              {fromSwap && (
                <Button secondary label="Quay lại phiếu đổi xe" loading={action.checking}
                  onPress={() => void action.openReceipt(() => router.dismissTo({ pathname: "/swap/[id]", params: { id } }))} />
              )}
              {(swapId===undefined||session?.user.permissions.includes('finance.read')||session?.user.permissions.includes('finance.write'))&&<Button
                label="Xem lịch sử thu/chi"
                loading={action.checking}
                onPress={() => {
                  void action.openReceipt();
                }}
              />}
              <Button
                secondary
                loading={action.checking}
                icon={<MessageCircle size={15} color={theme.text} />}
                label="Gửi Telegram hợp đồng"
                onPress={() => {
                  void action.openReceipt(() =>
                    router.replace({
                      pathname: "/contract-telegram/[id]",
                      params: { id,...(swapId===undefined?{}:{event:`vehicle-swap:${id}:${swapId}`}) },
                    }),
                  );
                }}
              />
              <Button
                size="sm"
                secondary
                loading={action.checking}
                icon={<Wallet size={14} color={theme.text} />}
                label="Mở Sổ quỹ"
                onPress={() => {
                  void action.openReceipt(() => router.push("/cashbook"));
                }}
              />
            </View>
          </Card>
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (!data && query.isPending)
    return (
      <SafeAreaView
        edges={["left", "right", "bottom"]}
        style={{ flex: 1, backgroundColor: theme.background, padding: 16 }}
      >
        <View style={{ maxWidth: 760, width: "100%", alignSelf: "center" }}>
          <SkeletonList count={3} lines={3} />
        </View>
      </SafeAreaView>
    );

  if (!data)
    return (
      <SafeAreaView
        edges={["left", "right", "bottom"]}
        style={{ flex: 1, backgroundColor: theme.background }}
      >
        <StateView
          title="Chưa tải được số liệu thu/chi"
          message={query.error?.message || action.error}
          retry={() => {
            void query.refetch();
          }}
        />
      </SafeAreaView>
    );

  const impact = confirm
    ? paymentImpact(data, confirm.purpose, Number(confirm.amount))
    : null;
  const confirmAccount =
    confirm &&
    data.accounts.find(
      (row) => row.id === confirm.account_id && row.method === confirm.method,
    );

  return (
    <SafeAreaView
      edges={["left", "right", "bottom"]}
      style={{ flex: 1, backgroundColor: theme.background }}
    >
      <KeyboardFormScrollView
        ref={form}
        contentContainerStyle={{
          padding: 16,
          paddingBottom: 32,
          gap: 12,
          maxWidth: 760,
          width: "100%",
          alignSelf: "center",
        }}
        refreshControl={
          <RefreshControl
            refreshing={pull.refreshing}
            tintColor={theme.primary}
            onRefresh={pull.onRefresh}
          />
        }
        footer={
          <View
            style={{
              padding: 14,
              borderTopWidth: 1,
              borderColor: theme.border,
              backgroundColor: theme.surface,
            }}
          >
            <View style={{ maxWidth: 724, width: "100%", alignSelf: "center", gap: 8 }}>
              {fromContractMenu && <Button size="sm" secondary label="Đóng cửa sổ" disabled={action.busy} onPress={() => router.back()} />}
              {action.key ? (
                <Button
                  label={
                    action.busy ? "Đang ghi thu/chi" : "Đối chiếu yêu cầu thu/chi"
                  }
                  loading={action.busy || action.checking}
                  disabled={action.busy || action.checking}
                  onPress={() => setResolving(true)}
                />
              ) : (
                <Button
                  label={submitLabel}
                  disabled={
                    locked ||
                    query.isError ||
                    query.isFetching ||
                    availablePurposes.length === 0 || debtOverpay || debtWriteBlocked ||
                    (backfill && !backfillConfirmed)
                  }
                  onPress={() => review(Date.now())}
                />
              )}
            </View>
          </View>
        }
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text
              accessibilityRole="header"
              style={{ color: theme.text, fontSize: 20, fontWeight: "800" }}
            >
              {data.code}
            </Text>
            <Text style={{ color: theme.muted, fontSize: 13 }}>
              Chỉ ghi khoản đã thực thu hoặc thực hoàn. Đối chiếu tiền và tài
              khoản trước khi xác nhận.
            </Text>
          </View>
          <StatusBadge status={data.status} />
        </View>

        {backfill && (
          <InfoBanner
            tone="warning"
            message="Nhập bổ sung khoản thu/chi bị quên. Chọn đúng ngày giao dịch, kiểm tra lịch sử và tài khoản để tránh ghi trùng."
          />
        )}

        <Card style={{ gap: 6, padding: 14 }}>
          <KeyValueRow
            label={data.billing ? "Tiền thuê và phí đã đến hạn" : "Tiền thuê hợp đồng"}
            value={money(data.totalAmount)}
          />
          {data.billing && (
            <>
              <KeyValueRow
                label="Kỳ đóng tiền sở hữu"
                value={`${data.billing.paidPeriods}/${data.billing.periodCount} kỳ · Tổng dự kiến ${money(data.billing.expectedTotal)}`}
              />
              {data.billing.nextDueAt && (
                <KeyValueRow
                  label="Kỳ đóng tiếp theo"
                  value={data.billing.nextDueAt.replace("T", " ")}
                />
              )}
            </>
          )}
          <KeyValueRow
            label="Đã thu tiền thuê"
            value={money(data.rentalPaid)}
            valueColor={theme.success}
          />
          <KeyValueRow
            label="Còn thiếu (không trừ cọc)"
            value={money(data.rentalRemaining)}
            valueColor={
              (data.rentalRemaining ?? 0) > 0 ? theme.danger : theme.success
            }
            strong
          />
          <KeyValueRow
            label="Tiền cọc đã thu"
            value={money(data.depositPaid)}
          />
          <KeyValueRow
            label="Đã trả cọc"
            value={money(data.depositRefunded)}
          />
          <KeyValueRow
            label="Cọc đang giữ"
            value={money(data.depositHeld)}
            strong
          />
          {(!fromContractMenu || purpose === 'deposit_refund') && data.depositRemaining > 0 && (
            <KeyValueRow
              label="Cọc còn thiếu"
              value={money(data.depositRemaining)}
              valueColor={theme.warning}
            />
          )}
          {data.rentalRefundable > 0 && (
            <KeyValueRow
              label="Tiền thuê có thể hoàn"
              value={money(data.rentalRefundable)}
              valueColor={theme.info}
            />
          )}
          <View style={{ gap: 8, paddingTop: 6 }}>
            {!fromContractMenu && <View style={{ flexDirection: "row", gap: 8 }}>
              <Button
                size="sm"
                secondary
                equalWidth
                icon={<QrCode size={14} color={theme.text} />}
                label="Mã QR chuyển khoản"
                onPress={() =>
                  router.push({ pathname: "/contract-qr/[id]", params: { id } })
                }
              />
              <Button
                size="sm"
                secondary
                equalWidth
                icon={<MessageCircle size={14} color={theme.text} />}
                label="Gửi Telegram"
                onPress={() =>
                  router.push({ pathname: "/contract-telegram/[id]", params: { id } })
                }
              />
            </View>}
            {!backfill &&
              swapId === undefined &&
              (!fromContractMenu || (initialPurpose === "debt" && session?.user.allStoreOperations)) &&
              session?.user.permissions.includes("contracts.settle") &&
              (session.user.allStores || data.storeId === session.user.storeId) && (
              <Button
                size="sm"
                secondary
                icon={<CheckCircle2 size={14} color={theme.text} />}
                label="Thanh toán & đóng hợp đồng"
                onPress={() =>
                  router.push({
                    pathname: "/contract-operation/[action]/[id]",
                    params: { action: "payment_settlement", id },
                  })
                }
              />
            )}
          </View>
        </Card>

        {!!(localError || action.error) && (
          <InlineError message={localError || action.error} />
        )}
        {!!action.notice && (
          <InfoBanner tone="info" message={action.notice} />
        )}
        {!!action.key && (
          <InfoBanner
            tone="warning"
            message="Yêu cầu đã gửi đang chờ đối chiếu. Nội dung được giữ nguyên; chưa ghi khoản khác để tránh trùng tiền."
          />
        )}
        {query.isError && (
          <InlineError message="Chưa cập nhật được số liệu. Nội dung đang nhập vẫn được giữ; tải lại trước khi xác nhận." />
        )}

        {availablePurposes.length > 0 ? (
          <Card style={{ gap: 14 }}>
            {(swapId === undefined || availablePurposes.length > 1) && (
              <ChoiceField
                label={fromContractMenu ? "Nghiệp vụ" : "Nghiệp vụ thu/chi"}
                value={selected}
                disabled={locked}
                choices={availablePurposes.map((value) => ({
                  value,
                  label: PAYMENT_PURPOSE_LABELS[value],
                }))}
                onChange={(value) => {
                  setPurpose(value as MobilePaymentPurpose);
                  setAmount("");
                  setAmountTouched(false);
                  setNote(null);
                  setRenewalPicks(null);
                  setRenewalDays("1");
                  setDebtQrRequested(false);
                  setDebtPaidBaseline(null);
                  setLocalError("");
                }}
              />
            )}
            {selected === "extra" && (
              <InfoBanner
                tone="warning"
                message="Khoản thu thêm làm tăng cả giá trị hợp đồng và tiền đã thu. Ghi rõ nội dung khoản thu."
              />
            )}
            {selected === "outside_expense" && <InfoBanner message="Chi từ tài khoản đã chọn. Chỉ trừ doanh thu tổng toàn hệ thống. Giữ nguyên doanh thu cơ sở, cá nhân, tiền cọc và công nợ hợp đồng." />}
            {rentalRefundOverage > 0 && (
              <InfoBanner
                tone="warning"
                title={`Hoàn vượt mức gợi ý ${money(rentalRefundOverage)}`}
                message="Khoản vượt mức được lưu vào Bất thường HĐ."
              />
            )}
            {selected === "renewal" ? (
              <PaymentRenewalFields
                data={data}
                days={renewalDays}
                picks={picks}
                disabled={locked}
                onDays={setRenewalDays}
                onPicks={setRenewalPicks}
              />
            ) : (
              <FormField
                label={
                  isRefund
                    ? "Số tiền thực chi / hoàn (VND)"
                    : "Số tiền thực thu (VND)"
                }
                value={formatMoneyDigits(effectiveAmount)}
                onChangeText={(value) => {
                  setAmount(value.replace(/\D/g, ""));
                  setAmountTouched(true);
                  setLocalError("");
                }}
                editable={!locked}
                keyboardType="number-pad"
                maxLength={17}
                hint={
                  /^[1-9]\d{0,12}$/.test(effectiveAmount)
                    ? `Số tiền: ${money(Number(effectiveAmount))}`
                    : "Nhập số tiền nguyên bằng VND."
                }
              />
            )}
            {debtOverpay && (
              <InfoBanner
                tone="warning"
                title={`Số tiền vượt công nợ hiện tại (${money(data?.rentalRemaining ?? 0)})`}
                message="Nếu đây là khoản phí phát sinh thêm (không thuộc công nợ cũ), hãy chuyển nghiệp vụ sang «Thu thêm» để cộng vào tổng hợp đồng."
              />
            )}
            <RentalDateTime
              label="thực thu/chi"
              value={paidAt}
              disabled={locked}
              onChange={(value) => {
                setPaidAt(value);
                setLocalError("");
              }}
            />
            {backfill && (
              <CheckboxField
                label="Xác nhận tiền đã thực thu hoặc thực chi"
                hint="Chỉ tích xác nhận khi giao dịch thu/chi lịch sử này đã thực tế phát sinh."
                checked={backfillConfirmed}
                disabled={locked}
                onChange={setBackfillConfirmed}
              />
            )}
            <ChoiceField
              label="Hình thức thu/chi"
              value={method}
              choices={methods}
              disabled={locked}
              onChange={(value) => {
                setMethod(value as MobileCollectionMethod);
                setAccount("");
                setDebtQrRequested(false);
                setDebtPaidBaseline(null);
                setLocalError("");
              }}
            />
            {method === "company_transfer" && !isRefund && (
              <InfoBanner
                tone="warning"
                title="Hợp đồng cần xuất VAT"
                message="Thu qua TK công ty: lưu phiếu và kiểm tra hợp đồng tại mục Hợp đồng cần xuất VAT."
              />
            )}
            <ChoiceField
              label={isRefund ? "Tài khoản thực chi" : "Tài khoản thực nhận"}
              value={effectiveAccount}
              disabled={locked}
              choices={available.map((row) => ({
                value: `${row.method}:${row.id}`,
                label: row.label,
              }))}
              onChange={(value) => {
                setAccount(value);
                setDebtQrRequested(false);
                setDebtPaidBaseline(null);
                setLocalError("");
              }}
              searchable
            />
            {!available.length && (
              <InfoBanner
                tone="warning"
                message="Chưa có tài khoản hoạt động phù hợp với hình thức và cơ sở này."
              />
            )}
            {showInlineQr && selected === "debt" && !debtQrRequested && (
              <Button secondary label="Tạo mã QR đối soát SePay" disabled={locked || debtOverpay}
                onPress={() => {
                  setDebtPaidBaseline(data.rentalPaid);
                  setDebtQrRequested(true);
                }}
              />
            )}
            {debtQrEnabled && qrQuery.isError && <InlineError message={(qrQuery.error as Error).message} />}
            {debtQrEnabled && qrQuery.data && !qrQuery.data.configured && (
              <InfoBanner message={qrQuery.data.configurationMessage || 'Tài khoản nhận chưa có cấu hình QR.'} />
            )}
            {selected === "debt" && credited && <InfoBanner tone="success" message="Hệ thống đã cập nhật khoản tiền thuê. Mở Thu / Chi để đối chiếu khoản vừa nhận." />}
            {selected === "debt" && !credited && debtQrActive &&
              <InfoBanner message="SePay tự ghi khoản thu khi tiền về. Kiểm tra trạng thái ở đây hoặc trong Thu / Chi." />}
            {qrError && <InlineError message={qrError} />}
            {qrUrl && (
              <View style={{ gap: 8, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.background }}>
                <Text style={{ color: theme.text, fontSize: 14, fontWeight: "800" }}>
                  {debtQrEnabled ? 'Mã QR chuyển khoản & đối soát SePay' : 'Mã QR chuyển khoản'}
                </Text>
                <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
                  {qrAccount?.label}{"\n"}Nội dung CK: {qrMemo}
                </Text>
                <BillPhoto
                  context="thanh toán"
                  key={qrUrl}
                  source={{ uri: qrUrl }}
                  label="Mã QR chuyển khoản"
                />
              </View>
            )}
            {debtQrEnabled && !credited && (
              <View style={{ gap: 8 }}>
                <Button
                  size="sm"
                  secondary
                  label="Kiểm tra tiền về SePay ngay"
                  loading={qrQuery.isFetching}
                  onPress={() => {
                    void qrQuery.refetch();
                    void query.refetch();
                  }}
                />
                <Button
                  size="sm"
                  secondary
                  label="Đóng mã QR để ghi nhận thủ công"
                  disabled={locked}
                  onPress={() => {
                    setDebtQrRequested(false);
                    setDebtPaidBaseline(null);
                  }}
                />
              </View>
            )}
            <FormField
              label="Nội dung thu/chi"
              value={effectiveNote}
              onChangeText={setNote}
              editable={!locked}
              multiline
              maxLength={2000}
            />
          </Card>
        ) : (
          <Card>
            <Text style={{ color: theme.muted, fontSize: 14, lineHeight: 21 }}>
              Hợp đồng hiện không có nghiệp vụ thu/chi khả dụng.
            </Text>
          </Card>
        )}
        {!isRefund && (
          <InlineRecordMedia
            target={{ entity: "contracts", id: Number(id), kind: "rental", referenceId: Number(id) }}
            title="Ảnh hợp đồng đã ký & bill chuyển khoản"
            slotFilter={(s) => isContractDocumentPhoto(s.slot)}
            allowVideo={false}
            defaultCollapsed
            disabled={locked}
          />
        )}
        {fromContractMenu && <Card style={{ gap: 10 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: "700" }}>
            Lịch sử phiếu Thu / Chi ({data.history.total})
          </Text>
          {data.history.rows.length === 0 && <Text style={{ color: theme.muted }}>Chưa có phiếu Thu / Chi được duyệt.</Text>}
          {(["in", "out"] as const).map(direction => {
            const rows = data.history.rows.filter(row => row.direction === direction);
            const count = direction === "in" ? data.historySummary?.incomeCount : data.historySummary?.expenseCount;
            const sum = direction === "in" ? data.historySummary?.incomeTotal : data.historySummary?.expenseTotal;
            return <View key={direction} style={{ gap: 8 }}>
              <Text style={{ color: theme.text, fontWeight: "700" }}>{direction === "in" ? "Phiếu Thu" : "Phiếu Chi"} ({count ?? rows.length}){sum === undefined ? "" : ` · Đã duyệt: ${money(sum)}`}</Text>
              {rows.map(row => <View key={row.id} style={{ gap: 3 }}>
                <Text style={{ color: theme.text, fontWeight: "700" }}>#{row.id} · {direction === "out" ? "−" : ""}{money(row.amount)}</Text>
                {row.status === "cancelled" && <Text style={{ color: theme.danger }}>Đã hủy · Không tính vào tổng đã duyệt</Text>}
                <Text style={{ color: theme.muted }}>{dateTime(row.paidAt)} · {row.method}</Text>
                <Text style={{ color: theme.muted }}>{row.account || "Chưa xác định tài khoản"} · {row.actor || "—"}</Text>
                {!!row.note && <Text style={{ color: theme.text }}>{row.note}</Text>}
              </View>)}
            </View>;
          })}
          {data.history.pages > 1 && <Button size="sm" secondary label="Xem toàn bộ lịch sử thu / chi" disabled={locked}
            onPress={() => router.push({ pathname: "/finance/[id]", params: { id } })} />}
          {data.history.rows.some(row => row.direction === "in" && row.status === "approved" && !row.renewalVersion) &&
            <Button size="sm" secondary label="Sửa khoản đã thu" disabled={locked}
              onPress={() => router.push({ pathname: "/contract-correction/[kind]/[id]", params: { kind: "receipts", id } })} />}
          <Button size="sm" secondary label="Làm mới" disabled={locked} onPress={() => { void query.refetch(); }} />
          <Button size="sm" secondary label="Mở Sổ quỹ / Sổ két" disabled={locked} onPress={() => router.push("/cashbook")} />
        </Card>}
      </KeyboardFormScrollView>

      {confirm && !(confirm.purpose === 'debt' && debtWriteBlocked) && (
        <ConfirmEdit
          title="Xác nhận khoản đã thu/chi?"
          message={`${PAYMENT_PURPOSE_LABELS[confirm.purpose]}: ${money(Number(confirm.amount))}. ${methods.find((row) => row.value === confirm.method)?.label} · ${confirmAccount?.label || ""}. Thực hiện lúc ${confirm.paid_at.replace("T", " ")}. Nội dung: ${confirm.note}.${confirm.items?.length ? ` Gia hạn ${confirm.items.length} xe: ${confirm.items.map((line) => { const item = data.renewalItems?.find((r) => r.id === line.item_id); return `${item?.license || line.item_id}: ${line.return_at.replace("T", " ")} · ${money(Number(line.amount))}`; }).join("; ")}.` : ""}${impact?.overpayment ? ` Số thu vượt còn thiếu: ${money(Number(confirm.amount) - (data.rentalRemaining ?? 0))}.` : ""}${impact && impact.totalIncrease > 0 ? ` Tổng hợp đồng tăng ${money(impact.totalIncrease)}, thành ${money(impact.totalAfter)}.` : impact?.overpayment ? " Hợp đồng đã đủ tiền; vẫn ghi thêm khoản thực nhận, không tăng tổng hợp đồng." : ""} Chỉ xác nhận khi tiền đã thực nhận hoặc thực chi đúng như trên.`}
          confirmLabel="Xác nhận đã thu/chi"
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const input = confirm;
            setConfirm(null);
            if (input.purpose === 'debt' && debtWriteBlocked) return;
            setSavedPurpose(input.purpose);
            void action.submit(input);
          }}
        />
      )}
      {resolving && (
        <ConfirmEdit
          title="Đối chiếu yêu cầu thu/chi?"
          message="Nếu đã ghi, ứng dụng trả lại đúng phiếu đã lưu. Nếu chưa ghi, máy chủ khóa mã cũ để chặn yêu cầu đến muộn rồi cho phép rà soát lại nội dung. Không hủy phiếu hoặc khoản tiền đã ghi."
          confirmLabel="Đối chiếu với máy chủ"
          onCancel={() => setResolving(false)}
          onConfirm={() => {
            setResolving(false);
            void action.resolve();
          }}
        />
      )}
      {action.exit && (
        <ConfirmEdit
          title={action.busy ? "Đang ghi thu/chi" : "Rời bước thu/chi?"}
          busy={action.busy}
          message={
            action.busy
              ? "Chờ máy chủ xác nhận kết quả."
              : "Nội dung chưa gửi sẽ mất. Mã yêu cầu đã gửi được giữ trên thiết bị để đối chiếu sau khi mở lại."
          }
          confirmLabel="Rời bước thu/chi"
          onCancel={action.dismissExit}
          onConfirm={action.leave}
        />
      )}
    </SafeAreaView>
  );
}
