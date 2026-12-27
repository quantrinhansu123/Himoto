import { useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, ScrollView, Text, View } from "react-native";
import { Stack, router } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { SafeAreaView } from "react-native-safe-area-context";
import type { MobileSwapInput, MobileSwapVehicle } from "../../../shared/mobile-swaps";
import { formatDateTime } from "../../../shared/vietnam-format-date";
import { useSession } from "@/providers/session";
import { activeWork } from "@/lib/active-work";
import { useSwapWrite } from "@/hooks/use-swap-write";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { money, useTheme } from "@/theme";
import { Button, Card, InlineError, StateView } from "./ui";
import { ChoiceField, FormField } from "./form-fields";
import { ConfirmEdit } from "./editor-sheet";
import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";

export function SwapEditor({ id }: { id: string }) {
  const { session, api } = useSession();
  if (!api || !session || !/^[1-9]\d{0,14}$/.test(id) ||
      !["contracts.read", "contracts.return", "vehicles.read"].every(grant => session.user.permissions.includes(grant))) {
    return <StateView title="Không mở được đổi xe" message="Tài khoản cần quyền xem hợp đồng, trả/đổi xe và xem đội xe." />;
  }
  return <SwapForm key={[api.origin,session.token,session.user.storeId,session.user.allStores,session.user.permissions.join(","),id].join(":")} id={id} />;
}

