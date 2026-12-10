import { useEffect, useRef, useState } from "react";
import { Keyboard, Text, View, type ScrollViewInstance } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, Stack } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react-native";
import type { MobileInitialCollection } from "@himoto/mobile-contract";
import { validDraftTime } from "@himoto/mobile-draft-validation";
import { historicalReceiptTime } from "../../../shared/rental-time";
import { useSession } from "@/providers/session";
import { useContractAction } from "@/hooks/use-contract-action";
import { haptics } from "@/lib/haptics";
import { formatMoneyDigits } from "@/lib/write-error";
import { useTheme, money, dateTime } from "@/theme";
import { Button, Card, InlineError, KeyValueRow, StateView, StatusBadge } from "./ui";
import { CheckboxField, ChoiceField, FormField } from "./form-fields";
import { RentalDateTime } from "./rental-date-time";
import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import { ConfirmEdit } from "./editor-sheet";
import { CollapsibleList } from "./collapsible-list";
import { InlineRecordMedia } from "./inline-record-media";
import { toast } from "./toast";

type CollectionRow = {
  key: number;
  purpose: "deposit" | "rental";
  amount: string;
  method: MobileInitialCollection["method"];
  account: string;
  paidAt: string;
  label?: string;
  automatic?: boolean;
};

const now = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 16);
const validAmount = (v: string) =>
  /^[1-9]\d{0,12}$/.test(v) && Number.isSafeInteger(Number(v));

export function ContractPreparation({ id }: { id: string }) {
  const { session } = useSession();
  if (
    !/^[1-9]\d{0,14}$/.test(id) ||
    !session?.user.permissions.includes("contracts.finalize") ||
    !session.user.permissions.includes("contracts.read")
  ) {
    return (
      <StateView
        title="Không mở được bước xác nhận"
        message="Kiểm tra liên kết và quyền phát hành hợp đồng."
      />
    );
  }
  return (
    <PreparationForm
      key={`${session.user.id}:${session.user.storeId}:${session.user.allStores}:${id}`}
      id={id}
    />
  );
}

