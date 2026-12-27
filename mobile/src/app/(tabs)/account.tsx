import { router } from "expo-router";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Linking, Platform, Pressable, RefreshControl, ScrollView, Switch, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  BookOpen,
  CloudOff,
  KeyRound,
  LogOut,
  Menu,
  RefreshCw,
  ShieldCheck,
} from "lucide-react-native";
import * as Updates from "expo-updates";
import Constants from "expo-constants";
import {
  Button,
  Card,
  InfoBanner,
  InlineError,
  KeyValueRow,
  ListActionRow,
  StatusBadge,
} from "@/components/ui";
import { DraftWorkList } from "@/components/draft-work-list";
import { BiometricSettings } from "@/components/biometric-settings";
import { PendingWriteRecovery } from "@/components/pending-write-recovery";
import { ManagementDrawer } from "@/components/management-drawer";
import { useSession } from "@/providers/session";
import { useWorkspace } from "@/hooks/use-workspace";
import { useTextLayout } from "@/hooks/use-text-layout";
import { usePullToRefresh } from "@/hooks/use-pull-to-refresh";
import { readHapticsEnabled, setHapticsEnabled } from "@/lib/haptics";
import { activeWork } from "@/lib/active-work";
import { apiOrigin } from "@/lib/api";
import {
  isMobileAppVersionPolicy,
  isVersionOutdated,
  type MobileAppVersionPolicy,
} from "../../../../shared/mobile-app-version";
import { dateTime, roles, useTheme } from "@/theme";

function HapticSetting() {
  const theme = useTheme();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void readHapticsEnabled().then(value => { if (active) setEnabled(value); });
    return () => { active = false; };
  }, []);

  async function toggle(value: boolean) {
    if (saving || enabled === null) return;
    setSaving(true);
    setFailed(false);
    try {
      await setHapticsEnabled(value);
      setEnabled(value);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={{ color: theme.text, fontSize: 15, fontWeight: "600" }}>Rung khi thao tác</Text>
          <Text style={{ color: theme.muted, fontSize: 13 }}>Phản hồi khi chạm và khi lưu thành công trên máy này.</Text>
        </View>
        <Switch
          accessibilityLabel="Rung khi thao tác"
          value={enabled === true}
          disabled={saving || enabled === null}
          trackColor={{ true: theme.primary }}
          thumbColor={Platform.OS === "android" ? "#FFFFFF" : undefined}
          onValueChange={toggle}
        />
      </View>
      {failed && <InlineError message="Chưa lưu được tùy chọn rung. Vui lòng thử lại." />}
    </Card>
  );
}

