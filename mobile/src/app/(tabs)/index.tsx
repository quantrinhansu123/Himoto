import { type ComponentRef, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import {
  Alert,
  Keyboard,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  AlarmClock,
  BatteryCharging,
  Bell,
  CalendarPlus,
  CarFront,
  Check,
  ChevronDown,
  ChevronRight,
  Clock3,
  FilePenLine,
  FilePlus2,
  History,
  MapPin,
  Menu,
  PhoneCall,
  ReceiptText,
  RotateCcw,
  Search,
  TrendingUp,
  Wallet,
  X,
} from "lucide-react-native";
import { Brand, Button, Card, InlineError } from "@/components/ui";
import { useSession } from "@/providers/session";
import { useGlobalBranch } from "@/providers/branch";
import { useWorkspace } from "@/hooks/use-workspace";
import { useTextLayout } from "@/hooks/use-text-layout";
import { usePullToRefresh } from "@/hooks/use-pull-to-refresh";
import { haptics } from "@/lib/haptics";
import { cardShadow, money, useTheme, roles } from "@/theme";
import { ManagementDrawer } from "@/components/management-drawer";
import { backfillActions } from "../../../../shared/mobile-backfill";
import { vietnamDate } from "../../../../shared/vietnam-date";
import { hasMobileRevenueAccess, isRestrictedCallRole } from "../../../../shared/access-permissions";

export default function Overview() {
  const theme = useTheme();
  const { textWidth } = useTextLayout();
  const singleColumn = textWidth < 360;
  const stackRevenue = textWidth < 400;
  const largeText = textWidth < 300;
  const { session, switchStore, api, restore } = useSession();
  const workspace = useWorkspace();
  const [plate, setPlate] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [storeModalOpen, setStoreModalOpen] = useState(false);

  const initialStore = session?.user.storeId
    ? String(session.user.storeId)
    : "all";
  const { selectedStore, selectStore: setSelectedStore } = useGlobalBranch(initialStore);

  const operationsParams = useMemo(() => {
    const params = new URLSearchParams();
    if (selectedStore && selectedStore !== "all") {
      params.set("store_id", selectedStore);
    }
    return params;
  }, [selectedStore]);

  const operationsQuery = useQuery({
    queryKey: [
      "operations-overview",
      session?.user.id,
      operationsParams.toString(),
    ],
    queryFn: ({ signal }) => api!.operations(operationsParams, signal),
    enabled: !!api && session?.user.permissions.includes("contracts.read"),
    staleTime: 30_000,
    gcTime: 120_000,
  });

  const notificationsQuery = useQuery({
    queryKey: ["notifications", session?.user.id],
    queryFn: ({ signal }) => api!.notifications(signal),
    enabled: !!api && typeof api.notifications === "function",
    staleTime: 60_000,
    gcTime: 300_000,
  });

  const restrictedCall = isRestrictedCallRole(session?.user);
  useEffect(() => {
    if (restrictedCall) {
      router.replace("/call-queue");
    }
  }, [restrictedCall]);

  const canViewRevenue = hasMobileRevenueAccess(session?.user);
  const todayDate = vietnamDate();
  const monthStartDate = `${todayDate.slice(0, 7)}-01`;
  const revenueStoreParam = (session?.user.allStores || session?.user.scopeAllRevenue)
    ? selectedStore || "all"
    : String(session?.user.storeId || "all");
  const monthDashboardFilters = useMemo(
    () =>
      new URLSearchParams({
        from: monthStartDate,
        to: todayDate,
        store_id: revenueStoreParam,
      }).toString(),
    [monthStartDate, todayDate, revenueStoreParam],
  );
  const todayDashboardFilters = useMemo(
    () =>
      new URLSearchParams({
        from: todayDate,
        to: todayDate,
        store_id: revenueStoreParam,
      }).toString(),
    [todayDate, revenueStoreParam],
  );

  const monthKpiQuery = useQuery({
    queryKey: ["home-month-kpi", session?.user.id, monthDashboardFilters],
    queryFn: ({ signal }) => api!.dashboard(monthDashboardFilters, signal),
    enabled: !!api && canViewRevenue && typeof api.dashboard === "function",
    staleTime: 60_000,
    gcTime: 180_000,
    retry: false,
  });

  const todayKpiQuery = useQuery({
    queryKey: ["home-today-kpi", session?.user.id, todayDashboardFilters],
    queryFn: ({ signal }) => api!.dashboard(todayDashboardFilters, signal),
    enabled: !!api && canViewRevenue && typeof api.dashboard === "function",
    staleTime: 60_000,
    gcTime: 180_000,
    retry: false,
  });

  const unreadNotifications = notificationsQuery.data?.unreadCount ?? 0;

  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const refreshLight = () => {
    const now = Date.now();
    if (!notificationsQuery.dataUpdatedAt || now - notificationsQuery.dataUpdatedAt >= 60_000) {
      void notificationsQuery.refetch();
    }
    if (canViewRevenue) {
      if (!monthKpiQuery.dataUpdatedAt || now - monthKpiQuery.dataUpdatedAt >= 60_000) void monthKpiQuery.refetch();
      if (!todayKpiQuery.dataUpdatedAt || now - todayKpiQuery.dataUpdatedAt >= 60_000) void todayKpiQuery.refetch();
    }
  };
  const refreshLightRef = useRef(refreshLight);
  useEffect(() => {
    refreshLightRef.current = refreshLight;
  });
  useEffect(() => {
    const host = globalThis as { __himotoTabPressListeners?: Map<string, Set<() => void>> };
    if (!host.__himotoTabPressListeners) host.__himotoTabPressListeners = new Map();
    const map = host.__himotoTabPressListeners;
    let set = map.get("index");
    if (!set) { set = new Set(); map.set("index", set); }
    const listener = () => {
      scrollRef.current?.scrollTo({ y: 0, animated: true });
      refreshLightRef.current();
    };
    set.add(listener);
    return () => { set?.delete(listener); };
  }, []);

  const currentStoreLabel = useMemo(() => {
    if (selectedStore === "all") return "Toàn bộ cơ sở";
    return (
      (session?.user.allowedStores??workspace.data?.stores)?.find((item) => String(item.id) === selectedStore)
        ?.name || "Cơ sở được phân công"
    );
  }, [selectedStore, workspace.data?.stores,session?.user.allowedStores]);

  const handleQuickLookup = (action: "return" | "renew" | "active") => {
    const query = plate.trim();
    if (!query) return;
    haptics.light();
    Keyboard.dismiss();
    router.push({
      pathname: "/operation-contracts/[action]",
      params: { action, query, store: selectedStore },
    });
  };
  const handleQuickReturn = () => handleQuickLookup(grants.includes("contracts.return") ? "return" : grants.includes("contracts.renew") ? "renew" : "active");

  const grants = session?.user.permissions || [];
  const canReadAllStores = Boolean(session?.user.allStores || session?.user.allStoresRead);
  const branchStores = session?.user.allowedStores ?? (canReadAllStores ? workspace.data?.stores : undefined);
  const canSwitchStore = canReadAllStores || Boolean(session?.user.allowedStores && session.user.allowedStores.length > 1);

  const pullRefresh = usePullToRefresh(async () => {
    await Promise.allSettled([
      restore(true),
      workspace.refetch(),
      operationsQuery.refetch(),
      notificationsQuery.refetch(),
      ...(canViewRevenue ? [monthKpiQuery.refetch(), todayKpiQuery.refetch()] : []),
    ]);
  });
  const revenueScope = revenueStoreParam === "all" ? "Toàn bộ cơ sở"
    : branchStores?.find(item => String(item.id) === revenueStoreParam)?.name
      ?? workspace.data?.stores?.find(item => String(item.id) === revenueStoreParam)?.name
      ?? "Cơ sở được phân công";
  const revenueError = monthKpiQuery.isError || todayKpiQuery.isError;
  const lastRevenueUpdate = Math.min(monthKpiQuery.dataUpdatedAt, todayKpiQuery.dataUpdatedAt);
  const showRevenueFirst = !largeText && ["admin", "branch_manager", "ownership_manager"].includes(session?.user.role || "");
  const revenueCard = canViewRevenue && (
    <Card style={{ padding: 14, gap: 10 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={"Mở tổng quan doanh thu, " + revenueScope}
        onPress={() => router.push("/dashboard")}
        style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1 })}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={[styles.revenueIcon, { backgroundColor: theme.tint }]}>
            <TrendingUp size={16} color={theme.primary} />
          </View>
          <Text maxFontSizeMultiplier={2} style={{ flex: 1, color: theme.text, fontSize: 14.5, fontWeight: "800" }}>
            Tổng quan doanh thu
          </Text>
          {!singleColumn && (
            <Text style={{ color: theme.primary, fontSize: 12.5, fontWeight: "700" }}>
              Chi tiết
            </Text>
          )}
          <ChevronRight size={largeText ? 21 : 15} color={theme.primary} accessible={false} />
        </View>
        <Text style={{ color: theme.muted, fontSize: 13, marginTop: 4 }}>{revenueScope}</Text>
      </Pressable>
      {revenueError && <>
        <InlineError message={lastRevenueUpdate
          ? "Chưa cập nhật được doanh thu. Dữ liệu lúc " + new Date(lastRevenueUpdate).toLocaleString("vi-VN")
          : "Chưa tải đủ số liệu doanh thu."} />
        <Button size="sm" secondary label="Thử lại" loading={monthKpiQuery.isFetching || todayKpiQuery.isFetching}
          onPress={() => { void monthKpiQuery.refetch(); void todayKpiQuery.refetch(); }} />
      </>}
      {(monthKpiQuery.data || todayKpiQuery.data) ? (
        <View style={{ flexDirection: stackRevenue ? "column" : "row", gap: 10 }}>
          {[
            { label: "Doanh thu tháng này", value: monthKpiQuery.data?.total?.revenue, color: theme.text, flex: 1.35, currency: true },
            { label: "Doanh thu hôm nay", value: todayKpiQuery.data?.total?.revenue, color: theme.success, flex: 1.05, currency: true },
            { label: "HĐ mới tháng", value: monthKpiQuery.data?.total?.contracts, color: theme.text, flex: 0.72, currency: false },
          ].map(({ label, value, color, flex, currency }) => (
            <View key={label} style={stackRevenue ? [styles.revenueRow, largeText && styles.revenueColumn, { borderTopColor: theme.border }] : { flex, gap: 2 }}>
              <Text style={{ color: theme.muted, fontSize: stackRevenue ? 12.5 : 11.5 }}>{label}</Text>
              <Text numberOfLines={1} adjustsFontSizeToFit style={{ maxWidth: "100%", color, fontSize: 16.5, fontWeight: "800", fontVariant: ["tabular-nums"] }}>
                {typeof value === "number" ? (currency ? money(value) : value.toLocaleString("vi-VN")) : "—"}
              </Text>
            </View>
          ))}
        </View>
      ) : !revenueError && <Text style={{ color: theme.muted }}>Đang tải doanh thu…</Text>}
    </Card>
  );

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={{ flex: 1, backgroundColor: theme.background }}
    >
      <ScrollView
        ref={scrollRef}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.container}
        refreshControl={
          <RefreshControl
            {...pullRefresh}
            tintColor={theme.primary}
          />
        }
      >
        {/* Top App Bar with Hamburger Drawer Trigger */}
        <View style={styles.topBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Mở danh mục quản lý"
            onPress={() => setDrawerOpen(true)}
            style={({ pressed }) => [
              styles.iconButton,
              {
                borderColor: theme.border,
                backgroundColor: theme.surface,
                opacity: pressed ? 0.65 : 1,
              },
            ]}
          >
            <Menu size={22} color={theme.text} accessible={false} />
          </Pressable>

          <Brand small highlight refreshing={pullRefresh.refreshing} />

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                unreadNotifications > 0
                  ? `Mở thông báo ca làm (${unreadNotifications} chưa đọc)`
                  : "Mở thông báo ca làm"
              }
              onPress={() => router.push("/notifications")}
              style={({ pressed }) => [
                styles.iconButton,
                {
                  borderColor: theme.border,
                  backgroundColor: theme.surface,
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <Bell size={20} color={theme.text} accessible={false} />
              {unreadNotifications > 0 && (
                <View
                  style={{
                    position: "absolute",
                    top: -5,
                    right: -5,
                    minWidth: 19,
                    minHeight: 19,
                    borderRadius: 999,
                    paddingHorizontal: 4,
                    paddingVertical: 1,
                    backgroundColor: theme.primary,
                    alignItems: "center",
                    justifyContent: "center",
                    borderWidth: 2,
                    borderColor: theme.background,
                  }}
                >
                  <Text
                    maxFontSizeMultiplier={1.25}
                    style={{
                      color: theme.primaryText,
                      fontSize: 10.5,
                      fontWeight: "800",
                      includeFontPadding: false,
                    }}
                  >
                    {unreadNotifications > 99 ? "99+" : unreadNotifications}
                  </Text>
                </View>
              )}
            </Pressable>
          </View>
        </View>

        {/* User & Store Banner */}
        <View style={styles.headerBlock}>
          <View style={{ gap: 2 }}>
            <Text
              accessibilityRole="header"
              maxFontSizeMultiplier={2}
              numberOfLines={1}
              adjustsFontSizeToFit
              style={[styles.pageTitle, { color: theme.text }]}
            >
              Thao tác nhanh
            </Text>

          </View>

          <Text style={{ color: theme.muted, fontSize: 13 }}>
            {!!session?.user.name && <>
              <Text style={{ color: theme.text, fontSize: 15, fontWeight: "700" }}>{session.user.name}</Text>
              {" · "}
            </>}
            {roles[session?.user.role || ""] || "Nhân viên"}
          </Text>
        </View>

        {/* Branch Pin & Quick Switcher Card */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={"Cơ sở vận hành, " + currentStoreLabel}
          disabled={!canSwitchStore}
          onPress={() => setStoreModalOpen(true)}
          style={({ pressed }) => [
            styles.storePill,
            {
              borderColor: theme.border,
              backgroundColor: theme.surface,
              opacity: pressed && canSwitchStore ? 0.75 : 1,
            },
          ]}
        >
          <MapPin size={18} color={theme.primary} accessible={false} />
          <View style={{ flex: 1, gap: 1 }}>
            <Text style={{ color: theme.muted, fontSize: 11, fontWeight: "600" }}>
              CƠ SỞ VẬN HÀNH
            </Text>
            <Text
              style={{
                color: theme.text,
                fontWeight: "700",
                fontSize: 14,
              }}
            >
              {currentStoreLabel}
            </Text>
          </View>
          {canSwitchStore && (
            <ChevronDown size={18} color={theme.muted} accessible={false} />
          )}
        </Pressable>

        {showRevenueFirst && revenueCard}

        {/* Quick Action Cards chuẩn Web OperationsPage — tự cân hàng khi số ô lẻ */}
        <View style={{ gap: 12 }}>
          <Text
            accessibilityRole="header"
            style={{ color: theme.text, fontSize: 17, fontWeight: "700" }}
          >
            Nghiệp vụ quầy
          </Text>
          {(() => {
            const quickActions = [
              ...(grants.includes("calls.work") || grants.includes("calls.due") || grants.includes("contracts.read")
                ? [
                    {
                      key: "call-queue",
                      a11y: "Gọi khách hàng chăm khách cũ và nhắc đến hạn",
                      title: "Gọi khách hàng",
                      desc: "Chăm khách cũ & gọi đến hạn",
                      bg: "#FEE2E2",
                      icon: <PhoneCall size={22} color="#B91C1C" />,
                      onPress: () => router.push("/call-queue"),
                    },
                  ]
                : []),
              {
                key: "attendance",
                a11y: "Chấm công vào ra ca",
                title: "Chấm công",
                desc: "Vào ca hoặc ra ca",
                bg: "#FEF2F2",
                icon: <AlarmClock size={22} color="#DC2626" />,
                onPress: () => router.push("/attendance"),
              },
              ...(grants.includes("contracts.read")
                ? [
                    {
                      key: "battery",
                      a11y: "Hợp đồng thuê pin và sạc",
                      title: "Thuê pin / sạc",
                      desc: "Quản lý hợp đồng pin & sạc",
                      bg: "#CCFBF1",
                      icon: <BatteryCharging size={22} color="#0D9488" />,
                      onPress: () => router.push("/battery-contracts"),
                    },
                  ]
                : []),
              ...(grants.includes("contracts.draft")
                ? [
                    {
                      key: "draft-new",
                      a11y: "Làm hợp đồng mới",
                      title: "Làm hợp đồng",
                      desc: "Chọn khách, xe & ghi nhận tiền",
                      bg: theme.tint,
                      icon: <FilePlus2 size={22} color={theme.primary} />,
                      onPress: () =>
                        router.push({
                          pathname: "/draft/new",
                          params: {
                            store_id: session?.user.allStores
                              ? selectedStore
                              : String(session?.user.storeId || ""),
                          },
                        }),
                    },
                  ]
                : []),
              ...(grants.includes("contracts.return")
                ? [
                    {
                      key: "return",
                      a11y: "Nhận trả xe",
                      title: "Trả xe",
                      desc: "Tìm biển số hoặc HĐ nhận trả",
                      bg: "#EEF2FF",
                      icon: <RotateCcw size={22} color="#4F46E5" />,
                      onPress: () =>
                        router.push({
                          pathname: "/operation-contracts/[action]",
                          params: { action: "return", store: selectedStore },
                        }),
                    },
                  ]
                : []),
              ...(grants.includes("contracts.renew")
                ? [
                    {
                      key: "renew",
                      a11y: "Gia hạn hợp đồng",
                      title: "Gia hạn",
                      desc: "Cập nhật ngày hẹn trả xe",
                      bg: "#ECFDF5",
                      icon: <CalendarPlus size={22} color="#059669" />,
                      onPress: () =>
                        router.push({
                          pathname: "/operation-contracts/[action]",
                          params: { action: "renew", store: selectedStore },
                        }),
                    },
                  ]
                : []),
              ...(grants.includes("vehicles.read")
                ? [
                    {
                      key: "vehicles",
                      a11y: "Trạng thái kho xe",
                      title: "Trạng thái kho xe",
                      desc: "Kiểm tra & đổi trạng thái xe",
                      bg: "#F0FDF4",
                      icon: <CarFront size={22} color="#16A34A" />,
                      onPress: () =>
                        router.push({
                          pathname: "/fleet-inventory",
                          params: { purpose: "status", store: selectedStore },
                        }),
                    },
                  ]
                : []),
              ...(grants.includes("contracts.read") && backfillActions(grants).length > 0
                ? [
                    {
                      key: "backfill",
                      a11y: "Nhập bổ sung hợp đồng",
                      title: "Nhập bổ sung",
                      desc: "Bổ sung HĐ, gia hạn, thu chi",
                      bg: "#F5F3FF",
                      icon: <History size={22} color="#7C3AED" />,
                      onPress: () => router.push("/backfill"),
                    },
                  ]
                : []),
            ];
            const order = ["draft-new", "return", "renew", "attendance", "call-queue", "battery", "vehicles", "backfill"];
            quickActions.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
            const hasOddTail = quickActions.length % 2 === 1;
            return (
              <View style={styles.grid}>
                {quickActions.map((item, idx) => {
                  const fullRow = singleColumn || (hasOddTail && idx === quickActions.length - 1);
                  return (
                    <Pressable
                      key={item.key}
                      accessibilityRole="button"
                      accessibilityLabel={item.a11y}
                      onPress={item.onPress}
                      style={({ pressed }) => [
                        styles.gridItem,
                        fullRow && styles.gridItemFull,
                        {
                          borderColor: pressed ? theme.primary : theme.border,
                          backgroundColor: theme.surface,
                          opacity: pressed ? 0.88 : 1,
                          transform: [{ scale: pressed ? 0.975 : 1 }],
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.gridIcon,
                          fullRow && { marginBottom: 0 },
                          { backgroundColor: item.bg },
                        ]}
                      >
                        {item.icon}
                      </View>
                      {fullRow ? (
                        <>
                          <View style={{ flex: 1, gap: 2 }}>
                            <Text style={[styles.gridTitle, { color: theme.text }]}>
                              {item.title}
                            </Text>
                            <Text style={[styles.gridDesc, { color: theme.muted }]}>
                              {item.desc}
                            </Text>
                          </View>
                          <ChevronRight size={18} color={theme.muted} accessible={false} />
                        </>
                      ) : (
                        <>
                          <Text style={[styles.gridTitle, { color: theme.text }]}>
                            {item.title}
                          </Text>
                          <Text style={[styles.gridDesc, { color: theme.muted }]}>
                            {item.desc}
                          </Text>
                        </>
                      )}
                    </Pressable>
                  );
                })}
              </View>
            );
          })()}
        </View>
        {!showRevenueFirst && revenueCard}

        {/* Khung Nhận trả / xử lý xe nhanh theo biển số / SĐT */}
        {grants.includes("contracts.read") && (
          <Card style={{ gap: 12, padding: 16 }}>
            <View style={{ gap: 4 }}>
              <Text
                style={{ color: theme.text, fontSize: 16, fontWeight: "700" }}
              >
                Tìm nhanh theo biển số / SĐT
              </Text>
              <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 18 }}>
                Gõ biển số hoặc SĐT để mở thẳng Trả xe, Gia hạn hoặc Xem hợp đồng
              </Text>
            </View>
            <View style={{ flexDirection: singleColumn ? "column" : "row", gap: 8 }}>
              <View
                style={[
                  styles.searchBox,
                  !singleColumn && { flex: 1 },
                  {
                    backgroundColor: theme.surface,
                    borderColor: theme.controlBorder,
                  },
                ]}
              >
                <Search size={18} color={theme.muted} />
                <TextInput
                  value={plate}
                  onChangeText={setPlate}
                  accessibilityLabel="Tìm theo biển số hoặc số điện thoại"
                  placeholder={largeText ? "Biển số / SĐT" : "VD: 34C1-358.49 hoặc 09..."}
                  placeholderTextColor={theme.muted}
                  returnKeyType="search"
                  onSubmitEditing={handleQuickReturn}
                  style={{
                    flex: 1,
                    color: theme.text,
                    fontSize: 15,
                    paddingVertical: 8,
                  }}
                />
                {!!plate && (
                  <Pressable accessibilityRole="button" accessibilityLabel="Xóa tìm kiếm" onPress={() => setPlate("")} hitSlop={12} style={{ minWidth: 32, minHeight: 32, alignItems: "center", justifyContent: "center" }}>
                    <X size={18} color={theme.muted} />
                  </Pressable>
                )}
              </View>
              <Button
                label={grants.includes("contracts.return") ? "Trả xe" : "Tìm"}
                disabled={!plate.trim()}
                onPress={handleQuickReturn}
              />
            </View>
            {plate.trim().length > 0 && (
              <View style={{ flexDirection: singleColumn ? "column" : "row", gap: 8 }}>
                {grants.includes("contracts.renew") && (
                  <View style={!singleColumn && { flex: 1 }}>
                    <Button
                      size="sm"
                      secondary
                      label="Gia hạn"
                      icon={<CalendarPlus size={14} color={theme.text} />}
                      onPress={() => handleQuickLookup("renew")}
                    />
                  </View>
                )}
                <View style={!singleColumn && { flex: 1 }}>
                  <Button
                    size="sm"
                    secondary
                    label="Xem HĐ đang thuê"
                    onPress={() => handleQuickLookup("active")}
                  />
                </View>
              </View>
            )}
          </Card>
        )}

        {/* Khối Thống kê vận hành trực tiếp chuẩn Web OperationsPage */}
        {grants.includes("contracts.read") && (
          <View style={{ gap: 12 }}>
            <Text
              accessibilityRole="header"
              style={{ color: theme.text, fontSize: 17, fontWeight: "700" }}
            >
              Theo dõi vận hành
            </Text>
            <View style={{ gap: 8 }}>
              {([
                { action: "active", label: "Hợp đồng đang thuê", description: "Đang lưu thông và cần theo dõi", color: theme.primary },
                { action: "overdue", label: "Hợp đồng quá hạn", description: "Chưa trả xe hoặc trễ thanh toán", color: theme.danger },
              ] as const).map(({ action, label, description, color }) => (
                <Pressable
                  key={action}
                  accessibilityRole="button"
                  accessibilityLabel={action === "active" ? "Xem hợp đồng đang thuê" : "Xem hợp đồng quá hạn"}
                  onPress={() => router.push({
                    pathname: "/operation-contracts/[action]",
                    params: { action, store: selectedStore },
                  })}
                  style={({ pressed }) => [
                    styles.statCard,
                    largeText && styles.stackedStat,
                    {
                      borderColor: theme.border,
                      backgroundColor: theme.surface,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <View style={largeText && styles.statHeading}>
                    <Text style={[styles.statNumber, { color }]}>
                      {operationsQuery.data?.[action].toLocaleString("vi-VN") ?? "—"}
                    </Text>
                    {largeText && <ChevronRight size={18} color={theme.muted} />}
                  </View>
                  <View style={{ flex: largeText ? 0 : 1, gap: 2 }}>
                    <Text style={[styles.statLabel, { color: theme.text }]}>{label}</Text>
                    <Text style={{ color: theme.muted, fontSize: 13 }}>{description}</Text>
                  </View>
                  {!largeText && <ChevronRight size={18} color={theme.muted} />}
                </Pressable>
              ))}

              <View style={{ flexDirection: singleColumn ? "column" : "row", gap: 8 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Tiếp tục hợp đồng nháp"
                  onPress={() =>
                    router.push({
                      pathname: "/contracts-workspace/[scope]",
                      params: { scope: "drafts", store: selectedStore },
                    })
                  }
                  style={({ pressed }) => [
                    styles.miniCard,
                    !singleColumn && { flex: 1 },
                    {
                      borderColor: theme.border,
                      backgroundColor: theme.surface,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <FilePenLine size={18} color={theme.primary} />
                  <Text
                    style={{
                      flex: 1,
                      color: theme.text,
                      fontSize: 13.5,
                      fontWeight: "600",
                    }}
                  >
                    Tiếp tục hợp đồng nháp
                  </Text>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Xem khoản đến hạn đóng tiền"
                  onPress={() =>
                    router.push({
                      pathname: "/contracts-workspace/[scope]",
                      params: { scope: "due", store: selectedStore },
                    })
                  }
                  style={({ pressed }) => [
                    styles.miniCard,
                    !singleColumn && { flex: 1 },
                    {
                      borderColor: theme.border,
                      backgroundColor: theme.surface,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Clock3 size={18} color="#D97706" />
                  <Text
                    style={{
                      flex: 1,
                      color: theme.text,
                      fontSize: 13.5,
                      fontWeight: "600",
                    }}
                  >
                    Xem khoản đến hạn đóng tiền
                  </Text>
                </Pressable>
              </View>
            </View>
          </View>
        )}

        {/* Tiện ích ca trực (Báo cáo ca, Sổ quỹ, Định vị GPS) */}
        {(grants.includes("contracts.read") ||
          grants.includes("finance.read") ||
          grants.includes("vehicles.read")) && (
            <View style={{ gap: 12 }}>
              <Text
                accessibilityRole="header"
                style={{ color: theme.text, fontSize: 17, fontWeight: "700" }}
              >
                Tiện ích ca trực
              </Text>
              <View style={styles.grid}>
                {/* Báo cáo giữa ca */}
                {grants.includes("contracts.read") && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Báo cáo giữa ca"
                    onPress={() => router.push("/mid-shift-reports")}
                    style={({ pressed }) => [
                      styles.gridItem,
                      singleColumn && styles.gridItemWide,
                      {
                        borderColor: theme.border,
                        backgroundColor: theme.surface,
                        opacity: pressed ? 0.72 : 1,
                      },
                    ]}
                  >
                    <View
                      style={[styles.gridIcon, { backgroundColor: "#FEF3C7" }]}
                    >
                      <ReceiptText size={22} color="#D97706" />
                    </View>
                    <Text style={[styles.gridTitle, { color: theme.text }]}>
                      Báo cáo giữa ca
                    </Text>
                    <Text style={[styles.gridDesc, { color: theme.muted }]}>
                      Kiểm kê xe, pin & tiền giữa ca
                    </Text>
                  </Pressable>
                )}

                {/* Báo cáo Hết ca */}
                {grants.includes("contracts.read") && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Báo cáo Hết ca"
                    onPress={() => router.push("/shift-reports")}
                    style={({ pressed }) => [
                      styles.gridItem,
                      singleColumn && styles.gridItemWide,
                      {
                        borderColor: theme.border,
                        backgroundColor: theme.surface,
                        opacity: pressed ? 0.72 : 1,
                      },
                    ]}
                  >
                    <View
                      style={[styles.gridIcon, { backgroundColor: "#EFF6FF" }]}
                    >
                      <ReceiptText size={22} color="#2563EB" />
                    </View>
                    <Text style={[styles.gridTitle, { color: theme.text }]}>
                      Báo cáo Hết ca
                    </Text>
                    <Text style={[styles.gridDesc, { color: theme.muted }]}>
                      Bàn giao hết ca & nộp tiền
                    </Text>
                  </Pressable>
                )}

                {/* Sổ quỹ / Sổ két */}
                {grants.includes("finance.read") && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Sổ quỹ và sổ két"
                    onPress={() => router.push("/cashbook")}
                    style={({ pressed }) => [
                      styles.gridItem,
                      singleColumn && styles.gridItemWide,
                      {
                        borderColor: theme.border,
                        backgroundColor: theme.surface,
                        opacity: pressed ? 0.72 : 1,
                      },
                    ]}
                  >
                    <View
                      style={[styles.gridIcon, { backgroundColor: "#FDF4FF" }]}
                    >
                      <Wallet size={22} color="#9333EA" />
                    </View>
                    <Text style={[styles.gridTitle, { color: theme.text }]}>
                      Sổ quỹ / Sổ két
                    </Text>
                    <Text style={[styles.gridDesc, { color: theme.muted }]}>
                      Tiền mặt két & tài khoản
                    </Text>
                  </Pressable>
                )}

                {/* Định vị GPS */}
                {grants.includes("vehicles.read") && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Định vị GPS"
                    onPress={() => router.push("/gps")}
                    style={({ pressed }) => [
                      styles.gridItem,
                      singleColumn && styles.gridItemWide,
                      {
                        borderColor: theme.border,
                        backgroundColor: theme.surface,
                        opacity: pressed ? 0.72 : 1,
                      },
                    ]}
                  >
                    <View
                      style={[styles.gridIcon, { backgroundColor: "#F0F9FF" }]}
                    >
                      <MapPin size={22} color="#0284C7" />
                    </View>
                    <Text style={[styles.gridTitle, { color: theme.text }]}>
                      Định vị GPS
                    </Text>
                    <Text style={[styles.gridDesc, { color: theme.muted }]}>
                      Bản đồ giám sát xe
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>
          )}

        {(workspace.isError || operationsQuery.isError) && (
            <InlineError message="Một số dữ liệu chưa tải được. Kéo xuống để thử lại." />
          )}

        <Text
          style={{
            color: theme.muted,
            fontSize: 12,
            textAlign: "center",
            lineHeight: 18,
            paddingVertical: 10,
          }}
        >
          Kéo xuống để cập nhật dữ liệu.
        </Text>
      </ScrollView>

      {/* Global Management Drawer */}
      <ManagementDrawer
        visible={drawerOpen}
        onClose={() => setDrawerOpen(false)}
      />

      {/* Quick Store Picker Modal */}
      <Modal
        visible={storeModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setStoreModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Đóng chọn cơ sở"
            style={StyleSheet.absoluteFill}
            onPress={() => setStoreModalOpen(false)}
          />
          <View
            style={[
              styles.modalSheet,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text
                style={{ flexShrink: 1, color: theme.text, fontSize: 17, fontWeight: "700" }}
              >
                Chọn cơ sở làm việc
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Đóng chọn cơ sở"
                onPress={() => setStoreModalOpen(false)}
                hitSlop={12} style={{ minWidth: 32, minHeight: 32, alignItems: "center", justifyContent: "center" }}
              >
                <X size={20} color={theme.muted} />
              </Pressable>
            </View>

            <ScrollView style={{ maxHeight: 360 }}>
              {canReadAllStores && (
                <Pressable
                  onPress={() => {
                    setSelectedStore("all");
                    setStoreModalOpen(false);
                  }}
                  style={[
                    styles.storeOption,
                    {
                      backgroundColor:
                        selectedStore === "all"
                          ? theme.tint
                          : "transparent",
                      borderBottomColor: theme.border,
                    },
                  ]}
                >
                  <Text
                    style={{
                      flex: 1,
                      color:
                        selectedStore === "all"
                          ? theme.primary
                          : theme.text,
                      fontWeight:
                        selectedStore === "all" ? "700" : "500",
                      fontSize: 15,
                    }}
                  >
                    Toàn bộ cơ sở
                  </Text>
                  {selectedStore === "all" && (
                    <Check size={18} color={theme.primary} />
                  )}
                </Pressable>
              )}

              {branchStores?.map((st) => {
                const isSelected = selectedStore === String(st.id);
                return (
                  <Pressable
                    key={st.id}
                    onPress={() => {
                      if(session?.user.allowedStores){
                        void switchStore(st.id).catch(error=>Alert.alert('Chưa chuyển được cơ sở',error instanceof Error?error.message:'Vui lòng thử lại.'));
                      }else setSelectedStore(String(st.id));
                      setStoreModalOpen(false);
                    }}
                    style={[
                      styles.storeOption,
                      {
                        backgroundColor: isSelected
                          ? theme.tint
                          : "transparent",
                        borderBottomColor: theme.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        flex: 1,
                        color: isSelected ? theme.primary : theme.text,
                        fontWeight: isSelected ? "700" : "500",
                        fontSize: 15,
                      }}
                    >
                      {st.name}
                    </Text>
                    {isSelected && <Check size={18} color={theme.primary} />}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: 16,
    gap: 16,
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
  },
  topBar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
  },
  iconButton: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    borderWidth: 1,
  },
  headerBlock: {
    gap: 6,
  },
  pageTitle: {
    fontSize: 26,
    fontWeight: "800",
    letterSpacing: -0.5,
  },
  revenueIcon: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  revenueRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    columnGap: 10,
    rowGap: 3,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
  },
  revenueColumn: { flexDirection: "column", alignItems: "stretch", flexWrap: "nowrap" },
  storePill: {
    borderWidth: 1,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    ...cardShadow,
  },
  searchBox: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  gridItem: {
    width: "48%",
    flexGrow: 1,
    borderWidth: 1,
    borderRadius: 13,
    padding: 13,
    gap: 5,
    ...cardShadow,
  },
  gridItemWide: { width: "100%" },
  gridItemFull: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  gridIcon: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 2,
  },
  gridTitle: {
    fontSize: 14.5,
    fontWeight: "700",
  },
  gridDesc: {
    fontSize: 12,
    lineHeight: 16,
  },
  statCard: {
    borderWidth: 1,
    borderRadius: 13,
    padding: 13,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    ...cardShadow,
  },
  stackedStat: { flexDirection: "column", alignItems: "stretch", gap: 4 },
  statHeading: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  statNumber: {
    flexShrink: 1,
    fontSize: 24,
    fontWeight: "800",
    minWidth: 44,
    textAlign: "center",
  },
  statLabel: {
    fontSize: 15,
    fontWeight: "700",
  },
  miniCard: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    justifyContent: "center",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    maxHeight: "90%",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    padding: 20,
    paddingBottom: 34,
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
    marginBottom: 14,
  },
  storeOption: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 14,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderRadius: 8,
  },
});
