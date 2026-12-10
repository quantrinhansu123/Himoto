import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import { useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, Text, View, type ScrollViewInstance } from "react-native";
import { router } from "expo-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { SafeAreaView } from "react-native-safe-area-context";
import type {
  MobileSwapInput,
  MobileSwapLine,
  MobileSwapPreparation,
  MobileSwapVehicle,
} from "../../../shared/mobile-swaps";
import { useSession } from "@/providers/session";
import { useSwapWrite } from "@/hooks/use-swap-write";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { dateTime, useTheme } from "@/theme";
import { Button, Card, InlineError, KeyValueRow, StateView } from "./ui";
import { FormField } from "./form-fields";
import { ConfirmEdit } from "./editor-sheet";
import { CollapsibleList } from "./collapsible-list";

export function SwapEditor({ id }: { id: string }) {
  const { session, api } = useSession();
  if (
    !api ||
    !session ||
    !/^[1-9]\d{0,14}$/.test(id) ||
    !session.user.permissions.includes("contracts.read") ||
    !session.user.permissions.includes("contracts.return") ||
    !session.user.permissions.includes("vehicles.read")
  ) {
    return (
      <StateView
        title="Không mở được đổi xe"
        message="Tài khoản cần quyền xem hợp đồng, trả/đổi xe và xem đội xe."
      />
    );
  }
  return (
    <SwapForm
      key={[
        api.origin,
        session.token,
        session.user.storeId,
        session.user.allStores,
        session.user.permissions.join(","),
        id,
      ].join(":")}
      id={id}
    />
  );
}

