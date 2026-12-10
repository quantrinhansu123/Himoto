import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, RefreshControl, ScrollView, Text, View, type ScrollViewInstance } from "react-native";
import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import { usePullToRefresh } from "@/hooks/use-pull-to-refresh";
import { router, useFocusEffect } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { useQuery } from "@tanstack/react-query";
import type { MobileCollectionMethod } from "@himoto/mobile-contract";
import { STORE_RENEWAL_SOURCE } from "../../../shared/mobile-renewals";
import type { MobileRenewalInput } from "../../../shared/mobile-renewal-write";
import { renewalLocalTime, reviewRenewal } from "@/lib/renewal-form";
import { addRentalDuration } from "../../../shared/rental-time";
import { DEFAULT_RENEWAL_HOURLY_RATE,renewalDurationUnits,renewalRateSuggestion } from "../../../shared/renewal-duration";
import { useRenewalWrite } from "@/hooks/use-renewal-write";
import { useSession } from "@/providers/session";
import { haptics } from "@/lib/haptics";
import { toast } from "./toast";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { formatMoneyDigits } from "@/lib/write-error";
import { money, useTheme } from "@/theme";
import { Button, Card, Chip, InlineError, KeyValueRow, StateView, StatusBadge } from "./ui";
import { CheckboxField, FormField, ChoiceField } from "./form-fields";
import { RentalDateTime } from "./rental-date-time";
import { ConfirmEdit } from "./editor-sheet";
import { InlineRecordMedia, InlineRenewalBill } from "./inline-record-media";

