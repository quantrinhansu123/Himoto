import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  ArrowLeftRight,
  Camera,
  Check,
  FilePenLine,
  Files,
  FileText,
  RefreshCw,
  Truck,
} from "lucide-react-native";
import { VEHICLE_HISTORY_ACTIONS } from "../../../../shared/mobile-vehicles";
import { isAdminAccount } from '../../../../shared/mobile-managed-accounts';
import { useSession } from "@/providers/session";
import { Button, Card, InlineError, KeyValueRow, PaginationBar, SkeletonList, StateView, StatusBadge } from "@/components/ui";
import { SectionTabs } from "@/components/section-tabs";
import { VehicleProfileCard } from "@/components/vehicle-profile-card";
import { FormField, ChoiceField } from "@/components/form-fields";
import { FileExportButton } from "@/components/file-export-button";
import { ConfirmEdit } from "@/components/editor-sheet";
import { VehicleChanges } from "@/components/vehicle-changes";
import { InlineRecordMedia } from "@/components/inline-record-media";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { usePullToRefresh } from "@/hooks/use-pull-to-refresh";
import { dateTime, useTheme } from "@/theme";

type VehicleTab = "details" | "history";

const TABS = [
  { id: "details" as VehicleTab, label: "Thông tin xe" },
  { id: "history" as VehicleTab, label: "Lịch sử xe" },
] as const;

