import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import { CollapsibleList } from "./collapsible-list";
import { useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, Text, View, type ScrollViewInstance } from "react-native";
import { router } from "expo-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { SafeAreaView } from "react-native-safe-area-context";
import type {
  MobileRecoveryInput,
  MobileRecoveryItem,
  MobileRecoveryPreparation,
} from "../../../shared/mobile-bad-debt-recovery";
import { useSession } from "@/providers/session";
import { useRecoveryWrite } from "@/hooks/use-recovery-write";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { recoveryFormInput } from "@/lib/recovery-form";
import { returnLocalTime } from "@/lib/return-form";
import { dateTime, useTheme } from "@/theme";
import { Button, Card, InlineError, KeyValueRow, StateView } from "./ui";
import { FormField } from "./form-fields";
import { RentalDateTime } from "./rental-date-time";
import { ConfirmEdit } from "./editor-sheet";

export function BadDebtRecoveryEditor({ id }: { id: string }) {
  const { api, session } = useSession();
  if (
    !api ||
    !session ||
    !/^[1-9]\d{0,14}$/.test(id) ||
    !session.user.permissions.includes("contracts.read") ||
    !session.user.permissions.includes("contracts.return")
  ) {
    return (
      <StateView
        title="Không mở được thu hồi xe"
        message="Tài khoản cần quyền xem hợp đồng và trả/thu hồi xe."
      />
    );
  }
  return (
    <RecoveryForm
      key={[
        api.origin,
        session.token,
        session.user.storeId,
        session.user.allStores,
        session.user.permissions.join(","),
        id,
      ].join("|")}
      id={id}
    />
  );
}