export default function Account() {
  const theme = useTheme();
  const { textWidth } = useTextLayout();
  const stacked = textWidth < 320;
  const { api, session, logout, restore } = useSession();
  const workspace = useWorkspace();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState(false);
  const [updateMessage, setUpdateMessage] = useState("");
  const [versionPolicy, setVersionPolicy] = useState<MobileAppVersionPolicy | null>(null);
  const updateState = Updates.useUpdates();
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const pullRefresh = usePullToRefresh(async () => {
    await Promise.allSettled([workspace.refetch(), restore(true)]);
  });
  useEffect(() => {
    const host = globalThis as { __himotoTabPressListeners?: Map<string, Set<() => void>> };
    if (!host.__himotoTabPressListeners) host.__himotoTabPressListeners = new Map();
    const map = host.__himotoTabPressListeners;
    let set = map.get("account");
    if (!set) { set = new Set(); map.set("account", set); }
    const listener = () => { scrollRef.current?.scrollTo({ y: 0, animated: true }); };
    set.add(listener);
    return () => { set?.delete(listener); };
  }, []);

  async function handleCheckUpdate() {
    if (checkingUpdate) return;
    setAvailableUpdate(false);
    setCheckingUpdate(true);
    setUpdateMessage("Đang kiểm tra bản cập nhật…");
    let latestPolicy: MobileAppVersionPolicy | null = null;
    try {
      const origin = apiOrigin(process.env.EXPO_PUBLIC_API_URL || "https://himoto.vercel.app", __DEV__);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(`${origin}/api/mobile/v1/app-version`, {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        if (res.ok) {
          const body: unknown = await res.json().catch(() => null);
          if (isMobileAppVersionPolicy(body)) {
            latestPolicy = body;
            setVersionPolicy(body);
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      /* Policy check is advisory when offline or unavailable. */
    }

    const nativeVersion = Constants.expoConfig?.version || Updates.runtimeVersion || "";
    const minOutdated = !!latestPolicy?.minVersion && isVersionOutdated(nativeVersion, latestPolicy.minVersion);
    const softOutdated = !minOutdated && !!latestPolicy?.latestVersion && isVersionOutdated(nativeVersion, latestPolicy.latestVersion);
    if (minOutdated && latestPolicy) {
      setUpdateMessage(`Bản cài v${nativeVersion} đã cũ (yêu cầu từ v${latestPolicy.minVersion}). ${latestPolicy.message}`);
      setCheckingUpdate(false);
      return;
    }

    if (__DEV__ || !Updates.isEnabled) {
      setUpdateMessage(
        softOutdated && latestPolicy
          ? `Đã có bản cài Himoto v${latestPolicy.latestVersion}. ${latestPolicy.message}`
          : "Bản thử nghiệm không nhận cập nhật OTA tự động. Dùng bản Himoto đã cài chính thức.",
      );
      setCheckingUpdate(false);
      return;
    }
    try {
      const update = updateState.isUpdatePending ? null : await Updates.checkForUpdateAsync();
      if (!update || update.isAvailable || update.isRollBackToEmbedded) {
        setAvailableUpdate(true);
        setUpdateMessage("Có bản cập nhật OTA mới. Nhấn Cập nhật ngay để áp dụng.");
      } else if (softOutdated && latestPolicy) {
        setUpdateMessage(`Bản OTA đã mới nhất cho runtime v${nativeVersion}. Đã có bản cài v${latestPolicy.latestVersion}: ${latestPolicy.message}`);
      } else {
        setUpdateMessage("Ứng dụng đang ở phiên bản mới nhất trên hệ thống.");
      }
    } catch (cause) {
      setUpdateMessage(`Chưa thể kiểm tra: ${(cause as Error).message}`);
    } finally {
      setCheckingUpdate(false);
    }
  }

  async function applyUpdate() {
    if (checkingUpdate || (!availableUpdate && !updateState.isUpdatePending)) return;
    if (activeWork.isBusy()) {
      setUpdateMessage("Đang có ảnh tải lên hoặc biểu mẫu chưa lưu. Hoàn tất thao tác trước khi khởi động lại ứng dụng.");
      return;
    }
    setCheckingUpdate(true);
    try {
      if (!updateState.isUpdatePending) {
        setUpdateMessage("Đang tải bản cập nhật…");
        const result = await Updates.fetchUpdateAsync();
        if (!result.isNew && !result.isRollBackToEmbedded) {
          setAvailableUpdate(false);
          setUpdateMessage("Ứng dụng đang ở phiên bản mới nhất trên hệ thống.");
          return;
        }
      }
      setUpdateMessage("Đang khởi động lại ứng dụng…");
      await Updates.reloadAsync();
    } catch (cause) {
      setUpdateMessage(`Chưa thể cập nhật. Vui lòng thử lại. ${(cause as Error).message}`);
    } finally {
      setCheckingUpdate(false);
    }
  }

  async function signOut() {
    setBusy(true);
    setError("");
    try {
      await logout();
    } catch {
      setError("Chưa đăng xuất được trên máy chủ. Kiểm tra mạng và thử lại.");
    } finally {
      setBusy(false);
    }
  }

  const store = session?.user.allStores
    ? "Toàn bộ cơ sở"
    : workspace.data?.stores.find((item) => item.id === session?.user.storeId)
        ?.name || "Cơ sở được phân công";
  const roleLabel = roles[session?.user.role || ""] || "Nhân viên";
  const baseVersion = Constants.expoConfig?.version || Updates.runtimeVersion || "1.0";
  const runtimeVersion = Updates.runtimeVersion || baseVersion;
  const otaShortId = Updates.updateId ? Updates.updateId.slice(0, 8) : null;
  const otaCreatedAt = Updates.createdAt ? dateTime(Updates.createdAt.toISOString()) : null;
  const versionText = otaShortId ? `v${baseVersion} · ${otaShortId}` : `v${baseVersion}`;
  const pendingOta = Platform.OS !== "web" && !__DEV__ && updateState.isUpdatePending;
  const pendingOtaId = updateState.downloadedUpdate?.updateId?.slice(0, 8) || null;
  const policyDownloadUrl = versionPolicy
    ? (Platform.OS === "ios" ? versionPolicy.iosDownloadUrl : versionPolicy.androidDownloadUrl)
    : "";
  const policyOutdated = !!versionPolicy && (
    (!!versionPolicy.minVersion && isVersionOutdated(baseVersion, versionPolicy.minVersion)) ||
    (!!versionPolicy.latestVersion && isVersionOutdated(baseVersion, versionPolicy.latestVersion))
  );
  const updateSubtitle = pendingOta
    ? `Đã tải sẵn bản OTA${pendingOtaId ? ` ${pendingOtaId}` : ""} · Chạm Cập nhật ngay để áp dụng`
    : otaShortId
      ? `Runtime ${runtimeVersion} · OTA ${otaShortId}${otaCreatedAt ? ` · ${otaCreatedAt}` : ""}`
      : `Runtime ${runtimeVersion} · Cập nhật trực tiếp không cần cài lại`;
  const initials = (session?.user.name || "HM")
    .trim()
    .split(/\s+/)
    .slice(-2)
    .map((part) => part[0]?.toUpperCase() || "")
    .join("");

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={{ flex: 1, backgroundColor: theme.background }}
    >
      <ScrollView
        ref={scrollRef}
        refreshControl={<RefreshControl {...pullRefresh} tintColor={theme.primary} />}
        contentContainerStyle={{
          padding: 16,
          paddingBottom: 36,
          gap: 14,
          maxWidth: 760,
          width: "100%",
          alignSelf: "center",
        }}
      >
        <View
          style={{
            flexDirection: stacked ? "column" : "row",
            justifyContent: "space-between",
            alignItems: stacked ? "flex-start" : "center",
            gap: 10,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: stacked ? 0 : 1 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Mở danh mục quản lý"
              onPress={() => setDrawerOpen(true)}
              style={({ pressed }) => ({
                width: 40,
                height: 40,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.border,
                backgroundColor: theme.surface,
                alignItems: "center",
                justifyContent: "center",
                opacity: pressed ? 0.65 : 1,
              })}
            >
              <Menu size={20} color={theme.text} accessible={false} />
            </Pressable>
            <Text
              accessibilityRole="header"
              maxFontSizeMultiplier={1.8}
              style={{ color: theme.text, fontSize: 22, fontWeight: "800", flexShrink: 1 }}
            >
              Tài khoản
            </Text>
          </View>
          <Text style={{ color: theme.muted, fontSize: 12.5, fontWeight: "600" }}>
            Himoto {versionText}
          </Text>
        </View>

        {/* Enterprise Profile Hero Card */}
        <Card style={{ gap: 12, padding: 16 }}>
          <View style={{ flexDirection: stacked ? "column" : "row", alignItems: stacked ? "flex-start" : "center", gap: 13 }}>
            <View
              style={{
                width: 52,
                height: 52,
                borderRadius: 26,
                backgroundColor: theme.primary,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Text
                maxFontSizeMultiplier={1.25}
                numberOfLines={1}
                adjustsFontSizeToFit
                style={{
                  color: theme.primaryText,
                  fontSize: 18,
                  fontWeight: "800",
                }}
              >
                {initials || "HM"}
              </Text>
            </View>
            <View style={{ flex: stacked ? 0 : 1, gap: 3, maxWidth: "100%" }}>
              <Text
                style={{ color: theme.text, fontSize: 18, fontWeight: "800" }}
              >
                {session?.user.name}
              </Text>
              <Text
                selectable
                style={{ color: theme.muted, fontSize: 13 }}
              >
                {session?.user.email}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
                <StatusBadge status="active" label={roleLabel} />
              </View>
            </View>
          </View>
          <View
            style={{
              borderTopWidth: 1,
              borderTopColor: theme.border,
              paddingTop: 10,
              gap: 3,
            }}
          >
            <KeyValueRow label="Phạm vi cơ sở" value={store} strong />
            <KeyValueRow
              label={
                session?.refreshExpiresAt
                  ? "Duy trì đăng nhập đến"
                  : "Phiên làm việc đến"
              }
              value={dateTime(
                session?.refreshExpiresAt || session?.expiresAt || "",
              )}
            />
          <KeyValueRow
              label="Phiên bản ứng dụng"
              value={`v${baseVersion} (runtime ${runtimeVersion}${otaShortId ? ` · OTA ${otaShortId}` : ""})`}
            />
            {Updates.createdAt && (
              <KeyValueRow
                label="Bản cập nhật OTA"
                value={dateTime(Updates.createdAt.toISOString())}
              />
            )}
          </View>
        </Card>

        {/* Grouped Enterprise Settings List */}
        <Card style={{ paddingVertical: 4, paddingHorizontal: 14 }}>
          <ListActionRow
            title="Đổi mật khẩu tài khoản"
            subtitle="Cập nhật mật khẩu đăng nhập hệ thống"
            icon={<KeyRound size={18} color={theme.info} accessible={false} />}
            iconBg={theme.infoBackground}
            onPress={() => router.push("/change-password")}
          />
          <ListActionRow
            title="Hướng dẫn và hỏi đáp"
            subtitle="Quy trình thao tác, sổ tay 18 chương & FAQ"
            icon={<BookOpen size={18} color={theme.success} accessible={false} />}
            iconBg={theme.successBackground}
            onPress={() => router.push("/guide")}
          />
          <ListActionRow
            title="Dữ liệu offline & Đồng bộ"
            subtitle="Theo dõi bản nháp lưu máy và phiên chờ gửi"
            icon={<CloudOff size={18} color={theme.warning} accessible={false} />}
            iconBg={theme.warningBackground}
            onPress={() => router.navigate("/offline-sync")}
          />
          <ListActionRow
            title="Kiểm tra bản cập nhật mới"
            subtitle={updateSubtitle}
            rightText={versionText}
            icon={<RefreshCw size={18} color={theme.accent} accessible={false} />}
            iconBg={theme.accentBackground}
            loading={checkingUpdate}
            divider={false}
            onPress={() => {
              void handleCheckUpdate();
            }}
          />
          {(!!updateMessage || pendingOta) && (
            <View style={{ gap: 8, paddingBottom: 10 }}>
              <InfoBanner
                tone={policyOutdated ? "warning" : "info"}
                title={pendingOta ? "Bản cập nhật đã sẵn sàng" : "Trạng thái cập nhật"}
                message={
                  updateMessage ||
                  `Đã tải sẵn bản cập nhật OTA${pendingOtaId ? ` (${pendingOtaId})` : ""}. Lưu công việc rồi chạm Cập nhật ngay để áp dụng.`
                }
              />
              {(availableUpdate || pendingOta) && (
                <Button label="Cập nhật ngay" disabled={checkingUpdate} onPress={applyUpdate} />
              )}
              {policyOutdated && !!policyDownloadUrl && (
                <Button
                  secondary
                  label="Tải bản cài Himoto mới"
                  onPress={() => {
                    void Linking.openURL(policyDownloadUrl).catch(() => {});
                  }}
                />
              )}
            </View>
          )}
        </Card>

        {Platform.OS !== "web" && <HapticSetting />}
        <BiometricSettings />
        {api && session && (
          <DraftWorkList
            key={`${api.origin}:${session.user.id}:${session.token}:${session.user.storeId}:${session.user.allStores}:${session.user.permissions.join(",")}`}
          />
        )}
        {api && session && (
          <PendingWriteRecovery
            key={`${api.origin}:${session.token}:${session.user.storeId}:${session.user.allStores}:${session.user.permissions.join(",")}`}
          />
        )}

        <View
          style={{
            flexDirection: "row",
            gap: 10,
            paddingHorizontal: 4,
            alignItems: "flex-start",
          }}
        >
          <ShieldCheck size={18} color={theme.success} accessible={false} />
          <Text
            style={{
              color: theme.muted,
              fontSize: 12.5,
              lineHeight: 18,
              flex: 1,
            }}
          >
            Quyền truy cập do quản trị viên quản lý. Đăng xuất khi kết thúc ca
            hoặc trước khi bàn giao thiết bị.
          </Text>
        </View>

        {!!error && <InlineError message={error} />}

        <Button
          label="Đăng xuất"
          danger
          loading={busy}
          icon={<LogOut size={16} color={theme.danger} accessible={false} />}
          onPress={() => {
            void signOut();
          }}
        />
      </ScrollView>
      <ManagementDrawer visible={drawerOpen} onClose={() => setDrawerOpen(false)} />
    </SafeAreaView>
  );
}