const methods = [{ value: "cash", label: "Tiền mặt" }, { value: "transfer", label: "CK tài khoản cá nhân" }, { value: "company_transfer", label: "CK tài khoản công ty" }];
export function RenewalEditor({ id,backfill=false }: { id: string;backfill?:boolean }) {
  const { session } = useSession();
  if (!/^[1-9]\d{0,14}$/.test(id) || !session?.user.permissions.includes("contracts.read") || !session.user.permissions.includes("contracts.renew"))
    return <StateView title="Không mở được bước gia hạn" message="Tài khoản cần quyền gia hạn hợp đồng." />;
  return <RenewalForm key={`${session.token}:${session.user.storeId}:${session.user.allStores}:${session.user.permissions.join(",")}:${id}:${backfill}`} id={id} backfill={backfill} />;
}
function RenewalForm({ id,backfill }: { id: string;backfill:boolean }) {
  const { api, session } = useSession(), theme = useTheme(), reducedMotion = useReducedMotion();
  const [page, setPage] = useState(1), [search, setSearch] = useState(""), [searchDraft, setSearchDraft] = useState("");
  const [itemId, setItemId] = useState(""), [customReturnAt, setReturnAt] = useState<string | null>(null), [customAmount, setAmount] = useState<string | null>(null);
  const [extraAmount,setExtraAmount]=useState(""),[extraName,setExtraName]=useState("Phí VAT");
  const [outsideAmount, setOutsideAmount] = useState(""), [outsideName, setOutsideName] = useState("Phí thu thêm"), [note, setNote] = useState("");
  const [collected, setCollected] = useState(true),[collectionChosen,setCollectionChosen]=useState(true), [customMethod, setMethod] = useState<MobileCollectionMethod|null>(null), [account, setAccount] = useState("");
  const [initialOccurredAt] = useState(() => backfill ? "" : renewalLocalTime(Date.now()));
  const [referenceNow] = useState(() => Date.now());
  const [initialPaidAt] = useState(() => renewalLocalTime(Date.now()));
  const [paidAt, setPaidAt] = useState(initialPaidAt);
  const [unit,setUnit]=useState<"day"|"hour">("day"),[count,setCount]=useState("1"),[customRate,setRate]=useState<string|null>(null),[saveDailyRate,setSaveDailyRate]=useState(true);
  const [reviewedBill, setReviewedBill] = useState(""), [localError, setLocalError] = useState("");
  const [customOccurredAt,setOccurredAt]=useState<string|null>(null);
  const [sourceChoice, setSourceChoice] = useState("");
  const [confirm, setConfirm] = useState<MobileRenewalInput | null>(null), [resolving, setResolving] = useState(false);
  const dirty = !!itemId || customReturnAt !== null || customAmount !== null || !!outsideAmount || outsideName !== "Phí thu thêm" || !!extraAmount || extraName!=="Phí VAT" || !!note || !collected || customMethod !== null || !!account || paidAt !== initialPaidAt || customOccurredAt !== null || unit!=="day" || count!=="1" || customRate!==null || !!sourceChoice;
  const action = useRenewalWrite(id, dirty), scroll = useRef<ScrollViewInstance>(null);
  const query = useQuery({ queryKey: ["renewal-preparation", session?.user.id, session?.user.storeId, session?.user.allStores, id, "editor", backfill, page, search],
    queryFn: ({ signal }) => api!.renewalPreparation(id, page, search, signal,backfill), enabled: !!api, staleTime: 30_000, gcTime: 300_000, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const data = query.data;
  const method=customMethod??((["cash","transfer","company_transfer"] as const).find(m=>data?.accounts.some(a=>a.method===m))||"cash");
  const availableAccounts=data?.accounts.filter(a=>a.method===method)||[],effectiveAccount=account||(availableAccounts.length===1?`${method}:${availableAccounts[0].id}`:"");
  const item = data?.items.rows.find(row => String(row.id) === itemId) ?? (!itemId && data?.items.total === 1 ? data.items.rows[0] : null);
  const occurredAt = customOccurredAt ?? (item?.returnAt ? renewalLocalTime(Date.parse(item.returnAt)) : initialOccurredAt);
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
  const bill = useQuery({ queryKey: ["renewal-bill", session?.user.id, session?.user.storeId, session?.user.allStores, id, data?.nextVersion],
    queryFn: ({ signal }) => api!.renewalBill(id, data!.nextVersion, signal), enabled: !!api && !!data && effectivelyCollected,
    staleTime: 30_000, gcTime: 300_000, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const pull = usePullToRefresh(async () => {
    await query.refetch();
    if (effectivelyCollected) await bill.refetch();
  });
  useFocusEffect(useCallback(() => {
    // Require a fresh visible bill review after returning from its upload step.
    setReviewedBill("");
  }, []));
  useEffect(() => {
    if (!localError && !action.error && !action.key) return;
    const frame = requestAnimationFrame(() => scroll.current?.scrollTo({ y: 0, animated: !reducedMotion }));
    return () => cancelAnimationFrame(frame);
  }, [localError, action.error, action.key, reducedMotion]);
  const [uploadingBill, setUploadingBill] = useState(false);
  const [uploadingEvidence, setUploadingEvidence] = useState(false);
  const locked = uploadingEvidence || uploadingBill || !action.checked || action.busy || action.checking || !!action.key || !!action.receipt;
  const billKey = bill.data?.photoRevision ? `${bill.data.version}:${bill.data.photoRevision}` : "";
  const effectiveReviewedBill = reviewedBill || billKey;
  const autoRouted = useRef(false);
  useEffect(() => {
    if (!action.receipt || autoRouted.current) return;
    autoRouted.current = true;
    const saved = action.receipt;
    haptics.success();
    toast.success(`Đã lưu gia hạn kỳ #${saved.version} — kiểm tra ảnh để gửi Telegram.`);
    void action.acknowledge(() =>
      router.replace({
        pathname: "/contract-telegram/[id]",
        params: { id, event: `renewal:${id}:${saved.version}`, onlyEvent: "1" },
      }),
    );
  }, [action, id]);

  function review() {
    Keyboard.dismiss(); setLocalError("");
    if (!data || locked || query.isFetching || query.isError || (effectivelyCollected && (bill.isFetching || bill.isError))) return;
    try {
      if (units !== null && units > maxCount) throw Error(`Thời gian gia hạn tối đa ${maxCount} ${unit === "day" ? "ngày" : "giờ"}.`);
      if(totalFee>0&&!collectionChosen)throw Error("Chọn đã nhận tiền hoặc chưa nhận tiền gia hạn.");
      const input = reviewRenewal(data, item ?? null, { returnAt, amount, outsideAmount, outsideName, note, collected: effectivelyCollected, method, account:effectiveAccount, paidAt, occurredAt, sourceStaffId:sourceChoice,extraAmount,extraName,unit,rate,saveDailyRate:saveDailyRate&&dailyRateChanged,
        reviewedBill: effectiveReviewedBill && bill.data?.photoRevision ? { version: bill.data.version, revision: bill.data.photoRevision } : null }, Date.now());
      if (!uploadingBill && !uploadingEvidence) void action.submit(input);
    } catch (cause) { setLocalError((cause as Error).message); }
  }
  if (action.receipt) {
    const result = action.receipt;
    return <SafeAreaView edges={["left", "right", "bottom"]} style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView contentContainerStyle={{ padding: 20, gap: 18, maxWidth: 760, width: "100%", alignSelf: "center" }}>
        <Card style={{ gap: 14 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: "800", flex: 1 }}>Gia hạn đã được ghi nhận</Text>
            <StatusBadge status={result.collected ? "paid" : "pending"} label={`Kỳ #${result.version}`} />
          </View>
          <View style={{ gap: 2 }}>
            <KeyValueRow label="Hẹn trả đã lưu" value={renewalLocalTime(Date.parse(result.returnAt)).replace("T", " ")} emphasize />
            <KeyValueRow label="Phí gia hạn" value={money(result.amount)} emphasize />
            <KeyValueRow label="Tổng hợp đồng" value={money(result.totalAmount)} />
            <KeyValueRow label="Tình trạng thu tiền" value={result.collected ? `Đã thu ${money(result.amount + result.outsideAmount)}` : "Chưa ghi khoản thu tiền"} emphasize={result.collected} />
            {result.transactionId !== null && <KeyValueRow label="Phiếu tiền thuê" value={`#${result.transactionId}`} selectable />}
            {result.outsideTransactionId !== null && <KeyValueRow label="Phiếu thu ngoài" value={`#${result.outsideTransactionId} · ${money(result.outsideAmount)}`} selectable />}
            {result.collection && <KeyValueRow label="Hình thức & tài khoản" value={`${methods.find(row => row.value === result.collection!.method)?.label} · TK #${result.collection.accountId} · ${renewalLocalTime(Date.parse(result.collection.paidAt)).replace("T", " ")}`} />}
          </View>
          {!!result.warning && <Text style={{ color: theme.warning, fontSize: 13.5, lineHeight: 20 }}>{result.warning}</Text>}
          {!result.current && <InlineError message="Hồ sơ hoặc phiếu thu đã được chỉnh sau lần gia hạn này. Đây là kết quả gốc đã lưu; kiểm tra hồ sơ hiện tại trước khi thao tác tiếp." />}
          {!!action.error && <InlineError message={action.error} />}
          <Button label="Xác nhận đã kiểm tra gia hạn" loading={action.checking} onPress={() => { void action.acknowledge(); }} />
          <Button secondary label="Gửi Telegram gia hạn" loading={action.checking} onPress={() => { void action.acknowledge(() => router.replace({ pathname: "/contract-telegram/[id]", params: { id, event: `renewal:${id}:${result.version}`, onlyEvent: "1" } })); }} />
          {result.collection?.method === "company_transfer" && (
            <Button size="sm" secondary label="Mở danh sách HĐ cần xuất VAT" loading={action.checking} onPress={() => { void action.acknowledge(() => router.replace({ pathname: "/contracts-workspace/[scope]", params: { scope: "vat" } })); }} />
          )}
          {!result.collected && result.amount > 0 && (
            <Button size="sm" secondary label={`Thu tiền cho kỳ gia hạn #${result.version}`} loading={action.checking} onPress={() => { void action.acknowledge(() => router.replace({ pathname: "/renewal-payment/[id]", params: { id, version: String(result.version) } })); }} />
          )}
          <Button size="sm" secondary label="Mở Sổ quỹ" loading={action.checking} onPress={() => { void action.acknowledge(() => router.replace("/cashbook")); }} />
        </Card>
      </ScrollView>
    </SafeAreaView>;
  }
  if (!data && query.isPending) return <StateView title="Đang tải số liệu gia hạn" loading />;
  if (!data) return <StateView title="Chưa tải được số liệu gia hạn" message={query.error?.message || action.error} retry={() => { void query.refetch(); }} />;
  const changePage = (value: number) => { setPage(value); setItemId(""); setLocalError(""); };
  const accountLabel = confirm?.receipt && data.accounts.find(row => row.method === confirm.receipt!.method && row.id === confirm.receipt!.account_id)?.label;
  const outside = confirm ? Number(confirm.outside_amount ?? 0) : 0;
  const revenueSource = data.revenueSource ?? { selected: STORE_RENEWAL_SOURCE, options: [STORE_RENEWAL_SOURCE] };
  const resolvedSourceName = sourceChoice === ""
    ? revenueSource.selected.name
    : (revenueSource.options.find(opt => String(opt.id) === sourceChoice)?.name ?? revenueSource.selected.name);
  return <SafeAreaView edges={["left", "right", "bottom"]} style={{ flex: 1, backgroundColor: theme.background }}>
    <KeyboardFormScrollView
      ref={scroll}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 20, gap: 18, maxWidth: 760, width: "100%", alignSelf: "center" }}
      refreshControl={
        <RefreshControl
          refreshing={pull.refreshing}
          onRefresh={pull.onRefresh}
          tintColor={theme.primary}
        />
      }
      footer={
        <View style={{ padding: 16, borderTopWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
          <View style={{ maxWidth: 724, width: "100%", alignSelf: "center" }}>
            {action.key ? <Button label={action.busy ? "Đang lưu gia hạn" : "Đối chiếu yêu cầu gia hạn"} loading={action.busy || action.checking} onPress={() => setResolving(true)} /> :
              <Button label={effectivelyCollected ? "Lưu gia hạn và thu tiền" : "Lưu gia hạn"} disabled={locked || query.isError || query.isFetching || !data.available} onPress={review} />}
          </View>
        </View>
      }
    >
        <View style={{ gap: 6 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: "800" }}>{data.code}</Text>
          {backfill&&<Text style={{color:theme.warning,fontSize:13.5,lineHeight:20}}>Nhập bổ sung gia hạn bị quên. Xe đã trả chỉ bổ sung lịch sử và phí, giữ kho hiện tại. Kiểm tra lịch sử để tránh nhập trùng.</Text>}
          {!backfill&&data.status==="bad_debt"&&<Text style={{color:theme.warning,fontSize:13.5,lineHeight:20}}>Hợp đồng nợ xấu đã thu hồi xe. Bổ sung kỳ gia hạn sẽ cộng phí và lịch sử, giữ trạng thái nợ xấu và kho xe hiện tại.</Text>}
          <Text style={{ color: theme.muted, fontSize: 14 }}>Gia hạn #{data.nextVersion} · Tiền thuê còn thiếu {money(data.rentalRemaining)}</Text>
        </View>
        {(data.totalAmount !== null || data.rentalPaid !== null || data.rentalRemaining !== null) && (
          <Card style={{ gap: 4, padding: 14 }}>
            <KeyValueRow
              label="Tiền thuê hợp đồng"
              value={
                data.totalAmount !== null
                  ? `${money(data.totalAmount)} → ${money(data.totalAmount + parsedAmount + parsedExtra)}`
                  : "—"
              }
            />
            <KeyValueRow
              label="Đã thu tiền thuê"
              value={
                data.rentalPaid !== null
                  ? effectivelyCollected
                    ? `${money(data.rentalPaid)} → ${money(data.rentalPaid + parsedAmount + parsedExtra)}`
                    : money(data.rentalPaid)
                  : "—"
              }
            />
            <KeyValueRow
              label="Còn thiếu sau gia hạn (không trừ cọc)"
              value={
                data.rentalRemaining !== null
                  ? money(
                      Math.max(
                        data.rentalRemaining +
                          (effectivelyCollected ? 0 : parsedAmount + parsedExtra),
                        0,
                      ),
                    )
                  : "—"
              }
              valueColor={theme.primary}
              emphasize
            />
            {parsedOutside > 0 && (
              <KeyValueRow
                label="Phí thu thêm (thu ngoài)"
                value={money(parsedOutside)}
              />
            )}
          </Card>
        )}
        <Card style={{ gap: 10 }}>
          <ChoiceField
            label="Nguồn khách ghi nhận doanh số gia hạn"
            value={sourceChoice}
            disabled={locked}
            searchable
            choices={[
              { value: "", label: `Tự động · ${revenueSource.selected.name}` },
              ...revenueSource.options.map(option => ({
                value: String(option.id),
                label: `${option.name}${option.code ? ` · ${option.code}` : ""}`,
              })),
            ]}
            onChange={setSourceChoice}
          />
        </Card>
        {!!(localError || action.error) && <InlineError message={localError || action.error} />}
        {!!action.notice && <Text accessibilityLiveRegion="polite" style={{ color: theme.text, fontSize: 14, lineHeight: 21 }}>{action.notice}</Text>}
        {!!action.key && <Card><Text style={{ color: theme.warning, fontSize: 14, lineHeight: 21 }}>Lần gửi đang chờ đối chiếu. Giữ nguyên nội dung và mã để tránh gia hạn hoặc thu trùng.</Text></Card>}
        {query.isError && <InlineError message="Chưa cập nhật được hợp đồng. Nội dung đang nhập được giữ; tải lại trước khi xác nhận." />}
        {!data.available && <InlineError message={data.blockedReason || "Hợp đồng chưa thể gia hạn."} />}
        <Card style={{ gap: 16 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: "700" }}>1. Xe và hẹn trả mới</Text>
          {data.items.total > 1 && <>
            <FormField label="Tìm xe đang thuê" value={searchDraft} editable={!locked} maxLength={80} onChangeText={setSearchDraft} />
            <Button secondary label="Tìm xe gia hạn" disabled={locked || query.isFetching} onPress={() => { Keyboard.dismiss(); setSearch(searchDraft.trim()); changePage(1); }} />
          </>}
          <ChoiceField label="Xe cần gia hạn" value={item ? String(item.id) : ""} disabled={locked || query.isFetching}
            choices={data.items.rows.map(row => ({ value: String(row.id), label: `${row.license} · ${row.name}` }))}
            onChange={value => { setItemId(value);setUnit("day");setCount("1");setRate(null); setReturnAt(null); setAmount(null); setLocalError(""); }} />
          {data.items.pages > 1 && <View style={{ gap: 8 }}>
            <Text style={{ color: theme.muted, fontSize: 13.5 }}>Trang {data.items.page}/{data.items.pages}</Text>
            <View style={{ flexDirection: "row", gap: 10 }}>
              <Button size="sm" equalWidth secondary label="Trang xe trước" disabled={locked || query.isFetching || data.items.page === 1} onPress={() => changePage(data.items.page - 1)} />
              <Button size="sm" equalWidth secondary label="Trang xe sau" disabled={locked || query.isFetching || data.items.page === data.items.pages} onPress={() => changePage(data.items.page + 1)} />
            </View>
          </View>}
          {item && (() => {
            const overdueMs = !item.completedAt && item.returnAt ? Math.max(0, referenceNow - Date.parse(item.returnAt)) : 0;
            const totalOverdueHours = Math.ceil(overdueMs / 3_600_000);
            const overdueDays = Math.floor(totalOverdueHours / 24);
            const overdueHours = totalOverdueHours % 24;
            return (
              <View style={{ gap: 2, padding: 10, borderRadius: 10, backgroundColor: theme.background, borderWidth: 1, borderColor: theme.border }}>
                {item.startedAt && <KeyValueRow label="Ngày thuê" value={renewalLocalTime(Date.parse(item.startedAt)).replace("T", " ")} />}
                <KeyValueRow label="Hẹn trả hiện tại" value={item.returnAt ? renewalLocalTime(Date.parse(item.returnAt)).replace("T", " ") : "Chưa có"} />
                <KeyValueRow label="Giá ngày" value={money(item.dailyPrice)} />
                {overdueMs > 0 && <KeyValueRow label="Đang quá hạn" value={`${overdueDays} ngày ${overdueHours} giờ`} valueColor={theme.danger} emphasize />}
              </View>
            );
          })()}
          <RentalDateTime label="bắt đầu gia hạn" value={occurredAt} onChange={setOccurredAt} disabled={locked} />
          <Text style={{color:theme.muted,lineHeight:24}}>Hẹn trả mới tính từ hẹn trả hiện tại của xe. Nếu đã nhận tiền, ngày giờ thực thu ghi riêng ở mục 2.</Text>
          <ChoiceField label="Gia hạn theo" value={unit} choices={[{value:"day",label:"Ngày"},{value:"hour",label:"Giờ"}]} disabled={locked||!item} onChange={value=>{setUnit(value as "day"|"hour");setCount("1");setReturnAt(null);setRate(null);setAmount(null);}} />
          <FormField label={unit==="day"?"Số ngày gia hạn":"Số giờ gia hạn"} value={countValue} editable={!locked&&!!item} keyboardType="number-pad" maxLength={3} onChangeText={value=>{setCount(value.replace(/\D/g, ""));setReturnAt(null);}} hint={`Từ 1 đến ${maxCount} ${unit==="day"?"ngày":"giờ"}.`} />
          <FormField label={unit==="day"?"Đơn giá / ngày (VNĐ)":"Đơn giá / giờ (VNĐ)"} value={formatMoneyDigits(rate)} onChangeText={value => { setRate(value.replace(/\D/g, "")); setAmount(null); }} keyboardType="number-pad" maxLength={13} editable={!locked&&!!item} />
          {dailyRateChanged && (
            <CheckboxField
              label={`Lưu ${money(parsedDailyRate)}/ngày làm đơn giá mặc định cho các lần gia hạn sau`}
              checked={saveDailyRate}
              disabled={locked}
              onChange={setSaveDailyRate}
            />
          )}
          <RentalDateTime label="trả mới" value={returnAt} onChange={setReturnAt} disabled={locked || !item} />
          {!item?.completedAt && !!returnAt && Number.isFinite(Date.parse(`${returnAt}:00+07:00`)) && Date.parse(`${returnAt}:00+07:00`) < referenceNow && (
            <View style={{ padding: 10, borderRadius: 8, backgroundColor: theme.warningBackground, borderWidth: 1, borderColor: theme.warning }}>
              <Text style={{ color: theme.warning, fontSize: 13.5, fontWeight: "700", lineHeight: 20 }}>
                Hẹn trả mới ({returnAt.replace("T", " ")}) vẫn đang quá hạn so với thời điểm hiện tại. Kiểm tra số ngày/giờ gia hạn trước khi lưu.
              </Text>
            </View>
          )}
          <FormField label="Chi phí gia hạn (VNĐ)" value={formatMoneyDigits(amount)} onChangeText={value => setAmount(value.replace(/\D/g, ""))} editable={!locked && !!item} keyboardType="number-pad" maxLength={17}
            hint={suggested === null ? "Chưa đủ dữ liệu để gợi ý; nhập đúng thỏa thuận với khách." : `Gợi ý theo ${unit==='day'?'ngày':'giờ'}: ${money(suggested)}. Phí được cộng vào tiền hợp đồng.`} />
          {suggested !== null && /^(0|[1-9]\d{0,12})$/.test(amount) && Number(amount) !== suggested && (
            <Text style={{ color: Number(amount) < suggested ? theme.danger : theme.warning, fontSize: 14.5, lineHeight: 22, fontWeight: Number(amount) < suggested ? "700" : "400" }}>
              {Number(amount) < suggested
                ? `Cảnh báo: Phí gia hạn thấp hơn gợi ý ${money(suggested)} (chênh thiếu ${money(suggested - Number(amount))}). Rà soát thỏa thuận trước khi lưu.`
                : `Phí đang nhập khác gợi ý ${money(suggested)}. Rà soát thời hạn và thỏa thuận trước khi lưu.`}
            </Text>
          )}
          <FormField label="Tên khoản phí" value={extraName} onChangeText={setExtraName} editable={!locked} maxLength={100} />
          <FormField label="Số tiền phí khác (VNĐ)" value={formatMoneyDigits(extraAmount)} onChangeText={value => setExtraAmount(value.replace(/\D/g, ""))} editable={!locked} keyboardType="number-pad" maxLength={17} hint="Tùy chọn, ví dụ phí VAT. Khoản này cộng vào tổng hợp đồng." />
          {parsedExtra > 0 && (
            <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "700" }}>
              Tổng cộng vào hợp đồng kỳ này: {money(parsedAmount + parsedExtra)} (Phí gia hạn {money(parsedAmount)} + {extraName.trim() || "Phí khác"} {money(parsedExtra)})
            </Text>
          )}
          <FormField label="Tên khoản thu ngoài" value={outsideName} onChangeText={setOutsideName} editable={!locked} maxLength={100} />
          <FormField label="Số tiền thu ngoài (VNĐ)" value={formatMoneyDigits(outsideAmount)} onChangeText={value => setOutsideAmount(value.replace(/\D/g, ""))} editable={!locked} keyboardType="number-pad" maxLength={17} hint="Tùy chọn. Không cộng vào tiền thuê hoặc tổng hợp đồng." />
        </Card>
        <Card style={{ gap: 16 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: "700" }}>2. Kiểm tra khoản thu</Text>
          {totalFee === 0 ? (
            <Text style={{ color: theme.muted, fontSize: 15, lineHeight: 22 }}>
              Gia hạn 0đ — không cần lập phiếu thu. Hệ thống sẽ lưu hẹn trả mới và ghi nhận phiên bản #{data.nextVersion}.
            </Text>
          ) : (
            <>
              <View style={{ gap: 8 }}>
                <Text style={{ color: theme.text, fontSize: 14, fontWeight: "700" }}>Trạng thái thu tiền gia hạn</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  <Chip
                    label="Đã thực nhận — ghi phiếu thu ngay"
                    selected={collectionChosen && collected}
                    disabled={locked}
                    onPress={() => { setCollected(true); setCollectionChosen(true); }}
                  />
                  <Chip
                    label="Chưa nhận tiền — ghi công nợ"
                    selected={collectionChosen && !collected}
                    disabled={locked}
                    onPress={() => { setCollected(false); setCollectionChosen(true); setReviewedBill(""); }}
                  />
                </View>
              </View>
              {effectivelyCollected ? <>
                <Text style={{ color: theme.muted, fontSize: 15, lineHeight: 24 }}>Chỉ xác nhận khoản đã thực nhận. Thu một phần sau gia hạn được thực hiện bằng phiếu liên kết phiên bản.</Text>
                <RentalDateTime label="thực thu" value={paidAt} onChange={setPaidAt} disabled={locked} />
                <ChoiceField label="Hình thức thanh toán" value={method} choices={methods} disabled={locked} onChange={value => { setMethod(value as MobileCollectionMethod); setAccount(""); }} />
                <ChoiceField label="Tài khoản nhận" value={effectiveAccount} disabled={locked} searchable choices={data.accounts.filter(row => row.method === method).map(row => ({ value: `${row.method}:${row.id}`, label: row.label }))} onChange={setAccount} />
                {availableAccounts.length === 0 && (
                  <InlineError message={method === "company_transfer" ? "Chưa có tài khoản công ty đang hoạt động. Đổi hình thức hoặc thêm TK công ty trong Sổ quỹ." : "Chưa có tài khoản nhận đúng cơ sở hợp đồng cho hình thức này (Tiền mặt = két; Chuyển khoản = ngân hàng cơ sở)."} />
                )}
                {parsedOutside > 0 && method === "company_transfer" && (
                  <InlineError message="Phí thu thêm (thu ngoài) không ghi vào tài khoản công ty. Chọn tiền mặt hoặc chuyển khoản cá nhân." />
                )}
                <InlineRenewalBill
                  contractId={id}
                  onBusyChange={setUploadingBill}
                  version={data.nextVersion}
                  orderRevision={data.revision}
                  backfill={backfill}
                  disabled={locked}
                  onUploaded={(rev) => {
                    setReviewedBill(`${data.nextVersion}:${rev}`);
                    void bill.refetch();
                  }}
                />
              </> : <>
                <Text style={{ color: theme.muted, fontSize: 15, lineHeight: 24 }}>Lưu ngày hẹn trả và phí thỏa thuận. Khoản chưa nhận không được ghi thành phiếu thu.</Text>
                {parsedOutside > 0 && (
                  <InlineError message={`Khoản thu ngoài (${money(parsedOutside)}) chỉ được ghi phiếu thu khi chọn "Đã thực nhận".`} />
                )}
              </>}
            </>
          )}
          <FormField label={backfill?"Lý do nhập bổ sung":"Ghi chú"} value={note} onChangeText={setNote} editable={!locked} multiline maxLength={2000} />
        </Card>
        <Button secondary label="Gửi Telegram hợp đồng" disabled={action.busy || action.checking} onPress={() => router.push({ pathname: "/contract-telegram/[id]", params: { id } })} />
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Button size="sm" equalWidth secondary label="Ẩn bàn phím" onPress={Keyboard.dismiss} />
          <Button size="sm" equalWidth secondary label="Tải lại số liệu gia hạn" loading={query.isFetching || (effectivelyCollected && bill.isFetching)} disabled={action.busy || action.checking} onPress={() => { setReviewedBill(""); void query.refetch(); if (effectivelyCollected) void bill.refetch(); }} />
        </View>
        {data.nextVersion >= 2 && data.available && <InlineRecordMedia
          target={{ entity: 'contracts', id: Number(id), kind: 'renewal', referenceId: data.nextVersion }}
          title="Ảnh và video xe trong lần gia hạn"
          description="Thêm ảnh tình trạng xe, video và bill bổ sung cho kỳ này."
          slotFilter={slot => slot.slot !== `renewal-${data.nextVersion}-document-1`}
          defaultCollapsed
          disabled={locked}
          onBusyChange={setUploadingEvidence}
        />}
      </KeyboardFormScrollView>
    {confirm && <ConfirmEdit title="Xác nhận gia hạn?" message={`${(confirm.occurred_at ?? confirm.effective_at) ? `Giao dịch gia hạn thực tế ${(confirm.occurred_at ?? confirm.effective_at)?.replace("T"," ")}. ` : ""}${data.code} · ${item?.license || ""} · phiên bản #${confirm.expected_version}. Nguồn khách ghi nhận doanh số: ${resolvedSourceName}. Hẹn trả mới ${confirm.return_at.replace("T", " ")}. Phí gia hạn ${money(Number(confirm.amount))}${parsedExtra > 0 ? ` (gồm ${extraName.trim() || "phí khác"} ${money(parsedExtra)})` : ""}; tổng hợp đồng sau lưu ${money(data.totalAmount===null?null:data.totalAmount + Number(confirm.amount))}.${outside ? ` Phí thu ngoài ${money(outside)} (${confirm.outside_name}), không cộng tổng hợp đồng.` : ""}${confirm.receipt ? ` Đã thực nhận ${money(Number(confirm.amount) + outside)} · ${accountLabel || ""} · ${confirm.receipt.paid_at.replace("T", " ")}. Bill đã rà soát cho đúng phiên bản.` : " Chưa thu tiền; lưu phí thỏa thuận và hẹn trả, không tạo phiếu thu."}${confirm.expected_amount !== undefined && confirm.expected_amount !== confirm.amount ? ` Phí khác gợi ý ${money(Number(confirm.expected_amount))}; xác nhận đúng thỏa thuận.` : ""}`}
      confirmLabel="Xác nhận lưu gia hạn" onCancel={() => setConfirm(null)} onConfirm={() => { const input = confirm; setConfirm(null); if (!uploadingBill && !uploadingEvidence) void action.submit(input); }} />}
    {resolving && <ConfirmEdit title="Đối chiếu yêu cầu gia hạn?" message="Nếu đã ghi, ứng dụng trả lại đúng phiên bản và phiếu thu đã lưu. Nếu chưa ghi, máy chủ khóa mã cũ trước khi cho rà soát lại. Gia hạn hoặc khoản tiền đã ghi không bị hủy."
      confirmLabel="Đối chiếu gia hạn với máy chủ" onCancel={() => setResolving(false)} onConfirm={() => { setResolving(false); void action.resolve(); }} />}
    {action.exit && <ConfirmEdit title={action.busy ? "Đang lưu gia hạn" : "Rời bước gia hạn?"} busy={action.busy} message={action.busy ? "Chờ máy chủ xác nhận kết quả." : "Nội dung chưa gửi sẽ mất. Mã yêu cầu đã gửi được giữ trên thiết bị để đối chiếu khi mở lại."}
      confirmLabel="Rời bước gia hạn" onCancel={action.dismissExit} onConfirm={action.leave} />}
  </SafeAreaView>;
}