function RecoveryForm({ id }: { id: string }) {
  const { api, session } = useSession();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const scroll = useRef<ScrollViewInstance>(null);

  const [page, setPage] = useState(1);
  const [selection, setSelection] = useState<{
    order: MobileRecoveryPreparation;
    item: MobileRecoveryItem;
  } | null>(null);
  const [recoveredAt, setRecoveredAt] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [resolve, setResolve] = useState(false);

  const alive = useRef(true);
  const running = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const autoPicked = useRef(false);
  const [autoPickedItemId, setAutoPickedItemId] = useState<number | null>(null);
  const [selectionTouched, setSelectionTouched] = useState(false);

  const action = useRecoveryWrite(
    id,
    !!note ||
      !!recoveredAt ||
      (!!selection && (selectionTouched || selection.item.id !== autoPickedItemId)),
  );

  const query = useQuery({
    queryKey: [
      "recovery-preparation",
      session?.user.id,
      session?.user.storeId,
      session?.user.allStores,
      id,
      page,
    ],
    queryFn: ({ signal }) => api!.recoveryPreparation(id, page, signal),
    enabled: action.checked && !action.key,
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
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [query.data, selection]);

  const top = () => {
    Keyboard.dismiss();
    scroll.current?.scrollTo({ y: 0, animated: !reduced });
  };

  async function handleSubmit() {
    if (!api || !selection || locked || running.current) return;
    setError("");
    Keyboard.dismiss();
    let body: MobileRecoveryInput;
    try {
      body = recoveryFormInput(selection.order, selection.item, recoveredAt, note);
    } catch (cause) {
      setError((cause as Error).message);
      top();
      return;
    }
    running.current = true;
    setSubmitting(true);
    abort.current = new AbortController();
    try {
      const reviewed = await api.recoveryPreview(id, body, abort.current.signal);
      if (!alive.current) return;
      await action.submit({ ...body, review_snapshot: reviewed.snapshot });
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

  function refresh() {
    setSelection(null);
    setSelectionTouched(false);
    setAutoPickedItemId(null);
    autoPicked.current = false;
    setPage(1);
    setError("");
    top();
    void query.refetch();
  }

  const overlays = (
    <>
      {resolve && (
        <ConfirmEdit
          title="Đối chiếu thu hồi xe?"
          message="Nếu đã ghi, mở đúng phiếu gốc. Nếu chưa ghi, máy chủ khóa mã cũ để chặn yêu cầu đến muộn."
          confirmLabel="Đối chiếu với máy chủ"
          onCancel={() => setResolve(false)}
          onConfirm={() => {
            setResolve(false);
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
          title={action.busy ? "Đang ghi thu hồi xe" : "Rời bước thu hồi xe?"}
          busy={action.busy}
          message={
            action.busy
              ? "Chờ máy chủ xác nhận kết quả."
              : "Lựa chọn chưa gửi sẽ mất. Mã đã gửi vẫn được giữ để đối chiếu."
          }
          confirmLabel="Rời bước thu hồi xe"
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
          Thu hồi xe đang chờ đối chiếu
        </Text>
        <Text style={{ color: theme.muted, fontSize: 14, lineHeight: 21 }}>
          Kiểm tra phiếu gốc trước khi gửi thêm. Xe, ngày thu hồi và ghi chú đang nhập được giữ trong màn hình này.
        </Text>
        {!!action.error && <InlineError message={action.error} />}
        <Button label="Đối chiếu thu hồi với máy chủ" loading={action.busy} onPress={() => setResolve(true)} />
        <Button label="Mở phiếu thu hồi xe" secondary disabled={action.busy} onPress={action.openReceipt} />
      </Card>,
    );
  }

  if (!action.checked) {
    return frame(
      <Card style={{ gap: 14 }}>
        <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: "700" }}>
          Kiểm tra thao tác đang chờ
        </Text>
        {!!action.error && <InlineError message={action.error} />}
        <Button
          label="Kiểm tra lại thao tác thu hồi"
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
          Thu hồi xe nợ xấu · {selection?.order.code || data?.code || `#${id}`}
        </Text>
        <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
          Ghi nhận xe đã nhận lại thực tế. Giữ nguyên công nợ thuê và cọc đang theo dõi.
        </Text>
      </Card>

      {!!(error || action.error) && <InlineError message={error || action.error} />}
      {!!action.notice && (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.text, fontSize: 14, lineHeight: 21 }}>
          {action.notice}
        </Text>
      )}
      {query.isError && <InlineError message={(query.error as Error).message} />}
      {query.isFetching && !data && <Text style={{ color: theme.muted }}>Đang tải xe…</Text>}
      {!!data?.blockedReason && <InlineError message={data.blockedReason} />}

      {singleVehicle && selection ? (
        <Card style={{ gap: 4 }}>
          <KeyValueRow label="Xe thu hồi" value={selection.item.license || selection.item.name} emphasize />
          <KeyValueRow
            label="Nhận xe từ"
            value={`${selection.item.startsAt ? dateTime(selection.item.startsAt) : "Chưa có ngày"}${selection.order.ownership ? " · Thuê sở hữu" : ""}`}
          />
        </Card>
      ) : (
        data && (
          <Card style={{ gap: 12 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16.5, fontWeight: "700" }}>
              Chọn xe đã thu hồi
            </Text>
            {!!selection && (
              <KeyValueRow label="Đã chọn" value={selection.item.license || selection.item.name} emphasize />
            )}
            <CollapsibleList
              title="Danh sách xe cần thu hồi"
              count={data.items.total}
              summary={`${data.items.total} xe · Trang ${data.items.page}/${data.items.pages}`}
            >
              {data.items.rows.map((row) => (
                <Pressable
                  key={row.id}
                  accessibilityRole="radio"
                  accessibilityLabel={"Chọn thu hồi xe " + (row.license || row.name || "#" + row.vehicleId)}
                  accessibilityState={{
                    checked: selection?.item.id === row.id,
                    disabled: locked || query.isFetching || !row.available,
                  }}
                  disabled={locked || query.isFetching || !row.available}
                  onPress={() => {
                    setSelectionTouched(true);
                    setSelection({ order: data, item: row });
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
                  {!!row.completedAt && (
                    <Text style={{ color: theme.muted, fontSize: 13 }}>Đã nhận lại: {dateTime(row.completedAt)}</Text>
                  )}
                  {!!row.blockedReason && (
                    <Text style={{ color: theme.warning, fontSize: 13 }}>{row.blockedReason}</Text>
                  )}
                </Pressable>
              ))}
            </CollapsibleList>
            {data.items.total === 0 && (
              <Text style={{ color: theme.muted, fontSize: 13.5 }}>Không có dòng xe cần thu hồi.</Text>
            )}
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
        <Card style={{ gap: 14 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16.5, fontWeight: "700" }}>
            Ngày thu hồi & ghi chú
          </Text>
          <RentalDateTime
            label="thu hồi thực tế"
            value={recoveredAt}
            onChange={(v) => {
              setRecoveredAt(v);
              setError("");
            }}
            disabled={locked}
          />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button
              size="sm"
              secondary
              label="Đặt giờ hiện tại"
              disabled={locked}
              onPress={() => {
                setRecoveredAt(returnLocalTime());
                setError("");
              }}
            />
          </View>
          <FormField
            label="Ghi chú thu hồi"
            hint="Tối đa 1.000 ký tự"
            value={note}
            onChangeText={(v) => {
              setNote(v);
              setError("");
            }}
            editable={!locked}
            multiline
            maxLength={1000}
          />
        </Card>
      )}

      <Button
        label="Ghi thu hồi xe nợ xấu"
        loading={submitting || action.busy}
        disabled={locked || !selection || query.isError}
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
          loading={query.isFetching}
          disabled={locked}
          onPress={refresh}
        />
        <Button
          size="sm"
          equalWidth
          secondary
          label="Gửi Telegram HĐ"
          disabled={action.busy}
          onPress={() =>
            router.push({ pathname: "/contract-telegram/[id]", params: { id, eventKind: "return" } })
          }
        />
      </View>
    </>,
  );
}