function PreparationForm({ id }: { id: string }) {
  const theme = useTheme();
  const { api, session } = useSession();
  const [mode, setMode] = useState<"rental" | "reservation" | null>(null);
  const [customRows, setCustomRows] = useState<CollectionRow[] | null>(null);
  const [collectDepositOverride, setCollectDepositOverride] = useState<boolean | null>(null);
  const [collectRentalOverride, setCollectRentalOverride] = useState<boolean | null>(null);
  const [ack, setAck] = useState(false);
  const [localError, setLocalError] = useState("");
  const serial = useRef(10);
  const scroll = useRef<ScrollViewInstance>(null);
  const autoRouted = useRef(false);

  const dirty =
    customRows !== null ||
    mode !== null ||
    collectDepositOverride !== null ||
    collectRentalOverride !== null ||
    ack;
  const action = useContractAction(id, dirty);

  const query = useQuery({
    queryKey: [
      "contract-preparation",
      session?.user.id,
      session?.user.storeId,
      session?.user.allStores,
      id,
    ],
    queryFn: ({ signal }) => api!.contractPreparation(id, signal),
    enabled: !!api,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const [mediaBusy, setMediaBusy] = useState(false);
  const data = query.data;
  const reserving =
    !data?.historical &&
    (mode ?? (data?.reservation ? "reservation" : "rental")) === "reservation";
  const handover = data?.status === "deposit_contract";
  const rentalRemain = Math.max(0, (data?.totalAmount ?? 0) - (data?.rentalPaid ?? 0));
  const depositRemain = Math.max(0, (data?.depositAmount ?? 0) - (data?.depositPaid ?? 0));

  const collectDeposit = reserving ? false : (collectDepositOverride ?? depositRemain > 0);
  const collectRental = collectRentalOverride ?? (reserving || rentalRemain > 0);

  const defaultRows: CollectionRow[] = (() => {
    if (!data || data.status !== "draft") return [];
    type Method = MobileInitialCollection["method"];
    const fallback: Method =
      (["transfer", "company_transfer", "cash"] as const).find((method) =>
        data.accounts.some((a) => a.method === method),
      ) ?? "transfer";
    const methods = (raw?: string): Method[] => {
      const labels =
        raw
          ?.split(",")
          .map((label) => label.trim().toLowerCase())
          .filter(Boolean) ?? [];
      const mapped: Method[] = labels.map((label) =>
        label.includes("công ty")
          ? "company_transfer"
          : label.includes("tiền mặt")
            ? "cash"
            : "transfer",
      );
      return mapped.length ? [...new Set(mapped)] : [fallback];
    };
    const paidAt = reserving ? now() : historicalReceiptTime(data.startsAt) || now();
    const next: CollectionRow[] = [];
    function add(
      purpose: CollectionRow["purpose"],
      method: Method,
      amount: string,
      label?: string,
      automatic?: boolean,
    ) {
      const account = data!.accounts.find((row) => row.method === method);
      next.push({
        key: -(next.length + 1),
        purpose,
        method,
        amount,
        account: account ? `${method}:${account.id}` : "",
        paidAt,
        label,
        automatic,
      });
    }
    function seed(purpose: CollectionRow["purpose"], due: number, selected: Method[], label?: string) {
      if (due <= 0 && !reserving) return;
      selected.forEach((method, index) =>
        add(
          purpose,
          method,
          selected.length === 1 && due > 0 ? String(due) : "",
          label,
          !reserving && selected.length > 1 && index === selected.length - 1,
        ),
      );
    }
    if (reserving) {
      seed(
        "rental",
        Math.max(0, (data.depositAmount ?? 0) - (data.rentalPaid ?? 0)),
        methods(data.expectedDepositMethod || data.expectedRentalMethod),
      );
      return next;
    }
    const rentMethods = methods(data.expectedRentalMethod);
    const fees = data.expectedCharges ?? [];
    const feeTotal = fees.reduce((sum, item) => sum + Number(item.amount), 0);
    if (feeTotal > 0 && feeTotal <= rentalRemain) {
      seed("rental", rentalRemain - feeTotal, rentMethods, "Tiền thuê xe");
      fees.forEach((fee) => add("rental", fee.method ?? rentMethods[0], fee.amount, fee.name));
    } else {
      seed("rental", rentalRemain, rentMethods);
    }
    seed("deposit", depositRemain, methods(data.expectedDepositMethod));
    return next;
  })();

  const sourceRows = customRows ?? defaultRows;
  const rows = sourceRows.map((row) => {
    if (!row.automatic) return row;
    const others = sourceRows.filter((other) => other.key !== row.key && other.purpose === row.purpose);
    const due = row.purpose === "rental" ? rentalRemain : depositRemain;
    return {
      ...row,
      amount: others.every((other) => validAmount(other.amount))
        ? String(Math.max(0, due - others.reduce((sum, other) => sum + Number(other.amount), 0)))
        : "",
    };
  });

  const depositRows = rows.filter((row) => row.purpose === "deposit");
  const rentalRows = rows.filter((row) => row.purpose === "rental");

  const setRows = (updater: CollectionRow[] | ((old: CollectionRow[]) => CollectionRow[])) => {
    setCustomRows((prev) => {
      const base = prev ?? defaultRows;
      return typeof updater === "function" ? updater(base) : updater;
    });
  };

  function makeNewRow(purpose: CollectionRow["purpose"], amount = ""): CollectionRow {
    const preferredMethod: CollectionRow["method"] =
      (["transfer", "company_transfer", "cash"] as const).find((method) =>
        data?.accounts.some((a) => a.method === method),
      ) ?? "transfer";
    const matching = data?.accounts.filter((a) => a.method === preferredMethod) ?? [];
    return {
      key: ++serial.current,
      purpose,
      amount,
      method: preferredMethod,
      account: matching.length > 0 ? `${preferredMethod}:${matching[0].id}` : "",
      paidAt: reserving ? now() : historicalReceiptTime(data?.startsAt || "") || now(),
    };
  }

  function toggleSection(purpose: CollectionRow["purpose"], checked: boolean) {
    setLocalError("");
    if (purpose === "deposit") {
      setCollectDepositOverride(checked);
      if (checked && depositRows.length === 0) {
        setRows((old) => [...old, makeNewRow("deposit", depositRemain > 0 ? String(depositRemain) : "")]);
      }
    } else {
      setCollectRentalOverride(checked);
      if (checked && rentalRows.length === 0) {
        const defaultAmt = reserving
          ? Math.max(0, (data?.depositAmount ?? 0) - (data?.rentalPaid ?? 0))
          : rentalRemain;
        setRows((old) => [...old, makeNewRow("rental", defaultAmt > 0 ? String(defaultAmt) : "")]);
      }
    }
  }

  function addSectionRow(purpose: CollectionRow["purpose"]) {
    const sectionRows = purpose === "deposit" ? depositRows : rentalRows;
    const due = purpose === "deposit" ? depositRemain : rentalRemain;
    const currentSum = sectionRows
      .filter((r) => validAmount(r.amount))
      .reduce((sum, r) => sum + Number(r.amount), 0);
    const hasAuto = sectionRows.some((r) => r.automatic);
    const remaining = Math.max(due - currentSum, 0);
    const created = {
      ...makeNewRow(purpose, hasAuto || remaining <= 0 ? "" : String(remaining)),
      automatic: !reserving && !hasAuto && remaining > 0,
    };
    setRows((old) => [...old, created]);
    setLocalError("");
  }

  const active = data?.status === "draft" || handover;
  const disabled = action.busy || action.checking || !!action.receipt || query.isFetching || mediaBusy;
  const issues = data ? (reserving ? data.issues.reservation : data.issues.rental) : {};

  const rentalCollected = collectRental
    ? rentalRows.filter((row) => validAmount(row.amount)).reduce((sum, row) => sum + Number(row.amount), 0)
    : 0;
  const depositCollected = collectDeposit
    ? depositRows.filter((row) => validAmount(row.amount)).reduce((sum, row) => sum + Number(row.amount), 0)
    : 0;

  const label = handover
    ? "Giao xe đã đặt cọc"
    : reserving
      ? "Xác nhận đã nhận cọc giữ xe"
      : data?.requiresManager
        ? "Xác nhận duyệt hợp đồng"
        : data?.historical
          ? "Phát hành hợp đồng đã trả"
          : "Xác nhận lưu chính thức";

  function update(key: number, patch: Partial<CollectionRow>) {
    setRows((old) =>
      old.map((row) =>
        row.key === key
          ? { ...row, ...patch, ...(patch.amount === undefined ? {} : { automatic: false }) }
          : row,
      ),
    );
    setLocalError("");
  }

  useEffect(() => {
    if (!action.receipt || autoRouted.current) return;
    autoRouted.current = true;
    haptics.success();
    toast.success(
      action.receipt.action === "handover"
        ? "Đã xác nhận giao xe — đối chiếu ảnh cuối cùng để gửi Telegram."
        : reserving
          ? "Đã ghi nhận cọc giữ xe — đối chiếu ảnh để gửi Telegram."
          : "Đã phát hành hợp đồng — đối chiếu ảnh cuối cùng để gửi Telegram.",
    );
    const eventKind =
      action.receipt.action === "handover" ? "handover" : reserving ? "reservation" : "rental";
    void action.openReceipt(() =>
      router.replace({
        pathname: "/contract-telegram/[id]",
        params: { id, eventKind },
      }),
    );
  }, [action, id, reserving]);

  function review() {
    Keyboard.dismiss();
    setLocalError("");
    if (!data || disabled || !action.checked) return;
    if (handover) {
      if (!mediaBusy) void action.submit("handover", { revision: data.revision });
      return;
    }
    if (Object.keys(issues).length) {
      scroll.current?.scrollTo({ y: 0 });
      return;
    }
    try {
      const activeRows: CollectionRow[] = [];
      if (collectDeposit) {
        if (!depositRows.length) {
          throw Error("Thêm khoản tiền cọc đã nhận, hoặc bỏ tick «Đã nhận tiền cọc» nếu chưa thu.");
        }
        activeRows.push(...depositRows);
      }
      if (collectRental) {
        if (!rentalRows.length) {
          throw Error("Thêm khoản tiền thuê đã nhận, hoặc bỏ tick thanh toán tiền thuê nếu chưa thu.");
        }
        activeRows.push(...rentalRows);
      }
      const receipts = activeRows
        .filter((row) => !(row.automatic && row.amount === "0"))
        .map((row, index): MobileInitialCollection => {
          const account = data.accounts.find(
            (account) =>
              `${account.method}:${account.id}` === row.account && account.method === row.method,
          );
          if (!validAmount(row.amount)) {
            throw Error(`Khoản ${index + 1}: nhập số tiền nguyên dương bằng VND.`);
          }
          if (!account) {
            throw Error(`Khoản ${index + 1}: chọn đúng tài khoản đã thực nhận tiền.`);
          }
          if (
            !validDraftTime(row.paidAt) ||
            Date.parse(`${row.paidAt}:00+07:00`) > Date.now() + 5 * 60000
          ) {
            throw Error(`Khoản ${index + 1}: kiểm tra thời điểm thực nhận tiền.`);
          }
          return {
            purpose: row.purpose,
            amount: row.amount,
            method: row.method,
            account_id: account.id,
            paid_at: row.paidAt,
          };
        });
      if (reserving && (!receipts.length || receipts.some((row) => row.purpose !== "rental"))) {
        throw Error(
          "Tiền giữ xe là khoản trả trước tiền thuê. Nhập ít nhất một khoản tiền thuê thực nhận.",
        );
      }
      if (data.totalAmount === null || data.rentalPaid === null || data.depositAmount === null) {
        throw Error("Cần đối chiếu giá trị hợp đồng trước khi phát hành.");
      }
      if (action.code === "reservation_overlap" && !ack) {
        throw Error("Xác nhận đã kiểm tra chồng lịch cọc trước khi tiếp tục.");
      }
      if (!mediaBusy) {
        void action.submit("finalize", {
          revision: data.revision,
          receipts,
          ...(reserving ? { reservation: true as const } : {}),
          ...(ack ? { acknowledge_reservation_overlap: true as const } : {}),
        });
      }
    } catch (cause) {
      setLocalError((cause as Error).message);
      scroll.current?.scrollTo({ y: 0 });
    }
  }

  function editDraft() {
    router.replace({ pathname: "/draft/[id]", params: { id } });
  }

  function refresh() {
    void query.refetch().then(() => action.checkPrevious());
  }

  const heading = (title: string) => (
    <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: "800" }}>
      {title}
    </Text>
  );
  const text = (value: string) => (
    <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>{value}</Text>
  );

  if (action.receipt) {
    return (
      <SafeAreaView
        edges={["left", "right", "bottom"]}
        style={{ flex: 1, padding: 22, gap: 18, backgroundColor: theme.background }}
      >
        <Stack.Screen options={{ title: "Đang mở Telegram…" }} />
        <StateView title="Đang mở bước kiểm tra ảnh & gửi Telegram…" loading />
      </SafeAreaView>
    );
  }

  if (!data) {
    return (
      <SafeAreaView
        edges={["left", "right", "bottom"]}
        style={{ flex: 1, backgroundColor: theme.background }}
      >
        <StateView
          title={query.isPending ? "Đang kiểm tra hợp đồng" : "Chưa mở được bước xác nhận"}
          loading={query.isPending}
          message={action.error || query.error?.message}
          retry={() => {
            refresh();
          }}
        />
        {query.isError && (
          <View style={{ padding: 18 }}>
            <Button
              secondary
              label="Kiểm tra lần xác nhận trước"
              loading={action.checking}
              onPress={() => {
                void action.checkPrevious();
              }}
            />
          </View>
        )}
      </SafeAreaView>
    );
  }

  function renderSection(
    purpose: CollectionRow["purpose"],
    title: string,
    totalAmount: number | null,
    paidBefore: number | null,
    due: number,
    checked: boolean,
    checkboxLabel: string,
    sectionRows: CollectionRow[],
    sectionCollected: number,
  ) {
    const today = now().slice(0, 10);
    const statusLabel =
      sectionCollected > due
        ? `Thu dư ${money(sectionCollected - due)}`
        : sectionCollected === due
          ? "Đã thanh toán đủ"
          : sectionCollected > 0
            ? `Còn thiếu ${money(due - sectionCollected)}`
            : "Chưa thanh toán";
    return (
      <Card style={{ gap: 12 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16.5, fontWeight: "800", flex: 1 }}>
            {title}: {money(totalAmount)}
          </Text>
          <StatusBadge
            status={sectionCollected >= due ? "completed" : sectionCollected > 0 ? "warning" : "pending"}
            label={statusLabel}
          />
        </View>
        <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
          Đã ghi nhận trước: {money(paidBefore)} · Còn phải thu: {money(due)}
        </Text>
        <CheckboxField
          label={checkboxLabel}
          checked={checked}
          disabled={disabled}
          onChange={(next) => toggleSection(purpose, next)}
        />
        {!checked ? (
          <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
            Chưa nhận tiền: giữ nguyên số còn phải thu, không ghi nhận vào tài khoản.
          </Text>
        ) : (
          <View style={{ gap: 12 }}>
            {sectionRows.map((item, index) => {
              const methodAccounts = data!.accounts.filter((account) => account.method === item.method);
              const isBackdated = !!item.paidAt && item.paidAt.slice(0, 10) < today;
              return (
                <View
                  key={item.key}
                  style={{
                    gap: 12,
                    padding: 12,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: theme.border,
                    backgroundColor: theme.background,
                  }}
                >
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <Text style={{ color: theme.text, fontSize: 14.5, fontWeight: "700", flex: 1 }}>
                      Khoản {index + 1}
                      {item.label ? ` · ${item.label}` : ""}
                    </Text>
                    <Button
                      size="sm"
                      secondary
                      danger
                      icon={<Trash2 size={14} color={theme.danger} />}
                      label="Bỏ"
                      disabled={disabled}
                      onPress={() => setRows((old) => old.filter((row) => row.key !== item.key))}
                    />
                  </View>
                  <FormField
                    label="Số tiền đã nhận (VND)"
                    value={formatMoneyDigits(item.amount)}
                    onChangeText={(value) => update(item.key, { amount: value.replace(/\D/g, "") })}
                    keyboardType="number-pad"
                    editable={!disabled}
                    maxLength={17}
                    hint={
                      item.automatic
                        ? "Tự tính phần còn lại. Có thể sửa theo số thực nhận."
                        : validAmount(item.amount)
                          ? `Số tiền: ${money(Number(item.amount))}`
                          : undefined
                    }
                  />
                  <ChoiceField
                    label="Hình thức"
                    value={item.method}
                    choices={[
                      { value: "transfer", label: "CK tài khoản cá nhân" },
                      { value: "company_transfer", label: "CK tài khoản công ty" },
                      { value: "cash", label: "Tiền mặt" },
                    ]}
                    disabled={disabled}
                    onChange={(value) => {
                      const nextMethod = value as CollectionRow["method"];
                      const matching = data!.accounts.filter((a) => a.method === nextMethod);
                      update(item.key, {
                        method: nextMethod,
                        account: matching.length > 0 ? `${nextMethod}:${matching[0].id}` : "",
                      });
                    }}
                  />
                  <ChoiceField
                    label="Tài khoản nhận"
                    value={item.account}
                    choices={methodAccounts.map((account) => ({
                      value: `${account.method}:${account.id}`,
                      label: account.label,
                    }))}
                    disabled={disabled}
                    searchable
                    onChange={(value) => update(item.key, { account: value })}
                  />
                  {methodAccounts.length === 0 && (
                    <InlineError message="Chưa có tài khoản / két hoạt động phù hợp với hình thức này." />
                  )}
                  <RentalDateTime
                    label="nhận tiền"
                    value={item.paidAt}
                    onChange={(value) => update(item.key, { paidAt: value })}
                    disabled={disabled}
                  />
                  {isBackdated && (
                    <Text style={{ color: theme.warning, fontSize: 12.5, lineHeight: 18 }}>
                      Ngày nhận tiền ({item.paidAt.slice(0, 10)}) trước hôm nay — doanh thu ghi vào ngày thực thu này.
                    </Text>
                  )}
                </View>
              );
            })}
            <Button
              size="sm"
              secondary
              icon={<Plus size={14} color={theme.text} />}
              label={purpose === "deposit" ? "Thêm khoản thu cọc" : "Thêm khoản thu thuê/phí"}
              disabled={disabled || sectionRows.length >= 20}
              onPress={() => addSectionRow(purpose)}
            />
            <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
              Sẽ ghi nhận: {money(sectionCollected)} · Còn chưa thu: {money(Math.max(due - sectionCollected, 0))}
              {sectionCollected > due
                ? ` · Thu dư ${money(sectionCollected - due)} (vẫn lưu đúng số thực nhận, không tăng giá HĐ).`
                : ""}
            </Text>
          </View>
        )}
      </Card>
    );
  }

  return (
    <SafeAreaView
      edges={["left", "right", "bottom"]}
      style={{ flex: 1, backgroundColor: theme.background }}
    >
      <Stack.Screen
        options={{
          title: handover
            ? "Giao xe đã đặt cọc"
            : reserving
              ? "Xác nhận cọc giữ xe"
              : data.requiresManager
                ? "Duyệt hợp đồng thuê sở hữu"
                : "Xác nhận thanh toán",
        }}
      />
      <KeyboardFormScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          maxWidth: 760,
          width: "100%",
          alignSelf: "center",
          padding: 16,
          gap: 14,
          paddingBottom: 28,
        }}
        footer={
          active ? (
            <View
              style={{
                padding: 14,
                borderTopWidth: 1,
                borderColor: theme.border,
                backgroundColor: theme.surface,
              }}
            >
              <View style={{ maxWidth: 724, width: "100%", alignSelf: "center" }}>
                <Button
                  label={label}
                  loading={action.busy}
                  disabled={
                    disabled ||
                    query.isError ||
                    !data.canFinalize ||
                    !action.checked ||
                    (!handover && Object.keys(issues).length > 0)
                  }
                  onPress={review}
                />
              </View>
            </View>
          ) : undefined
        }
      >
        <View style={{ gap: 2 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: "800" }}>
            {data.code}
          </Text>
          {text(`Cơ sở ghi nhận: ${data.storeName || `#${data.storeId}`}`)}
        </View>

        <Card style={{ gap: 10 }}>
          {heading(data.customerName || "Chưa gắn khách hàng")}
          <CollapsibleList
            title="Danh sách xe trong hợp đồng"
            count={data.vehicles.length}
            summary={`${data.vehicles.length} xe`}
          >
            {data.vehicles.map((row) => (
              <Text key={row.id} style={{ color: theme.text, fontSize: 15, lineHeight: 22 }}>
                {row.label}
              </Text>
            ))}
          </CollapsibleList>
          {text(`${dateTime(data.startsAt)} → ${dateTime(data.endsAt)}`)}
          {text(
            `Tiền thuê: ${money(data.totalAmount)} · Đã thu: ${money(data.rentalPaid)}${
              handover && data.totalAmount != null && data.rentalPaid != null
                ? ` · Còn lại: ${money(Math.max(0, data.totalAmount - data.rentalPaid))}`
                : ""
            }`,
          )}
          {!reserving &&
            !handover &&
            text(`Cọc thế chấp: ${money(data.depositAmount)} · Đã thu: ${money(data.depositPaid)}`)}
        </Card>

        {query.isError && <InlineError message="Chưa cập nhật được hồ sơ. Tải lại trước khi xác nhận." />}
        {!active && (
          <Card style={{ gap: 12 }}>
            {heading("Hợp đồng đã chuyển trạng thái")}
            {text("Mở hồ sơ để xem thông tin hiện tại.")}
            <Button
              label="Mở hồ sơ hợp đồng"
              onPress={() =>
                router.dismissTo({
                  pathname: "/record/[kind]/[id]",
                  params: { kind: "contracts", id },
                })
              }
            />
          </Card>
        )}
        {!data.canFinalize && (
          <InlineError message="Hợp đồng thuê sở hữu cần quản lý có quyền duyệt và phát hành." />
        )}

        {active && !handover && (
          <ChoiceField
            label="Cách phát hành"
            value={reserving ? "reservation" : "rental"}
            disabled={disabled || data.historical}
            choices={[
              {
                value: "rental",
                label: data.historical ? "Hợp đồng đã trả xe" : "Giao xe ngay",
              },
              { value: "reservation", label: "Nhận cọc giữ xe" },
            ]}
            onChange={(value) => {
              setMode(value as "rental" | "reservation");
              setCustomRows(null);
              setCollectDepositOverride(null);
              setCollectRentalOverride(null);
              setAck(false);
              setLocalError("");
              action.clearError();
            }}
          />
        )}

        {active && !handover && Object.keys(issues).length > 0 && (
          <Card style={{ gap: 10 }}>
            {heading("Cần bổ sung bản nháp")}
            {Object.values(issues).map((message, index) => (
              <InlineError key={index} message={message} />
            ))}
            {session?.user.permissions.includes("contracts.draft") && (
              <Button secondary label="Bổ sung bản nháp" onPress={editDraft} />
            )}
          </Card>
        )}

        {active &&
          text(
            handover
              ? "Giao xe chuyển đơn giữ chỗ sang đang thuê. Khoản tiền giữ xe đã thu sẽ được giữ nguyên."
              : reserving
                ? "Tiền giữ xe được trừ vào tiền thuê, không ghi thành cọc thế chấp. Chỉ nhập khoản đã thực nhận."
                : "Tick vào các mục khách đã thanh toán và chọn đúng tài khoản nhận tiền. Phần chưa thu tiếp tục là công nợ.",
          )}

        {!!localError && <InlineError message={localError} />}
        {!!action.error && (
          <View style={{ gap: 10 }}>
            <InlineError message={action.error} />
            {Object.values(action.fields).map((message, index) => (
              <InlineError key={index} message={message} />
            ))}
            <Button
              secondary
              label="Kiểm tra lần xác nhận trước"
              loading={action.checking}
              onPress={() => {
                void action.checkPrevious();
              }}
            />
          </View>
        )}

        {action.code === "reservation_overlap" && (
          <CheckboxField
            label="Tôi đã hiểu và vẫn muốn phát hành dù chồng lịch cọc giữ xe"
            checked={ack}
            disabled={disabled}
            onChange={setAck}
          />
        )}

        {active && !handover && (
          <>
            {!reserving &&
              renderSection(
                "deposit",
                "Tiền cọc",
                data.depositAmount,
                data.depositPaid,
                depositRemain,
                collectDeposit,
                "Đã nhận tiền cọc",
                depositRows,
                depositCollected,
              )}
            {renderSection(
              "rental",
              reserving ? "Tiền giữ xe / Tiền thuê dự kiến" : "Tiền thuê và phí khác",
              data.totalAmount,
              data.rentalPaid,
              rentalRemain,
              collectRental,
              reserving ? "Đã nhận tiền giữ xe" : "Khách đã thanh toán tiền thuê / phí",
              rentalRows,
              rentalCollected,
            )}
            <Card style={{ gap: 4 }}>
              <KeyValueRow
                label={reserving ? "Tiền giữ xe đã nhận" : "Tổng nhận thêm"}
                value={money(depositCollected + rentalCollected)}
                strong
                valueColor={theme.primary}
              />
              {!reserving && (
                <KeyValueRow
                  label="Chi tiết"
                  value={`Cọc: ${money(depositCollected)} · Thuê/phí: ${money(rentalCollected)}`}
                />
              )}
            </Card>
          </>
        )}

        {active && (
          <>
            <InlineRecordMedia
              target={{
                entity: "contracts",
                id: Number(id),
                kind: "rental",
                referenceId: Number(id),
              }}
              title={handover ? "Ảnh & video bàn giao xe" : "Ảnh & video hợp đồng / bill"}
              description="Tùy chọn bổ sung ảnh/video tại đây. Đối chiếu toàn bộ ảnh ở bước gửi Telegram cuối cùng."
              defaultCollapsed
              onBusyChange={setMediaBusy}
              disabled={disabled}
            />
            <Button
              size="sm"
              secondary
              label="Tải lại hợp đồng"
              disabled={disabled}
              onPress={() => {
                setCustomRows(null);
                setCollectDepositOverride(null);
                setCollectRentalOverride(null);
                setMode(null);
                setAck(false);
                setLocalError("");
                action.clearError();
                refresh();
              }}
            />
          </>
        )}
      </KeyboardFormScrollView>

      {action.exit && (
        <ConfirmEdit
          title={action.busy ? "Đang xác nhận" : "Rời bước xác nhận?"}
          message={
            action.busy
              ? "Chờ máy chủ xác nhận kết quả."
              : "Các khoản chưa gửi sẽ mất. Mã thao tác đã gửi được giữ trên thiết bị để kiểm tra kết quả khi mở lại."
          }
          busy={action.busy}
          onCancel={action.dismissExit}
          onConfirm={action.leave}
          confirmLabel="Rời bước xác nhận"
        />
      )}
    </SafeAreaView>
  );
}