function SwapForm({ id }: { id: string }) {
  const { api, session } = useSession();
  const theme = useTheme();
  const [itemId, setItemId] = useState("");
  const [vehicle, setVehicle] = useState<MobileSwapVehicle | null>(null);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [resolving, setResolving] = useState(false);
  const blur = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const request = useRef<AbortController | null>(null);
  const action = useSwapWrite(id, Boolean(vehicle || itemId), submitting);
  useEffect(() => {
    if (!vehicle && !itemId && !submitting) return;
    return activeWork.enterDirtyForm();
  }, [vehicle, itemId, submitting]);
  const term = useDebouncedValue(search.trim(), 250);
  const scope = [api?.origin, session?.user.id, session?.user.storeId, session?.user.allStores, id];

  const query = useQuery({
    queryKey: ["swap-preparation", ...scope, "editor"],
    enabled: action.checked && !action.key,
    retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: async ({ signal }) => {
      const first = await api!.swapPreparation(id, 1, signal);
      const rows = first.items.rows.filter(row => !row.completedAt);
      for (let page = 2; first.available && page <= first.items.pages; page++) {
        const next = await api!.swapPreparation(id, page, signal);
        if (next.revision !== first.revision || next.items.total !== first.items.total) throw Error("Hợp đồng vừa thay đổi. Làm mới rồi chọn lại xe.");
        rows.push(...next.items.rows.filter(row => !row.completedAt));
      }
      return { ...first, items: { ...first.items, rows } };
    },
  });
  const data = query.data;
  const lines = data?.items.rows ?? [];
  const selected = lines.length === 1 ? lines[0] : lines.find(row => String(row.id) === itemId);
  const canChoose = Boolean(data?.available && selected?.available);
  const candidates = useQuery({
    queryKey: ["swap-candidates", ...scope, data?.revision, selected?.id, selected?.revision, term, "editor"],
    enabled: action.checked && !action.key && canChoose,
    retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: async ({ signal }) => {
      const items: MobileSwapVehicle[] = [];
      let hasMore = false;
      for (let page = 1; page <= 3; page++) {
        const result = await api!.swapCandidates(id, data!.revision, selected!.id, selected!.revision, term, page, signal);
        items.push(...result.rows);
        hasMore = result.hasMore;
        if (!hasMore || items.length >= 60) break;
      }
      return { rows: items.slice(0, 60), hasMore: hasMore || items.length > 60 };
    },
  });
  const locked = submitting || action.busy || !action.checked || Boolean(action.key);
  const searching = candidates.isFetching || term !== search.trim();
  const stockLabel = data?.ownership ? "kho Thuê sở hữu" : data?.storeName || candidates.data?.rows[0]?.storeName || "cơ sở của hợp đồng";
  const canSubmit = canChoose && !!vehicle && !locked && !query.isError && !query.isFetching && !candidates.isError && !searching;

  useEffect(() => () => { request.current?.abort(); clearTimeout(blur.current); }, []);

  function changeSource(value: string) {
    setItemId(value);
    setVehicle(null);
    setSearch("");
    setOpen(false);
    setError("");
  }
  async function refresh() {
    setVehicle(null);
    setSearch("");
    setOpen(false);
    setError("");
    const refreshed = await query.refetch();
    if (refreshed.isSuccess && canChoose && !term && refreshed.data.revision === data?.revision) await candidates.refetch();
  }
  async function submit() {
    if (!data || !selected || !vehicle || !canSubmit || request.current) return;
    Keyboard.dismiss();
    setOpen(false);
    setError("");
    setSubmitting(true);
    const controller = new AbortController();
    request.current = controller;
    const body: MobileSwapInput = { revision:data.revision, item_id:selected.id, item_revision:selected.revision, vehicle_id:vehicle.id, vehicle_revision:vehicle.revision };
    try {
      await api!.swapPreview(id,body,controller.signal);
      if (!controller.signal.aborted) await action.submit(body);
    } catch (cause) {
      if (!controller.signal.aborted) setError((cause as Error).message);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSubmitting(false);
    }
  }

  const muted = { color: theme.muted, fontSize: 13, lineHeight: 19 };
  const footer = <View style={{ flexDirection:"row", justifyContent:"flex-end", flexWrap:"wrap", gap:8, padding:12, backgroundColor:theme.surface, borderTopWidth:1,borderColor:theme.border }}>
    <Button size="sm" secondary label="Hủy" disabled={locked} onPress={() => router.back()} />
    {canChoose && <Button size="sm" label="Đổi xe trong hợp đồng" loading={submitting} disabled={!canSubmit} onPress={() => void submit()} />}
  </View>;
  return <SafeAreaView edges={["left","right","bottom"]} style={{ flex:1, backgroundColor:theme.background }}>
    <Stack.Screen options={{ title: data ? `Đổi xe · ${data.code}` : "Đổi xe" }} />
    <KeyboardFormScrollView footer={action.checked && !action.key ? footer : undefined}
      contentContainerStyle={{ padding:16, gap:12, maxWidth:760, width:"100%", alignSelf:"center" }}>
      {!!(error || action.error) && <InlineError message={error || action.error} />}
      {!!action.notice && <Text accessibilityLiveRegion="polite" style={muted}>{action.notice}</Text>}
      {action.key ? <Card style={{ gap:12 }}>
        <Text style={{ color:theme.text,fontWeight:"700" }}>Đổi xe đang chờ đối chiếu</Text>
        <Button label="Đối chiếu đổi xe với máy chủ" loading={action.busy} onPress={() => setResolving(true)} />
        <Button label="Mở phiếu đổi xe" secondary disabled={action.busy} onPress={() => action.openReceipt()} />
      </Card> : !action.checked ? <StateView title="Kiểm tra thao tác đổi xe trên thiết bị" loading={action.checking}
        retry={action.checking ? undefined : () => void action.checkPending()} /> : <>
        <Text style={muted}>Thao tác trực tiếp trên hợp đồng đã chọn</Text>
        {query.isPending && <Text style={muted}>Đang tải xe của hợp đồng…</Text>}
        {query.isError && <><InlineError message={query.error.message} />
          <Button size="sm" secondary label="Làm mới xe thay thế" disabled={query.isFetching} onPress={() => void refresh()} /></>}
        {data?.blockedReason && <InlineError message={data.blockedReason} />}
        {data?.available && lines.length > 1 && <ChoiceField label="Xe trong hợp đồng" mode="modal" value={itemId}
          choices={[{value:"",label:"Chọn xe cần đổi"},...lines.filter(row=>row.available).map(row => ({value:String(row.id),label:`${row.name} · ${row.license}`}))]}
          disabled={locked || query.isFetching} onChange={changeSource} />}
        {canChoose && selected && <>
          <FormField label={`Xe thay thế · ${stockLabel}`} placeholder={`Gõ biển số hoặc tên xe tại ${stockLabel}`}
            value={open ? search : vehicle ? `${vehicle.name} · ${vehicle.license}` : search}
            editable={!locked && !query.isError} maxLength={120} returnKeyType="search"
            onFocus={() => { clearTimeout(blur.current); setOpen(true); }}
            onBlur={() => { blur.current=setTimeout(() => setOpen(false),180); }}
            onChangeText={value => { setSearch(value); setVehicle(null); setOpen(true); setError(""); }} />
          {open && !searching && !candidates.isError && !!candidates.data?.rows.length && (
            <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight:280,borderWidth:1,borderColor:theme.border,borderRadius:8,backgroundColor:theme.surface }}>
              {candidates.data.rows.map(row => <Pressable key={row.id} accessibilityRole="button" accessibilityLabel={`Chọn xe thay thế ${row.license}`}
                disabled={locked} onPress={() => {
                  clearTimeout(blur.current);
                  setVehicle(row);
                  setOpen(false);
                  setError("");
                  Keyboard.dismiss();
                }} style={{ padding:10,gap:3,borderBottomWidth:1,borderColor:theme.border }}>
                <Text style={{color:theme.text,fontWeight:"700"}}>{row.name} · {row.license}</Text>
                <Text style={muted}>{[row.storeName,row.brand,row.dailyPrice == null ? "Chưa có đơn giá" : `${money(row.dailyPrice)}/ngày`].filter(Boolean).join(" · ")}</Text>
                <Text style={{color:row.draftHolds?.length ? theme.warning : theme.success}}>{row.draftHolds?.length ? `Đang trong hợp đồng nháp · ${row.draftHolds.map(h => h.code).join(", ")}` : "Lưu kho"}</Text>
              </Pressable>)}
              {candidates.data.hasMore && <Text style={[muted,{padding:10}]}>Gõ thêm để thu hẹp danh sách xe.</Text>}
            </ScrollView>
          )}
          {!!vehicle?.draftHolds?.length && <Text style={{color:theme.warning}}>Cảnh báo: Đang trong hợp đồng nháp · {vehicle.draftHolds.map(hold => hold.code).join(", ")}</Text>}
          <View style={{alignItems:"flex-start"}}>
            <Button size="sm" secondary label="Làm mới xe thay thế" disabled={locked || query.isFetching || candidates.isFetching} onPress={() => void refresh()} />
          </View>
          {searching && <Text style={muted}>Đang tải xe Lưu kho tại {stockLabel}…</Text>}
          {candidates.isError && <InlineError message={`${candidates.error.message} Bấm Làm mới xe thay thế để thử lại.`} />}
          <Text style={muted}>Gõ tên xe hoặc biển số để tìm nhanh. Xe cũ về Lưu kho, xe mới sang Đang thuê; phần xe trên hợp đồng (tên, biển số…) đổi theo xe mới. Khách hàng, thời hạn và giá thuê giữ nguyên. Hạn trả hiện tại: {formatDateTime(selected.returnAt)}. Sau khi đổi có thể chọn nhiều ảnh và bổ sung sau.</Text>
          <Text style={muted}>Xe được chọn trong hợp đồng nháp vẫn hiện kèm cảnh báo giữ chỗ. Kiểm tra nháp liên quan trước khi đổi; hệ thống kiểm tra lại xe Lưu kho và hợp đồng thực tế khi lưu.</Text>
          {!searching && candidates.data?.rows.length === 0 && <Text style={muted}>{term ? "Không có xe phù hợp khớp từ khóa." : `Không có xe Lưu kho phù hợp tại ${stockLabel} hoặc xe còn hợp đồng giữ chỗ.`}</Text>}
        </>}
      </>}
    </KeyboardFormScrollView>
    {resolving && <ConfirmEdit title="Đối chiếu đổi xe?" message="Nếu đã ghi, mở phiếu gốc để kiểm tra. Nếu chưa ghi, máy chủ khóa mã cũ và chặn yêu cầu đến muộn."
      confirmLabel="Đối chiếu với máy chủ" onCancel={() => setResolving(false)} onConfirm={() => { setResolving(false); void action.resolve(); }} />}
    {action.exit && <ConfirmEdit title={locked ? "Đang ghi đổi xe" : "Rời bước đổi xe?"}
      busy={submitting || action.busy} message={submitting || action.busy ? "Chờ máy chủ xác nhận kết quả." : "Lựa chọn chưa gửi sẽ mất. Mã yêu cầu đã gửi vẫn được giữ để đối chiếu."}
      confirmLabel="Rời bước đổi xe" onCancel={action.dismissExit} onConfirm={() => { if (!submitting) action.leave(); }} />}
  </SafeAreaView>;
}
