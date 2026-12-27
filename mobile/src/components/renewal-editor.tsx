import { useEffect, useRef, useState } from "react";
import { Keyboard, RefreshControl, ScrollView, Text, View, type ScrollViewInstance } from "react-native";
import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import { usePullToRefresh } from "@/hooks/use-pull-to-refresh";
import { router, Stack } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { useQuery } from "@tanstack/react-query";
import type { MobileCollectionMethod } from "@himoto/mobile-contract";
import { canRecordContractPayment } from "../../../shared/access-permissions";
import { STORE_RENEWAL_SOURCE } from "../../../shared/mobile-renewals";
import type { MobileRenewalInput } from "../../../shared/mobile-renewal-write";
import { renewalLocalTime, reviewRenewal } from "@/lib/renewal-form";
import { addRentalDuration } from "../../../shared/rental-time";
import { DEFAULT_RENEWAL_HOURLY_RATE,renewalDurationUnits,renewalRateSuggestion } from "../../../shared/renewal-duration";
import { useRenewalWrite } from "@/hooks/use-renewal-write";
import { activeWork } from "@/lib/active-work";
import { useSession } from "@/providers/session";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { formatMoneyDigits } from "@/lib/write-error";
import { dateTime, money, useTheme } from "@/theme";
import { Button, Card, Chip, InlineError, KeyValueRow, StateView } from "./ui";
import { CheckboxField, FormField, ChoiceField } from "./form-fields";
import { RentalDateTime } from "./rental-date-time";
import { ConfirmEdit } from "./editor-sheet";
import { InlineRecordMedia } from "./inline-record-media";
import type { MobileMediaPhoto } from "../../../shared/mobile-record-media";
import { validDraftTime } from "@himoto/mobile-draft-validation";
import { validBackfillTime } from "../../../shared/contract-backfill";