function SwapForm({ id }: { id: string }) {
  const { api, session } = useSession();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const scroll = useRef<ScrollViewInstance>(null);

  const [page, setPage] = useState(1);
  const [candidatePage, setCandidatePage] = useState(1);
  const [selection, setSelection] = useState<{
    order: MobileSwapPreparation;
    item: MobileSwapLine;
  } | null>(null);
  const [vehicle, setVehicle] = useState<MobileSwapVehicle | null>(null);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search.trim(), 250);
  const [rentalOpen, setRentalOpen] = useState(true);
  const [stockOpen, setStockOpen] = useState(true);
  const autoPicked = useRef(false);
  const [autoPickedItemId, setAutoPickedItemId] = useState<number | null>(null);
  const [selectionTouched, setSelectionTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [resolving, setResolving] = useState(false);

  const alive = useRef(true);
  const running = useRef(false);
  const abort = useRef<AbortController | null>(null);

  const action = useSwapWrite(
    id,
    !!vehicle || (!!selection && (selectionTouched || selection.item.id !== autoPickedItemId)),
  );

  const query = useQuery({
    queryKey: [
      "swap-preparation",
      session?.user.id,
      session?.user.storeId,
      session?.user.allStores,
      id,
      page,
    ],
    queryFn: ({ signal }) => api!.swapPreparation(id, page, signal),
    enabled: action.checked && !action.key,
    placeholderData: keepPreviousData,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const candidates = useQuery({
    queryKey: [
      "swap-candidates",
      session?.user.id,
      session?.user.storeId,
      session?.user.allStores,
      id,
      selection?.order.revision,
      selection?.item.id,
      selection?.item.revision,
      debouncedSearch,
      candidatePage,
    ],
    queryFn: ({ signal }) =>
      api!.swapCandidates(
        id,
        selection!.order.revision,
        selection!.item.id,
        selection!.item.revision,
        debouncedSearch,
        candidatePage,
        signal,
      ),
    enabled: action.checked && !action.key && !!selection,
    placeholderData: keepPreviousData,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const locked = submitting || action.busy || !action.checked || !!action.key;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abort.current?.abort();
    };
  }, []);

  useEffect(() => {
    const d = query.data;
    if (!d || autoPicked.current || selection) return;
    const avail = d.items.rows.filter((r) => r.available);
    if (d.items.total === 1 && avail.length === 1) {
      autoPicked.current = true;
      const timer = setTimeout(() => {
        setAutoPickedItemId(avail[0].id);
        setSelection((prev) => prev ?? { order: d, item: avail[0] });
        setRentalOpen(false);
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [query.data, selection]);

  const top = () => {
    Keyboard.dismiss();
    scroll.current?.scrollTo({ y: 0, animated: !reduced });
  };

  async function handleSubmit() {
    if (!api || !selection || !vehicle || locked || running.current) return;
    if (vehicle.id === selection.item.vehicleId) {
      setError("Chọn xe thay thế khác xe đang thuê.");
      return;
    }
    running.current = true;
    setSubmitting(true);
    setError("");
    Keyboard.dismiss();
    abort.current = new AbortController();
    const body: MobileSwapInput = {
      revision: selection.order.revision,
      item_id: selection.item.id,
      item_revision: selection.item.revision,
      vehicle_id: vehicle.id,
      vehicle_revision: vehicle.revision,
    };
    try {
      await api.swapPreview(id, body, abort.current.signal);
      if (!alive.current) return;
      await action.submit(body);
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

  function reset() {
    setSelection(null);
    setSelectionTouched(false);
    setAutoPickedItemId(null);
    autoPicked.current = false;
    setVehicle(null);
    setSearch("");
    setRentalOpen(true);
    setStockOpen(true);
    setCandidatePage(1);
    setPage(1);
    setError("");
    top();
    void query.refetch();
  }

  const overlays = (
    <>
      {resolving && (
        <ConfirmEdit
          title="Đối chiếu đổi xe?"
          message="Nếu đã ghi, mở phiếu gốc để kiểm tra. Nếu chưa ghi, máy chủ khóa mã cũ và chặn yêu cầu đến muộn."
          confirmLabel="Đối chiếu với máy chủ"
          onCancel={() => setResolving(false)}
          onConfirm={() => {
            setResolving(false);
            void action.resolve().then((cancelled) => {
              if (cancelled && alive.current) {
                setError("");
                top();
              }
            });
          }}
        />
      )}
      {action.exit && (
        <ConfirmEdit
          title={action.busy ? "Đang ghi đổi xe" : "Rời bước đổi xe?"}
          busy={action.busy}
          message={
            action.busy
              ? "Chờ máy chủ xác nhận kết quả."
              : "Lựa chọn chưa gửi sẽ mất. Mã yêu cầu đã gửi vẫn được giữ để đối chiếu."
          }
          confirmLabel="Rời bước đổi xe"
          onCancel={action.dismissExit}
          onConfirm={action.leave}
        />
      )}
    </>
  );

  const frame = (children: React.ReactNode) => (
    <SafeAreaView edges={["left", "right", "bottom"]} style={{ flex: 1, backgroundColor: theme.background }}>
      <KeyboardFormScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ padding: 16, paddingBottom: 36, gap: 14, maxWidth: 760, width: "100%", alignSelf: "center" }}
      >
        {children}
      </KeyboardFormScrollView>
      {overlays}
    </SafeAreaView>
  );

  if (action.key) {
    return frame(
      <Card style={{ gap: 14 }}>
        <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: "800" }}>
          Đổi xe đang chờ đối chiếu
        </Text>
        <Text style={{ color: theme.muted, fontSize: 14, lineHeight: 21 }}>
          Kiểm tra phiếu gốc trước khi đổi xe thêm. Lựa chọn đang nhập được giữ trong màn hình này.
        </Text>
        {!!action.error && <InlineError message={action.error} />}
        <Button label="Đối chiếu đổi xe với máy chủ" loading={action.busy} onPress={() => setResolving(true)} />
        <Button label="Mở phiếu đổi xe" secondary disabled={action.busy} onPress={action.openReceipt} />
      </Card>,
    );
  }

  if (!action.checked) {
    return frame(
      <Card style={{ gap: 14 }}>
        <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: "700" }}>
          Kiểm tra thao tác trên thiết bị
        </Text>
        {!!action.error && <InlineError message={action.error} />}
        <Button
          label="Đọc lại thao tác đổi xe"
          loading={action.checking}
          onPress={() => {
            void action.checkPending();
          }}
        />
        <Button label="Mở Tài khoản để đối chiếu" secondary disabled={action.checking} onPress={action.openAccount} />
      </Card>,
    );
  }

  const data = query.data;
  const singleVehicle = data && data.items.total === 1 && selection?.item.id === autoPickedItemId;

  return frame(
    <>
      <Card style={{ gap: 6 }}>
        <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: "800" }}>
          Đổi xe · {selection?.order.code || data?.code || `#${id}`}
        </Text>
        <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
          {selection?.order.ownership || data?.ownership ? "Thuê sở hữu" : "Thuê xe"} · Giữ nguyên kỳ thuê, giá và tiền cọc.
        </Text>
      </Card>

      {!!(error || action.error) && <InlineError message={error || action.error} />}
      {!!action.notice && (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.text, fontSize: 14, lineHeight: 21 }}>
          {action.notice}
        </Text>
      )}
      {query.isPending && <Text style={{ color: theme.muted }}>Đang tải hợp đồng…</Text>}
      {query.isError && <InlineError message={(query.error as Error).message} />}
      {data?.blockedReason && <InlineError message={data.blockedReason} />}

      {singleVehicle && selection ? (
        <Card style={{ gap: 4 }}>
          <KeyValueRow label="Xe đang thuê" value={selection.item.license || selection.item.name} emphasize />
          {!!selection.item.returnAt && <KeyValueRow label="Hạn trả" value={dateTime(selection.item.returnAt)} />}
        </Card>
      ) : (
        data && (
          <Card style={{ gap: 12 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16.5, fontWeight: "700" }}>
              Xe đang thuê cần đổi
            </Text>
            {selection && (
              <KeyValueRow label="Đã chọn" value={selection.item.license || selection.item.name} emphasize />
            )}
            <CollapsibleList
              title="Danh sách xe đang thuê"
              count={data.items.total}
              summary={`${data.items.total} xe · Trang ${data.items.page}/${data.items.pages}`}
              expanded={rentalOpen}
              onExpandedChange={setRentalOpen}
            >
              {data.items.rows.map((row) => (
                <Pressable
                  key={row.id}
                  accessibilityRole="radio"
                  accessibilityLabel={"Chọn đổi xe " + (row.license || row.name || "#" + row.vehicleId)}
                  accessibilityState={{ checked: selection?.item.id === row.id, disabled: locked || query.isFetching || !row.available }}
                  disabled={locked || query.isFetching || !row.available}
                  onPress={() => {
                    setSelectionTouched(true);
                    setSelection({ order: data, item: row });
                    setVehicle(null);
                    setRentalOpen(false);
                    setStockOpen(true);
                    setCandidatePage(1);
                    setError("");
                  }}
                  style={{
                    minHeight: 60,
                    gap: 4,
                    padding: 13,
                    borderRadius: 12,
                    borderWidth: selection?.item.id === row.id ? 2 : 1,
                    borderColor: selection?.item.id === row.id ? theme.primary : theme.border,
                    backgroundColor: selection?.item.id === row.id ? theme.tint : theme.surface,
                    opacity: row.available ? 1 : 0.65,
                  }}
                >
                  <Text style={{ color: theme.text, fontSize: 15.5, fontWeight: "700" }}>
                    {row.license || `Xe #${row.vehicleId}`}
                  </Text>
                  <Text style={{ color: theme.muted, fontSize: 13.5 }}>{row.name}</Text>
                  {!!row.returnAt && (
                    <Text style={{ color: theme.muted, fontSize: 13 }}>Hạn trả: {dateTime(row.returnAt)}</Text>
                  )}
                  {!!row.blockedReason && (
                    <Text style={{ color: theme.warning, fontSize: 13 }}>{row.blockedReason}</Text>
                  )}
                </Pressable>
              ))}
            </CollapsibleList>
            {data.items.pages > 1 && (
              <View style={{ flexDirection: "row", gap: 10 }}>
                <Button
                  size="sm"
                  equalWidth
                  label="Trang trước"
                  secondary
                  disabled={locked || query.isFetching || page === 1}
                  onPress={() => setPage((p) => p - 1)}
                />
                <Button
                  size="sm"
                  equalWidth
                  label="Trang tiếp"
                  secondary
                  disabled={locked || query.isFetching || page >= data.items.pages}
                  onPress={() => setPage((p) => p + 1)}
                />
              </View>
            )}
          </Card>
        )
      )}

      {selection && (
        <Card style={{ gap: 12 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16.5, fontWeight: "700" }}>
            Chọn xe thay thế
          </Text>
          <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
            {selection.order.ownership
              ? "Chỉ chọn xe đã nhận vào kho Thuê sở hữu."
              : "Chỉ chọn xe đang Lưu kho tại cơ sở nguồn hợp đồng."}
          </Text>
          <FormField
            label="Tìm biển số hoặc tên xe"
            placeholder="Gõ biển số để lọc ngay…"
            value={search}
            onChangeText={(next) => {
              setSearch(next);
              setCandidatePage(1);
              setStockOpen(true);
            }}
            maxLength={120}
            editable={!locked}
            returnKeyType="search"
          />

          {vehicle && (
            <View
              style={{
                padding: 12,
                borderRadius: 10,
                backgroundColor: theme.tint,
                borderWidth: 1,
                borderColor: theme.primary,
                gap: 4,
              }}
            >
              <KeyValueRow label="Xe thay thế đã chọn" value={vehicle.license || vehicle.name} emphasize />
              <KeyValueRow
                label="Thông số & kho"
                value={[vehicle.name, vehicle.color, vehicle.storeName].filter(Boolean).join(" · ")}
              />
              {!!vehicle.draftHolds?.length && (
                <Text style={{ color: theme.warning, fontSize: 12.5, lineHeight: 18 }}>
                  Đang giữ trong HĐ nháp: {vehicle.draftHolds.map((h) => h.code).join(", ")}.
                </Text>
              )}
            </View>
          )}

          {candidates.isError && <InlineError message={(candidates.error as Error).message} />}
          {candidates.isFetching && <Text style={{ color: theme.muted, fontSize: 13 }}>Đang lọc xe trong kho…</Text>}
          {!candidates.isFetching && !candidates.isError && candidates.data?.rows.length === 0 && (
            <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
              Không có xe Lưu kho phù hợp. Kiểm tra từ khóa hoặc hoàn tất điều chuyển/nhận kho trước.
            </Text>
          )}
          {candidates.data && candidates.data.rows.length > 0 && (
            <CollapsibleList
              title="Danh sách xe lưu kho"
              count={candidates.data.rows.length}
              summary={`${candidates.data.rows.length} xe · Trang ${candidatePage}`}
              collapse={candidates.data.rows.length > 4 || candidatePage > 1 || candidates.data.hasMore}
              expanded={stockOpen}
              onExpandedChange={setStockOpen}
            >
              {candidates.data.rows.map((row) => (
                <Pressable
                  key={row.id}
                  accessibilityRole="radio"
                  accessibilityLabel={"Chọn xe thay thế " + (row.license || row.name || "#" + row.id)}
                  accessibilityState={{
                    checked: vehicle?.id === row.id,
                    disabled: locked || candidates.isFetching || row.id === selection.item.vehicleId,
                  }}
                  disabled={locked || candidates.isFetching || row.id === selection.item.vehicleId}
                  onPress={() => {
                    setVehicle(row);
                    setStockOpen(false);
                    setError("");
                  }}
                  style={{
                    minHeight: 60,
                    gap: 4,
                    padding: 13,
                    borderRadius: 12,
                    borderWidth: vehicle?.id === row.id ? 2 : 1,
                    borderColor: vehicle?.id === row.id ? theme.primary : theme.border,
                    backgroundColor: vehicle?.id === row.id ? theme.tint : theme.surface,
                  }}
                >
                  <Text style={{ color: theme.text, fontSize: 15.5, fontWeight: "700" }}>
                    {row.license || `Xe #${row.id}`}
                  </Text>
                  <Text style={{ color: theme.muted, fontSize: 13.5 }}>
                    {[row.name, row.color, row.year].filter(Boolean).join(" · ")}
                  </Text>
                  <Text style={{ color: theme.text, fontSize: 13 }}>Kho: {row.storeName || `#${row.storeId}`}</Text>
                  {!!row.draftHolds?.length && (
                    <Text style={{ color: theme.warning, fontSize: 12.5, lineHeight: 18 }}>
                      Đang giữ trong HĐ nháp:{" "}
                      {row.draftHolds.map((hold) => [hold.code, hold.customer].filter(Boolean).join(" · ")).join("; ")}
                    </Text>
                  )}
                </Pressable>
              ))}
            </CollapsibleList>
          )}
          {(candidatePage > 1 || candidates.data?.hasMore) && (
            <View style={{ flexDirection: "row", gap: 10 }}>
              <Button
                size="sm"
                equalWidth
                label="Trang kho trước"
                secondary
                disabled={locked || candidates.isFetching || candidatePage === 1}
                onPress={() => setCandidatePage((p) => p - 1)}
              />
              <Button
                size="sm"
                equalWidth
                label="Trang kho tiếp"
                secondary
                disabled={locked || candidates.isFetching || !candidates.data?.hasMore}
                onPress={() => setCandidatePage((p) => p + 1)}
              />
            </View>
          )}
        </Card>
      )}

      <Button
        label="Đổi xe trong hợp đồng"
        loading={submitting || action.busy}
        disabled={locked || !selection || !vehicle || candidates.isError}
        onPress={() => {
          void handleSubmit();
        }}
      />

      <View style={{ flexDirection: "row", gap: 10 }}>
        <Button
          size="sm"
          equalWidth
          secondary
          label="Tải lại"
          loading={query.isFetching || candidates.isFetching}
          disabled={locked}
          onPress={reset}
        />
        <Button
          size="sm"
          equalWidth
          secondary
          label="Gửi Telegram HĐ"
          disabled={action.busy}
          onPress={() => router.push({ pathname: "/contract-telegram/[id]", params: { id } })}
        />
      </View>
    </>,
  );
}