function VehicleProfile({ id }: { id: string }) {
  const { api, session } = useSession();
  const cache = useQueryClient();
  const theme = useTheme();
  const [activeTab, setActiveTab] = useState<VehicleTab>("details");

  // History Tab states
  const [historyPage, setHistoryPage] = useState(1);
  const [historyAction, setHistoryAction] = useState("");
  const [historyInput, setHistoryInput] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const debouncedSearch = useDebouncedValue(historyInput);

  const valid = /^[1-9]\d{0,14}$/.test(id) && session!.user.permissions.includes("vehicles.read");

  // Main vehicle query
  const query = useQuery({
    queryKey: ["vehicle-profile", session!.user.id, id],
    queryFn: ({ signal }) => api!.vehicleProfile(id, signal),
    enabled: valid,
    staleTime: 30_000,
    gcTime: 120_000,
  });

  // Related contracts query (to surface open/renting contracts prominently like Web)
  const contractsQuery = useQuery({
    queryKey: ["vehicle-contracts-preview", session!.user.id, id],
    queryFn: ({ signal }) => api!.vehicleContracts(id, 1, signal),
    enabled: valid && session!.user.permissions.includes("contracts.read"),
    staleTime: 30_000,
  });

  // History query (only active when history tab is selected)
  const historyQuery = useQuery({
    queryKey: ["vehicle-history", session!.user.id, id, historyPage, historyAction, debouncedSearch],
    queryFn: ({ signal }) =>
      api!.vehicleHistory(
        id,
        new URLSearchParams({
          page: String(historyPage),
          action: historyAction,
          search: debouncedSearch,
        }).toString(),
        signal,
      ),
    enabled: valid && activeTab === "history",
    staleTime: 30_000,
  });

  const detailsPullRefresh = usePullToRefresh(async () => {
    await Promise.allSettled([query.refetch(), contractsQuery.refetch()]);
  });
  const historyPullRefresh = usePullToRefresh(async () => {
    await Promise.allSettled([query.refetch(), historyQuery.refetch()]);
  });

  if (!valid) return <StateView title="Không mở được xe" message="Bạn không có quyền truy cập hoặc ID xe không hợp lệ." />;

  if (query.isPending) return <StateView title="Đang tải hồ sơ xe" loading />;
  if (query.isError && !query.data) {
    return (
      <StateView
        title="Chưa tải được hồ sơ xe"
        message={query.error.message}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const row = query.data!;
  const title = row.values.license || row.values.name || "Hồ sơ xe";

  // Filter open / relevant rentals (excluding drafts so drafts never appear as active contracts)
  const draftContracts = (contractsQuery.data?.rows || []).filter((item) =>
    item.status.toLowerCase() === "draft",
  );
  const openRentals = (contractsQuery.data?.rows || []).filter((item) =>
    ["renting", "overdue", "wait_payment", "deposit_contract", "pending"].includes(item.status.toLowerCase()),
  );
  const transfer = row.pendingTransfer;
  const isTransferSender = Boolean(transfer?.actorId && transfer.actorId === session?.user.id);
  const canReceiveTransfer = Boolean(session?.user.permissions.includes("vehicles.receive"));
  const transferActionLabel = isTransferSender
    ? "Hủy điều chuyển"
    : canReceiveTransfer
      ? "Nhận xe / Từ chối"
      : "Xem trạng thái luân chuyển";

  return (
    <SafeAreaView edges={["bottom", "left", "right"]} style={{ flex: 1, backgroundColor: theme.background }}>
      <Stack.Screen options={{ title }} />

      <View style={styles.tabBarWrapper}>
        <SectionTabs
          sections={TABS}
          active={activeTab}
          onChange={(tab) => setActiveTab(tab)}
        />
      </View>

      {activeTab === "details" ? (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          refreshControl={
            <RefreshControl
              {...detailsPullRefresh}
              tintColor={theme.primary}
              colors={[theme.primary]}
            />
          }
        >
          {query.isError && (
            <InlineError message="Chưa cập nhật được xe. Thông tin đang hiển thị có thể đã thay đổi." />
          )}

          {/* In-Transit Alert Banner */}
          {(row.inTransit || row.values.status === "in_transit") && (
            <Card style={[styles.alertCard, { borderColor: theme.warning, backgroundColor: theme.warningBackground }]}>
              <View style={styles.alertHeader}>
                <Truck size={20} color={theme.warning} />
                <Text style={[styles.alertTitle, { color: theme.warning, flex: 1 }]}>
                  Xe đang Chờ luân chuyển cơ sở
                </Text>
              </View>
              {!!(transfer?.fromStoreName || transfer?.toStoreName) && (
                <Text style={{ color: theme.primary, fontSize: 14, fontWeight: "700" }}>
                  Tuyến: {transfer?.fromStoreName || "CS đi"} → {transfer?.toStoreName || "CS đến"}
                </Text>
              )}
              <Text style={{ color: theme.text, fontSize: 14, lineHeight: 21 }}>
                {isTransferSender
                  ? "Bạn là người tạo lượt điều chuyển này. Bạn có thể hủy điều chuyển nếu chưa giao xe."
                  : canReceiveTransfer
                    ? "Xe đang trên đường đến cơ sở nhận. Kiểm tra xe và xác nhận nhận hoặc từ chối điều chuyển."
                    : "Xe đang trong lượt điều chuyển. Cơ sở đích sẽ kiểm tra và nhận xe vào kho."}
              </Text>
              <View style={styles.actionRow}>
                <Button
                  label={transferActionLabel}
                  icon={<Check size={16} color={theme.primaryText} />}
                  onPress={() =>
                    router.push({
                      pathname: "/vehicle-transfer-editor/[id]",
                      params: { id, ...(transfer?.id ? { eventId: String(transfer.id) } : {}) },
                    })
                  }
                />
              </View>
            </Card>
          )}

          {/* Draft Contract Warning Banner */}
          {(row.hasDraftContract || draftContracts.length > 0) && (
            <Card style={[styles.alertCard, { borderColor: theme.warning, backgroundColor: theme.warningBackground }]}>
              <Text style={[styles.alertTitle, { color: theme.warning }]}>
                Xe đang nằm trong hợp đồng nháp{draftContracts[0] ? ` (${draftContracts.map((d) => d.code).join(", ")})` : ""}
              </Text>
              <Text style={{ color: theme.text, fontSize: 14, lineHeight: 20 }}>
                Kiểm tra danh sách hợp đồng của xe trước khi tạo hợp đồng mới hoặc điều chuyển để tránh giữ trùng xe.
              </Text>
              {draftContracts.length > 0 && session!.user.permissions.includes("contracts.read") && (
                <View style={{ gap: 8 }}>
                  {draftContracts.map((draft) => (
                    <Button
                      key={draft.id}
                      size="sm"
                      secondary
                      label={`Mở bản nháp ${draft.code}`}
                      onPress={() => router.push({ pathname: "/record/[kind]/[id]", params: { kind: "contracts", id: String(draft.id) } })}
                    />
                  ))}
                </View>
              )}
            </Card>
          )}

          {/* Active Contract Prominent Cards (Hiển thị toàn bộ hợp đồng đang mở chuẩn Web) */}
          {session!.user.permissions.includes("contracts.read") && openRentals.map((rental, index) => (
            <Card key={rental.id} style={[styles.activeContractCard, { borderColor: theme.primary, backgroundColor: theme.surface }]}>
              <View style={styles.activeContractHeader}>
                <View style={{ gap: 2, flex: 1 }}>
                  <Text style={{ color: theme.primary, fontSize: 12, fontWeight: "700", textTransform: "uppercase" }}>
                    {openRentals.length > 1 ? `Hợp đồng đang mở (${index + 1}/${openRentals.length})` : "Hợp đồng đang thực hiện"}
                  </Text>
                  <Text style={{ color: theme.text, fontSize: 18, fontWeight: "800" }}>
                    {rental.code}
                  </Text>
                </View>
                <StatusBadge status={rental.status} />
              </View>

              <View style={{ gap: 4 }}>
                <Text style={{ color: theme.text, fontSize: 15, fontWeight: "600" }}>
                  Khách thuê: {rental.customer || "Chưa có tên khách"}
                </Text>
                {(rental.startsAt || rental.endsAt) && (
                  <Text style={{ color: theme.muted, fontSize: 13 }}>
                    Thời hạn: {rental.startsAt ? dateTime(rental.startsAt) : "—"} đến {rental.endsAt ? dateTime(rental.endsAt) : "—"}
                  </Text>
                )}
              </View>

              <Button
                label={`Mở hợp đồng ${rental.code}`}
                icon={<FileText size={16} color={theme.primaryText} />}
                onPress={() =>
                  router.push({
                    pathname: "/record/[kind]/[id]",
                    params: { kind: "contracts", id: String(rental.id) },
                  })
                }
              />
            </Card>
          ))}

          {/* Grouped Technical Specifications */}
          <VehicleProfileCard profile={row} />

          {/* Inline Vehicle Photos & Registration Papers (Giống Web VehicleDetail) */}
          <InlineRecordMedia
            target={{ entity: "vehicles", id: Number(id), kind: "vehicle", referenceId: Number(id) }}
            title="Ảnh xe & Giấy tờ xe"
            description="Xem và bổ sung ảnh hiện trạng xe hoặc giấy tờ xe (Cà vẹt chỉ quản trị viên quản lý)."
            readOnly={!row.canEdit}
          />

          {/* Counter Action Grid (Lưới tác vụ quầy 2 cột chuẩn Mobile & Web) */}
          <Card style={{ gap: 14, padding: 16 }}>
            <Text style={{ color: theme.text, fontSize: 16, fontWeight: "700" }}>
              Nghiệp vụ quầy & Điều hành
            </Text>

            <View style={styles.actionGrid}>
              {row.canEdit && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Sửa hồ sơ xe"
                  onPress={() => router.push({ pathname: "/vehicle-editor/[id]", params: { id } })}
                  style={({ pressed }) => [
                    styles.gridBtn,
                    { backgroundColor: theme.surface, borderColor: theme.primary },
                    pressed && { opacity: 0.75 },
                  ]}
                >
                  <FilePenLine size={22} color={theme.primary} />
                  <Text style={[styles.gridBtnText, { color: theme.primary, fontWeight: "700" }]}>
                    Sửa hồ sơ xe
                  </Text>
                </Pressable>
              )}

              {session!.user.permissions.includes("vehicles.write") && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Đổi trạng thái xe"
                  onPress={() => router.push({ pathname: "/vehicle-status-editor/[id]", params: { id } })}
                  style={({ pressed }) => [
                    styles.gridBtn,
                    { backgroundColor: theme.surface, borderColor: theme.border },
                    pressed && { opacity: 0.75 },
                  ]}
                >
                  <RefreshCw size={22} color={theme.text} />
                  <Text style={[styles.gridBtnText, { color: theme.text }]}>
                    Đổi trạng thái
                  </Text>
                </Pressable>
              )}

              {(session!.user.permissions.includes("vehicles.transfer") || session!.user.permissions.includes("vehicles.receive")) && row.values.status !== "sold" && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Điều chuyển xe"
                  onPress={() => router.push({ pathname: "/vehicle-transfer-editor/[id]", params: { id } })}
                  style={({ pressed }) => [
                    styles.gridBtn,
                    { backgroundColor: theme.surface, borderColor: theme.border },
                    pressed && { opacity: 0.75 },
                  ]}
                >
                  <ArrowLeftRight size={22} color={theme.text} />
                  <Text style={[styles.gridBtnText, { color: theme.text }]}>
                    {row.inTransit || row.values.status === "in_transit" ? "Xử lý luân chuyển" : "Điều chuyển xe"}
                  </Text>
                </Pressable>
              )}

              {isAdminAccount(session?.user) && <Pressable
                accessibilityRole="button"
                accessibilityLabel="Giấy tờ xe & Cà vẹt"
                onPress={() =>
                  router.push({
                    pathname: "/record-media/[entity]/[id]",
                    params: { entity: "vehicles", id, kind: "vehicle", referenceId: id },
                  })
                }
                style={({ pressed }) => [
                  styles.gridBtn,
                  { backgroundColor: theme.surface, borderColor: theme.border },
                  pressed && { opacity: 0.75 },
                ]}
              >
                <FileText size={22} color={theme.text} />
                <Text style={[styles.gridBtnText, { color: theme.text }]}>
                  Giấy tờ xe
                </Text>
              </Pressable>}

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Ảnh nghiệp vụ"
                onPress={() =>
                  router.push({
                    pathname: "/record-media/[entity]/[id]",
                    params: { entity: "vehicles", id },
                  })
                }
                style={({ pressed }) => [
                  styles.gridBtn,
                  { backgroundColor: theme.surface, borderColor: theme.border },
                  pressed && { opacity: 0.75 },
                ]}
              >
                <Camera size={22} color={theme.text} />
                <Text style={[styles.gridBtnText, { color: theme.text }]}>
                  Ảnh nghiệp vụ
                </Text>
              </Pressable>

              {session!.user.permissions.includes("contracts.read") && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Tất cả hợp đồng của xe"
                  onPress={() => router.push({ pathname: "/vehicle-contracts/[id]", params: { id } })}
                  style={({ pressed }) => [
                    styles.gridBtn,
                    { backgroundColor: theme.surface, borderColor: theme.border },
                    pressed && { opacity: 0.75 },
                  ]}
                >
                  <Files size={22} color={theme.text} />
                  <Text style={[styles.gridBtnText, { color: theme.text }]}>
                    Hợp đồng xe ({contractsQuery.data?.total || 0})
                  </Text>
                </Pressable>
              )}
            </View>
            {!!deleteError && <InlineError message={deleteError} />}
            {row.canDelete && !row.hasOpenContract && !row.inTransit && (
              <Button
                secondary
                danger
                label="Xóa xe khỏi hệ thống"
                loading={deleteBusy}
                onPress={() => {
                  setDeleteError("");
                  setConfirmDelete(true);
                }}
              />
            )}
          </Card>
        </ScrollView>
      ) : (
        <FlatList
          data={historyQuery.data?.rows || []}
          keyExtractor={(item) => item.key}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              {...historyPullRefresh}
              tintColor={theme.primary}
              colors={[theme.primary]}
            />
          }
          ListHeaderComponent={
            <View style={{ gap: 12, marginBottom: 6 }}>
              <FormField
                label="Tìm trong lịch sử xe"
                value={historyInput}
                onChangeText={(val) => {
                  setHistoryInput(val);
                  setHistoryPage(1);
                }}
                maxLength={120}
              />
              <ChoiceField
                label="Lọc theo hành động"
                value={historyAction}
                choices={[{ value: "", label: "Tất cả hành động" }, ...VEHICLE_HISTORY_ACTIONS]}
                onChange={(val) => {
                  setHistoryAction(val);
                  setHistoryPage(1);
                }}
              />
              {historyQuery.data && (
                <Text style={{ color: theme.muted, fontSize: 13, paddingHorizontal: 2 }}>
                  Tổng cộng: {historyQuery.data.total} sự kiện · {historyQuery.data.sourceLimit}
                </Text>
              )}
              {historyQuery.data && !!historyQuery.data.rows.length && (
                <FileExportButton
                  label={`Tải Excel lịch sử xe (${historyQuery.data.rows.length})`}
                  disabled={historyQuery.isFetching}
                  load={(signal) =>
                    api!.exportWorkbook(
                      {
                        filename: `himoto-lich-su-xe-${id}`,
                        headers: ["Thời điểm", "Sự kiện", "Biển số", "Cơ sở đi", "Cơ sở đến", "Vị trí", "Người thực hiện", "Ghi chú"],
                        rows: (historyQuery.data?.rows || []).map((r) => [
                          r.at ? dateTime(r.at) : "",
                          r.label,
                          r.license || "",
                          r.responsible_store || "",
                          r.beneficiary_store || "",
                          r.location || "",
                          r.actor || "",
                          r.note || "",
                        ]),
                      },
                      signal,
                    )
                  }
                />
              )}
              {historyQuery.isError && <InlineError message={historyQuery.error.message} />}
            </View>
          }
          renderItem={({ item }) => (
            <Card style={{ gap: 8, padding: 14 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: "800", flex: 1 }}>
                  {item.label}
                </Text>
                <Text style={{ color: theme.muted, fontSize: 12 }}>
                  {item.at ? dateTime(item.at) : "—"}
                </Text>
              </View>

              <KeyValueRow label="Người thực hiện" value={item.actor || "Hệ thống"} />

              {!!(item.responsible_store || item.beneficiary_store) && (
                <KeyValueRow label="Tuyến cơ sở" value={`${item.responsible_store || "Cơ sở đi"} → ${item.beneficiary_store || "Cơ sở đến"}`} valueColor={theme.primary} emphasize />
              )}

              {!!item.location && (
                <KeyValueRow label="Vị trí" value={item.location} />
              )}

              {!!item.note && (
                <Text selectable style={{ color: theme.text, fontSize: 13.5, lineHeight: 20 }}>
                  {item.note}
                </Text>
              )}

              <VehicleChanges changes={item.changes} />

              {(!!item.telegram_event_id || (!!item.order_id && session!.user.permissions.includes("contracts.read"))) && (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 2 }}>
                  {!!item.telegram_event_id && (
                    <Button
                      size="sm"
                      equalWidth
                      secondary
                      label={`Telegram #${item.telegram_event_id}`}
                      onPress={() =>
                        router.push({
                          pathname: "/transfer-telegram/[id]/[eventId]",
                          params: { id, eventId: String(item.telegram_event_id) },
                        })
                      }
                    />
                  )}
                  {!!item.order_id && session!.user.permissions.includes("contracts.read") && (
                    <Button
                      size="sm"
                      equalWidth
                      secondary
                      label={`Mở HĐ #${item.order_id}`}
                      onPress={() =>
                        router.push({
                          pathname: "/record/[kind]/[id]",
                          params: { kind: "contracts", id: String(item.order_id) },
                        })
                      }
                    />
                  )}
                </View>
              )}
            </Card>
          )}
          ListEmptyComponent={
            historyQuery.isPending ? (
              <SkeletonList count={3} lines={3} />
            ) : historyQuery.isError ? (
              <StateView
                title="Chưa tải được lịch sử"
                retry={() => {
                  void historyQuery.refetch();
                }}
              />
            ) : (
              <StateView title="Chưa có sự kiện phù hợp" />
            )
          }
          ListFooterComponent={
            historyQuery.data && historyQuery.data.pages > 1 ? (
              <PaginationBar
                page={historyQuery.data.page}
                pages={historyQuery.data.pages}
                total={historyQuery.data.total}
                unit="sự kiện"
                disabled={historyQuery.isFetching}
                onChange={setHistoryPage}
              />
            ) : undefined
          }
        />
      )}
      {confirmDelete && (
        <ConfirmEdit
          title="Xóa xe khỏi danh sách?"
          message={`Xác nhận xóa xe ${row.values.license || row.values.name}? Chỉ xóa được xe chưa phát sinh lịch sử hợp đồng và không đang luân chuyển.`}
          confirmLabel="Xác nhận xóa xe"
          busy={deleteBusy}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => {
            setConfirmDelete(false);
            setDeleteBusy(true);
            setDeleteError("");
            void api!
              .deleteVehicle(id)
              .then(async () => {
                await Promise.all([
                  cache.invalidateQueries({ queryKey: ["catalogue"] }),
                  cache.invalidateQueries({ queryKey: ["fleet-inventory"] }),
                  cache.invalidateQueries({ queryKey: ["overview"] }),
                ]);
                router.replace("/(tabs)/vehicles");
              })
              .catch((err: unknown) => {
                setDeleteError(err instanceof Error ? err.message : "Không xóa được xe.");
              })
              .finally(() => setDeleteBusy(false));
          }}
        />
      )}
    </SafeAreaView>
  );
}

export default function VehicleProfileRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { api, session } = useSession();

  if (!api || !session) return <StateView title="Đăng nhập để xem xe" />;

  return (
    <VehicleProfile
      key={`${api.origin}:${session.token}:${session.user.storeId}:${session.user.allStores}:${session.user.permissions.join(",")}:${id}`}
      id={id}
    />
  );
}

const styles = StyleSheet.create({
  tabBarWrapper: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 4,
    maxWidth: 760,
    width: "100%",
    alignSelf: "center",
  },
  scrollContent: {
    padding: 16,
    gap: 16,
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
  },
  alertCard: {
    gap: 10,
    padding: 16,
    borderWidth: 1.5,
  },
  alertHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  alertTitle: {
    fontSize: 16,
    fontWeight: "700",
  },
  actionRow: {
    marginTop: 4,
  },
  activeContractCard: {
    gap: 12,
    padding: 18,
    borderWidth: 2,
    borderRadius: 16,
  },
  activeContractHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  actionGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  gridBtn: {
    width: "48%",
    flexGrow: 1,
    minHeight: 82,
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  gridBtnText: {
    fontSize: 14,
    fontWeight: "600",
    textAlign: "center",
  },
});