const methods = [{ value: "cash", label: "Tiền mặt" }, { value: "transfer", label: "CK tài khoản cá nhân" }, { value: "company_transfer", label: "CK tài khoản công ty" }];
export function RenewalEditor({ id,backfill=false }: { id: string;backfill?:boolean }) {
  const { session } = useSession();
  if (!/^[1-9]\d{0,14}$/.test(id) || !session?.user.permissions.includes("contracts.read") || !session.user.permissions.includes("contracts.renew"))
    return <StateView title="Không mở được bước gia hạn" message="Tài khoản cần quyền gia hạn hợp đồng." />;
  return <RenewalForm key={`${session.token}:${session.user.storeId}:${session.user.allStores}:${session.user.permissions.join(",")}:${id}:${backfill}`} id={id} backfill={backfill} />;
}
function RenewalForm({ id,backfill }: { id: string;backfill:boolean }) {
  const { api, session } = useSession(), theme = useTheme(), reducedMotion = useReducedMotion();
  const [itemId, setItemId] = useState(""), [customReturnAt, setReturnAt] = useState<string | null>(null), [customAmount, setAmount] = useState<string | null>(null);
  const [extraAmount,setExtraAmount]=useState(""),[extraName,setExtraName]=useState("Phí VAT");
  const [outsideAmount, setOutsideAmount] = useState(""), [outsideName, setOutsideName] = useState("Phí thu thêm"), [note, setNote] = useState("");
  const [collected, setCollected] = useState(true), [customMethod, setMethod] = useState<MobileCollectionMethod|null>(null), [account, setAccount] = useState("");
  const [referenceNow] = useState(() => Date.now());
  const [initialPaidAt] = useState(() => renewalLocalTime(Date.now()));
  const [paidAt, setPaidAt] = useState(initialPaidAt);
  const [unit,setUnit]=useState<"day"|"hour">("day"),[count,setCount]=useState("1"),[customRate,setRate]=useState<string|null>(null),[saveDailyRate,setSaveDailyRate]=useState(true);
  const [localError, setLocalError] = useState("");
  const [mediaBusy, setMediaBusy] = useState(false), [photosPending, setPhotosPending] = useState(false);
  const [bill, setBill] = useState<MobileMediaPhoto | null>(null);
  const [customOccurredAt,setOccurredAt]=useState<string|null>(null);
  const [sourceChoice, setSourceChoice] = useState("");
  const [resolving, setResolving] = useState(false);
  const dirty = mediaBusy || photosPending || !!itemId || customReturnAt !== null || customAmount !== null || !!outsideAmount || outsideName !== "Phí thu thêm" || !!extraAmount || extraName!=="Phí VAT" || !!note || !collected || customMethod !== null || !!account || paidAt !== initialPaidAt || customOccurredAt !== null || unit!=="day" || count!=="1" || customRate!==null || !!sourceChoice;
  const action = useRenewalWrite(id, dirty), scroll = useRef<ScrollViewInstance>(null);
  useEffect(() => {
    if (!dirty && !action.busy) return;
    return activeWork.enterDirtyForm();
  }, [dirty, action.busy]);
  const query = useQuery({
    queryKey: ["renewal-preparation", session?.user.id, session?.user.storeId, session?.user.allStores, id, "editor", backfill],
    queryFn: async ({ signal }) => {
      const first = await api!.renewalPreparation(id, 1, "", signal, backfill);
      const rows = [...first.items.rows];
      for (let page = 2; page <= first.items.pages; page++) {
        const next = await api!.renewalPreparation(id, page, "", signal, backfill);
        if (next.revision !== first.revision || next.items.total !== first.items.total || next.items.page !== page) {
          throw Error("Danh sách xe vừa thay đổi. Tải lại số liệu gia hạn.");
        }
        rows.push(...next.items.rows);
      }
      return { ...first, items: { ...first.items, rows } };
    },
    enabled: !!api, staleTime: 30_000, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const data = query.data;
  const method=customMethod??((["cash","transfer","company_transfer"] as const).find(m=>data?.accounts.some(a=>a.method===m))||"cash");
  const availableAccounts=data?.accounts.filter(a=>a.method===method)||[],effectiveAccount=account||(availableAccounts.length===1?`${method}:${availableAccounts[0].id}`:"");
  const item = data?.items.rows.find(row => String(row.id) === itemId) ?? (!itemId && data?.items.total === 1 ? data.items.rows[0] : null);
  const occurredAt = backfill ? customOccurredAt ?? "" : item?.returnAt ? renewalLocalTime(Date.parse(item.returnAt)) : "";
  const maxCount=unit==="day"?365:720,validCount=/^[0-9]+$/.test(count)&&Number(count)>=1&&Number(count)<=maxCount;
  const returnAt=customReturnAt??(item?.returnAt&&validCount?addRentalDuration(item.returnAt,Number(count),unit):"");
  const rate=customRate??(unit==="hour"?DEFAULT_RENEWAL_HOURLY_RATE:String(item?.dailyPrice || data?.unitPrice || ""));
  const parsedDailyRate = unit === "day" && /^[1-9]\d{0,8}$/.test(rate) ? Number(rate) : 0;
  const dailyRateChanged = Boolean(item && unit === "day" && parsedDailyRate > 0 && parsedDailyRate !== item.dailyPrice);
  const units=item?.returnAt?renewalDurationUnits(item.returnAt,returnAt,unit):null,countValue=customReturnAt!==null?String(units||""):count;
  const suggested=renewalRateSuggestion(item?.returnAt||null,returnAt,rate,unit),amount=customAmount??(suggested===null?"":String(suggested));
  const parsedAmount = /^[0-9]+$/.test(amount) ? Number(amount) : 0;
  const parsedExtra = /^[0-9]+$/.test(extraAmount) ? Number(extraAmount) : 0;
  const parsedOutside = /^[0-9]+$/.test(outsideAmount) ? Number(outsideAmount) : 0;
  const totalFee = parsedAmount + parsedExtra + parsedOutside;
  const effectivelyCollected = collected && totalFee > 0;
  const pull = usePullToRefresh(async () => {
    if (!photosPending && !mediaBusy && !action.busy && !action.key) await query.refetch();
  });
  useEffect(() => {
    if (!localError && !action.error && !action.key) return;
    const frame = requestAnimationFrame(() => scroll.current?.scrollTo({ y: 0, animated: !reducedMotion }));
    return () => cancelAnimationFrame(frame);
  }, [localError, action.error, action.key, reducedMotion]);
  const writeLocked = !action.checked || action.busy || action.checking || !!action.key || !!action.receipt;
  const locked = mediaBusy || writeLocked;
  const billForVersion = bill?.slot.startsWith(`renewal-${data?.nextVersion}-document-`) ? bill : null;
  const validReturn = Boolean(item?.returnAt && validDraftTime(returnAt) && units !== null && units <= maxCount);
  const canSave = Boolean(data?.available && validReturn && !locked && !photosPending && !query.isFetching && !query.isError &&
    (!backfill || validBackfillTime(occurredAt)) && (!effectivelyCollected ||
      billForVersion && availableAccounts.length && !(parsedOutside > 0 && method === "company_transfer")));

  function review() {
    Keyboard.dismiss();
    setLocalError("");
    if (!data || !canSave) return;
    try {
      const input: MobileRenewalInput = reviewRenewal(data, item ?? null, {
        returnAt, amount, outsideAmount, outsideName, note, collected: effectivelyCollected, method, account: effectiveAccount,
        paidAt, occurredAt, sourceStaffId: sourceChoice, extraAmount, extraName, unit, rate, saveDailyRate: saveDailyRate && dailyRateChanged,
        reviewedBill: billForVersion ? { version: data.nextVersion, revision: billForVersion.revision, slot: billForVersion.slot } : null,
      }, Date.now());
      void action.submit(input);
    } catch (cause) { setLocalError((cause as Error).message); }
  }
  const vatCollection = action.receipt?.collection?.method === "company_transfer" && action.receipt.transactionId !== null;
  const openedVat = useRef(false);
  useEffect(() => {
    if (!vatCollection || !action.receipt?.current || !data || openedVat.current) return;
    openedVat.current = true;
    void action.acknowledge(() => router.replace({
      pathname: "/(tabs)/contracts",
      params: { scope: "vat", search: data.code.slice(0, 120), store: "all" },
    }));
  }, [action, data, vatCollection]);
  if (action.receipt) {
    const result = action.receipt;
    const remaining = data && data.nextVersion > result.version ? data.rentalRemaining
      : result.totalAmount == null || data?.rentalPaid == null ? null
        : Math.max(0, result.totalAmount - data.rentalPaid - (result.collected ? result.amount : 0));
    const canPay = canRecordContractPayment(session?.user);
    return <SafeAreaView edges={["left", "right", "bottom"]} style={{ flex: 1, backgroundColor: theme.background }}>
      <Stack.Screen options={{ title: `${backfill ? "Nhập bổ sung gia hạn" : "Gia hạn"} · ${data?.code || id}` }} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, maxWidth: 760, width: "100%", alignSelf: "center" }}>
        <Card style={{ gap: 12 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 17, fontWeight: "700" }}>
            Đã lưu gia hạn {data?.code}{result.amount > 0 ? ` · phí hợp đồng ${money(result.amount)}` : ""}{result.outsideAmount > 0 ? ` · thu ngoài ${money(result.outsideAmount)}` : ""}{result.collected ? " · đã ghi phiếu Thu vào sổ quỹ." : "."}
          </Text>
          {!!result.warning && <Text style={{ color: theme.warning }}>{result.warning}</Text>}
          {!result.current && <InlineError message="Hồ sơ hoặc phiếu thu đã được chỉnh sau lần gia hạn này. Kiểm tra hồ sơ hiện tại trước khi thao tác tiếp." />}
          {!result.collected && result.amount > 0 && <Text style={{ color: theme.muted }}>Đã dời hạn trả nhưng chưa ghi nhận thu {money(result.amount)} phí gia hạn. Khoản này còn trong công nợ và cần thu trước khi hoàn cọc.</Text>}
          {!result.collected && result.outsideAmount > 0 && <Text style={{ color: theme.muted }}>Phí thu thêm {money(result.outsideAmount)} chưa ghi phiếu thu. Khoản này không vào công nợ hợp đồng.</Text>}
          {!!action.error && <InlineError message={action.error} />}
          {vatCollection && result.current ? action.error && <Button label="Mở danh sách Hợp đồng VAT"
            onPress={() => void action.acknowledge(() => router.replace({
              pathname: "/(tabs)/contracts",
              params: { scope: "vat", search: data?.code.slice(0, 120) || "", store: "all" },
            }))} /> : <>
            <Button secondary label="Gửi Telegram gia hạn" disabled={action.checking} onPress={() => void action.acknowledge(() => router.replace({ pathname: "/contract-telegram/[id]", params: { id, event: `renewal:${id}:${result.version}`, onlyEvent: "1" } }))} />
            {result.collected && (remaining === null || remaining <= 0)
              ? <Text style={{ color: theme.text }}>Đã thu phí gia hạn trong lượt này.</Text>
              : canPay ? <>
                {(remaining === null || remaining > 0 || !result.collected && result.amount > 0) && <Button label="Điền thu công nợ vào sổ quỹ" onPress={() => void action.acknowledge(() => router.replace({ pathname: "/payment/[id]", params: { id, purpose: "debt", cashbook: "1" } }))} />}
                {!result.collected && <Button secondary label="Điền thu gia hạn vào sổ quỹ" onPress={() => void action.acknowledge(() => router.replace({ pathname: "/payment/[id]", params: { id, purpose: "renewal", cashbook: "1" } }))} />}
              </> : <Text style={{ color: theme.muted }}>Chưa ghi nhận thu phí gia hạn. Khi đã nhận tiền, cơ sở cần ghi nhận phiếu thu trước khi hoàn cọc.</Text>}
          </>}
        </Card>
        <Button secondary label="Đóng" disabled={action.checking} onPress={() => void action.acknowledge()} />
      </ScrollView>
    </SafeAreaView>;
  }
  if (!data && query.isPending) return <StateView title="Đang tải số liệu gia hạn" loading />;
  if (!data) return <StateView title="Chưa tải được số liệu gia hạn" message={query.error?.message || action.error} retry={() => { void query.refetch(); }} />;
  const revenueSource = data.revenueSource ?? { selected: STORE_RENEWAL_SOURCE, options: [STORE_RENEWAL_SOURCE] };
  const contractFee = parsedAmount + parsedExtra;
  const nextTotal = data.totalAmount === null ? null : data.totalAmount + contractFee;
  const nextPaid = data.rentalPaid === null ? null : data.rentalPaid + (effectivelyCollected ? contractFee : 0);
  const remaining = nextTotal === null || nextPaid === null ? null : Math.max(0, nextTotal - nextPaid);
  const minutesOverdue = item?.returnAt ? Math.max(0, Math.floor((referenceNow - Date.parse(item.returnAt)) / 60_000)) : 0;
  const warningColor = minutesOverdue ? theme.danger : undefined;
  const durationLabel = unit === "day" ? "ngày" : "giờ";
  const chosenReturnMs = validReturn ? Date.parse(`${returnAt}:00+07:00`) : NaN;
  const text = (message: string) => <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>{message}</Text>;
  const heading = (message: string) => <Text accessibilityRole="header" style={{ color: theme.text, fontWeight: "700", fontSize: 15 }}>{message}</Text>;
  return <SafeAreaView edges={["left", "right", "bottom"]} style={{ flex: 1, backgroundColor: theme.background }}>
    <Stack.Screen options={{ title: `${backfill ? "Nhập bổ sung gia hạn" : "Gia hạn"} · ${data.code}` }} />
    <KeyboardFormScrollView
      ref={scroll}
      keyboardDismissMode="on-drag"
      contentContainerStyle={{ padding: 16, gap: 12, maxWidth: 760, width: "100%", alignSelf: "center" }}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={theme.primary} />}
      footer={
        <View style={{ padding: 12, borderTopWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
          <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end", maxWidth: 724, width: "100%", alignSelf: "center" }}>
            <Button size="sm" label="Hủy" secondary disabled={action.busy || mediaBusy} onPress={() => router.back()} />
            {action.key
              ? <Button size="sm" label={action.busy ? "Đang lưu…" : "Đối chiếu yêu cầu gia hạn"} loading={action.busy || action.checking} onPress={() => setResolving(true)} />
              : item && <Button size="sm" label={effectivelyCollected ? "Lưu gia hạn và thu tiền" : "Lưu gia hạn"} disabled={!canSave} onPress={review} />}
          </View>
        </View>
      }
    >
      {text(backfill ? "Ghi đúng ngày giao dịch thực tế; xe đã trả chỉ bổ sung lịch sử và phí, không đổi kho hiện tại." : "Lưu sẽ tạo phiên bản hợp đồng mới với ngày trả và tiền hợp đồng mới")}
      <ChoiceField label="Nguồn khách ghi nhận doanh số gia hạn" value={sourceChoice} disabled={locked}
        choices={[{ value: "", label: `Tự động · ${revenueSource.selected.name}` }, ...revenueSource.options.map(option => ({
          value: String(option.id), label: `${option.name}${option.code ? ` · ${option.code}` : ""}`,
        }))]} onChange={setSourceChoice} />
      {!!(localError || action.error) && <InlineError message={localError || action.error} />}
      {!!action.notice && text(action.notice)}
      {query.isError && <InlineError message="Chưa cập nhật được hợp đồng. Nội dung đang nhập được giữ; tải lại trước khi xác nhận." />}
      {!data.available && <InlineError message={data.blockedReason || "Hợp đồng chưa thể gia hạn."} />}
      {item?.completedAt && data.status === "bad_debt" && text("Xe đã được ghi nhận trả/thu hồi. Gia hạn hợp đồng nợ xấu không xoá ngày trả/thu hồi, không chuyển xe sang Đang thuê và không thay đổi kho hiện tại.")}
      {data.items.total > 1 && <ChoiceField label="Xe cần gia hạn" value={itemId} disabled={locked || photosPending || query.isFetching} searchable
        choices={[{ value: "", label: "Chọn xe" }, ...data.items.rows.map(row => ({ value: String(row.id), label: `${row.name} · ${row.license}` }))]}
        onChange={value => { setItemId(value); setReturnAt(null); setRate(null); setAmount(null); setLocalError(""); }} />}
      {item && <>
        <Card style={{ gap: 3, padding: 10 }}>
          <KeyValueRow label="Xe" value={`${item.name || "—"} · ${item.license || "—"}`} />
          <KeyValueRow label="Ngày thuê" value={item.startedAt ? dateTime(item.startedAt) : "—"} />
          <KeyValueRow label="Ngày trả (hẹn hiện tại)" value={item.returnAt ? dateTime(item.returnAt) : "—"} />
          <KeyValueRow label="Số ngày quá hạn" value={`${Math.floor(minutesOverdue / 1440)} ngày`} valueColor={warningColor} />
          <KeyValueRow label="Số giờ quá hạn" value={`${Math.ceil(minutesOverdue % 1440 / 60)} giờ`} valueColor={warningColor} />
        </Card>
        {heading("Thông tin gia hạn")}
        {backfill && <RentalDateTime label="bắt đầu gia hạn" combinedLabel="Ngày giờ bắt đầu gia hạn" value={occurredAt} onChange={setOccurredAt} disabled={locked} />}
        <ChoiceField label="Gia hạn theo" mode="modal" value={unit} choices={[{ value: "day", label: "Ngày" }, { value: "hour", label: "Giờ" }]} disabled={locked}
          onChange={value => { setUnit(value as "day" | "hour"); setCount("1"); setReturnAt(null); setRate(null); setAmount(null); }} />
        <FormField label={`Số ${durationLabel} gia hạn`} value={countValue} editable={!locked} keyboardType="number-pad" maxLength={3}
          onChangeText={value => { setCount(value.replace(/\D/g, "")); setReturnAt(null); }} />
        <FormField label={`Đơn giá / ${durationLabel} (VNĐ)`} value={formatMoneyDigits(rate)} keyboardType="number-pad" maxLength={13}
          placeholder={`Nhập đơn giá/${durationLabel}`} editable={!locked}
          onChangeText={value => { setRate(value.replace(/\D/g, "")); setAmount(null); }} />
        {dailyRateChanged && <CheckboxField label={`Lưu ${money(parsedDailyRate)}/ngày làm đơn giá mặc định cho các lần gia hạn sau (và tính phí quá hạn)`}
          checked={saveDailyRate} disabled={locked} onChange={setSaveDailyRate} />}
        <RentalDateTime label="trả mới" combinedLabel="Ngày trả mới (24h)" value={returnAt} onChange={value => {
          setReturnAt(value);
          const countFromDate = item.returnAt ? renewalDurationUnits(item.returnAt, value, unit) : null;
          if (countFromDate) setCount(String(countFromDate));
        }} disabled={locked} error={returnAt && !validReturn ? "Ngày trả mới phải sau hẹn trả hiện tại và nằm trong giới hạn gia hạn." : undefined} />
        {text(`Cộng số ${durationLabel} gia hạn từ hẹn trả hiện tại${item.returnAt ? `: ${dateTime(item.returnAt)}` : ""}. Có thể sửa tay ngày trả và số tiền.`)}
        <FormField label="Chi phí gia hạn (VNĐ)" value={formatMoneyDigits(amount)} onChangeText={value => setAmount(value.replace(/\D/g, ""))}
          editable={!locked} keyboardType="number-pad" maxLength={17} placeholder="Nhập chi phí gia hạn"
          hint={rate ? `Gợi ý từ hẹn trả hiện tại → trả mới: ${money(Number(rate))} × ${units || 0} ${durationLabel} = ${money(suggested || 0)}. Có thể sửa.` : "Nhập đơn giá để có gợi ý, hoặc nhập thẳng chi phí gia hạn."} />
        {suggested !== null && /^\d+$/.test(amount) && parsedAmount !== suggested &&
          (parsedAmount < suggested ? <InlineError message={`Cảnh báo thu thấp hơn gợi ý: phí gia hạn ${money(parsedAmount)}, gợi ý ${money(suggested)}, chênh thiếu ${money(suggested - parsedAmount)}. Kiểm tra lại số ngày và thỏa thuận với khách trước khi lưu. Cảnh báo được lưu vào lịch sử; vẫn lưu được theo thỏa thuận.`} />
            : text(`Phí gia hạn cao hơn gợi ý ${money(suggested)}; phần chênh sẽ được lưu trong lịch sử.`))}
        <Card style={{ gap: 10 }}>
          {heading("Phí khác")}
          <FormField label="Tên khoản phí" value={extraName} onChangeText={setExtraName} editable={!locked} maxLength={100} placeholder="Ví dụ: Phí VAT" />
          <FormField label="Số tiền phí khác (VNĐ)" value={formatMoneyDigits(extraAmount)} onChangeText={value => setExtraAmount(value.replace(/\D/g, ""))}
            editable={!locked} keyboardType="number-pad" maxLength={17} placeholder="Nhập phí VAT hoặc phí phát sinh"
            hint="Cộng vào tổng khi lưu gia hạn. Chọn TK công ty nếu cần vào Hợp đồng VAT." />
          {contractFee > 0 && text(`Cộng vào tiền hợp đồng: gia hạn ${money(parsedAmount)}${parsedExtra > 0 ? ` + ${extraName.trim() || "phí khác"} ${money(parsedExtra)}` : ""} = ${money(contractFee)}`)}
        </Card>
        <Card style={{ gap: 10 }}>
          {heading("Phí thu thêm (thu ngoài)")}
          <FormField label="Tên khoản thu ngoài" value={outsideName} onChangeText={setOutsideName} editable={!locked} maxLength={100} placeholder="Ví dụ: Phí gửi xe" />
          <FormField label="Số tiền thu ngoài (VNĐ)" value={formatMoneyDigits(outsideAmount)} onChangeText={value => setOutsideAmount(value.replace(/\D/g, ""))}
            editable={!locked} keyboardType="number-pad" maxLength={17} placeholder="Không cộng vào tiền hợp đồng"
            hint="Ghi phiếu thu khi đã nhận tiền. Không cộng vào tiền hợp đồng và không vào tài khoản công ty." />
          {effectivelyCollected && parsedOutside > 0 && method === "company_transfer" && <InlineError message="Phí thu thêm không ghi vào tài khoản công ty. Chọn tiền mặt hoặc chuyển khoản cá nhân." />}
        </Card>
        {totalFee > 0 && <>
          <View accessibilityRole="radiogroup" style={{ alignItems: "flex-start", gap: 6 }}>
            <Chip label="Đã thực nhận tiền gia hạn — ghi phiếu thu cùng lúc lưu" selected={collected} disabled={locked} onPress={() => setCollected(true)} />
            <Chip label="Chưa nhận tiền — ghi công nợ gia hạn" selected={!collected} disabled={locked} onPress={() => setCollected(false)} />
          </View>
          {effectivelyCollected && <>
            <RentalDateTime label="thực thu" combinedLabel="Ngày giờ thực thu" value={paidAt} onChange={setPaidAt} disabled={locked} />
            <ChoiceField label="Hình thức thanh toán" mode="modal" value={method} choices={methods} disabled={locked} onChange={value => {
              setMethod(value as MobileCollectionMethod);
              setAccount("");
            }} />
            <ChoiceField label="Tài khoản nhận" mode="modal" value={effectiveAccount} disabled={locked}
              choices={[{ value: "", label: "Chọn tài khoản nhận" }, ...availableAccounts.map(row => ({ value: `${row.method}:${row.id}`, label: row.label }))]}
              onChange={setAccount} />
            {!availableAccounts.length && <InlineError message={method === "company_transfer"
              ? "Chưa có tài khoản công ty đang hoạt động. Đổi hình thức hoặc thêm TK công ty trong Sổ quỹ."
              : "Chưa có tài khoản nhận đúng cơ sở hợp đồng cho hình thức này (Tiền mặt = két; Chuyển khoản = ngân hàng cơ sở). Đổi Hình thức hoặc chọn TK đúng cơ sở nguồn."} />}
          </>}
        </>}
        <FormField label={backfill ? "Lý do nhập bổ sung" : "Ghi chú"} value={note} onChangeText={setNote} editable={!locked}
          multiline maxLength={2000} placeholder="Lý do gia hạn, thỏa thuận với khách…" />
        {!item.completedAt && chosenReturnMs < referenceNow && <InlineError message="Ngày trả mới vẫn ở quá khứ, hợp đồng sẽ tiếp tục quá hạn." />}
        <Card style={{ gap: 4, padding: 10 }}>
          <KeyValueRow label="Tiền thuê hợp đồng" value={data.totalAmount === null ? "Chưa đối chiếu"
            : contractFee > 0 ? `${money(data.totalAmount)} → ${money(nextTotal)}` : money(data.totalAmount)} />
          <KeyValueRow label="Đã thu tiền thuê" value={data.rentalPaid === null ? "—"
            : effectivelyCollected && contractFee > 0 ? `${money(data.rentalPaid)} → ${money(nextPaid)}` : money(data.rentalPaid)} />
          <KeyValueRow label="Còn thiếu sau gia hạn (không trừ cọc)" value={remaining === null ? "—" : money(remaining)} />
          {parsedOutside > 0 && <KeyValueRow label="Phí thu thêm (thu ngoài)" value={`${money(parsedOutside)} · không cộng vào tiền hợp đồng`} />}
          <KeyValueRow label="Tiền cọc đã thu" value={data.depositPaid === undefined ? "—" : money(data.depositPaid)} />
          <KeyValueRow label="Cọc đang giữ" value={data.depositHeld === undefined ? "—" : money(data.depositHeld)} />
        </Card>
        {text(effectivelyCollected
          ? `Chi phí gia hạn và phí khác được cộng vào tiền hợp đồng và ghi phiếu Thu ngay khi lưu.${parsedOutside > 0 ? ` Phí thu thêm ${money(parsedOutside)} ghi phiếu riêng, không cộng vào tiền hợp đồng.` : ""}`
          : "Chi phí gia hạn và phí khác được cộng vào tiền hợp đồng. Phí thu thêm (thu ngoài) chỉ ghi phiếu khi đã thực nhận, và không thành công nợ hợp đồng.")}
        {effectivelyCollected && !billForVersion && <InlineError message="Chọn và lưu ảnh bill chuyển khoản hoặc biên nhận tiền mặt trong mục Ảnh gia hạn bên dưới." />}
        {data.available && data.nextVersion >= 2 && <InlineRecordMedia key={data.nextVersion}
          target={{ entity: "contracts", id: Number(id), kind: "renewal", referenceId: data.nextVersion }}
          title="Ảnh gia hạn" description="Ảnh xe lúc gia hạn (tuỳ chọn). Bill giao dịch nằm ở mục phía trên."
          renewalTransaction disabled={writeLocked} onBusyChange={setMediaBusy} onPendingChange={setPhotosPending}
          onRenewalEvidence={setBill} />}
      </>}
    </KeyboardFormScrollView>
    {resolving && <ConfirmEdit title="Đối chiếu yêu cầu gia hạn?" message="Nếu đã ghi, ứng dụng trả lại đúng phiên bản và phiếu thu đã lưu. Nếu chưa ghi, máy chủ khóa mã cũ trước khi cho rà soát lại."
      confirmLabel="Đối chiếu gia hạn với máy chủ" onCancel={() => setResolving(false)} onConfirm={() => { setResolving(false); void action.resolve(); }} />}
    {action.exit && <ConfirmEdit title={action.busy || mediaBusy ? "Đang xử lý gia hạn" : "Rời bước gia hạn?"} busy={action.busy || mediaBusy}
      message={action.busy || mediaBusy ? "Chờ máy chủ xác nhận kết quả." : photosPending ? "Có ảnh/video chưa lưu vào hồ sơ. Đóng sẽ bỏ các tệp chưa lưu." : "Nội dung chưa gửi sẽ mất. Mã yêu cầu đã gửi được giữ để đối chiếu."}
      confirmLabel="Rời bước gia hạn" onCancel={action.dismissExit} onConfirm={action.leave} />}
  </SafeAreaView>;
}
