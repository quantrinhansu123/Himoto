import { usePathname } from 'expo-router';
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { AlertTriangle, Download, RefreshCw, X } from "lucide-react-native";
import { apiOrigin } from "@/lib/api";
import { activeWork } from "@/lib/active-work";
import { haptics } from "@/lib/haptics";
import { useTheme } from "@/theme";
import {
  isMobileAppVersionPolicy,
  isVersionOutdated,
  type MobileAppVersionPolicy,
} from "../../../shared/mobile-app-version";

const OTA_CHECK_INTERVAL_MS = 15 * 60_000;
const VERSION_CHECK_INTERVAL_MS = 60 * 60_000;
const BUSY_ROUTE_RE =
  /^\/(?:return|return-editor|return-correction|payment|contract-edit|contract-correction|contract-lifecycle|contract-operation|contract-telegram|contract-approval|draft|draft-work|draft-work-media|draft-delete|swap|swap-editor|renewal|renewal-payment|deposit-refund|recovery|recovery-editor|record-media|record-video|media-delete|customer-photo-copy|customer|vehicle-editor|vehicle-transfer-editor|vehicle-status-editor|transfer-telegram|shift-editor|shift-audit|shift-video|attendance|battery-editor|battery-action|battery-media|backfill|backfill-contract|staff-editor|store-editor|managed-account-editor|cashbook-account-editor|reminder-editor|collection-followup|call-queue|import-|vehicle-import|customer-store-import|bulk-delete|change-password)(?:\/|$)/;

export function AppUpdateBridge() {
  const path = usePathname();
  const editingRoute = BUSY_ROUTE_RE.test(path);
  const [workBusy, setWorkBusy] = useState(() => activeWork.isBusy());
  useEffect(() => activeWork.subscribe(() => setWorkBusy(activeWork.isBusy())), []);
  const editing = editingRoute || workBusy;
  const editingRef = useRef(editing);
  useEffect(() => {
    editingRef.current = editing;
  }, [editing]);
  const theme = useTheme();
  const state = Updates.useUpdates();
  const runningOta = useRef(false);
  const lastOtaCheck = useRef(0);
  const runningPolicy = useRef(false);
  const lastPolicyCheck = useRef(0);

  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState("");
  const [dismissedId, setDismissedId] = useState<string | null>(null);
  const [dismissedSoftVersion, setDismissedSoftVersion] = useState<string | null>(null);
  const [policy, setPolicy] = useState<MobileAppVersionPolicy | null>(null);

  const currentVersion =
    Constants.expoConfig?.version || Updates.runtimeVersion || "";
  const downloadedId = state.downloadedUpdate?.updateId || "pending";

  useEffect(() => {
    if (Platform.OS === "web") return;
    let alive = true;

    async function checkOta() {
      if (
        __DEV__ ||
        !Updates.isEnabled ||
        editingRef.current ||
        activeWork.isUploading() ||
        runningOta.current ||
        Date.now() - lastOtaCheck.current < OTA_CHECK_INTERVAL_MS
      ) {
        return;
      }
      runningOta.current = true;
      lastOtaCheck.current = Date.now();
      try {
        const result = await Updates.checkForUpdateAsync();
        if (result.isAvailable && !editingRef.current && !activeWork.isUploading()) {
          await Updates.fetchUpdateAsync();
        }
      } catch {
        /* Retry on the next foreground; an update outage must not interrupt work. */
      } finally {
        runningOta.current = false;
      }
    }

    async function checkVersionPolicy() {
      if (
        editingRef.current ||
        runningPolicy.current ||
        Date.now() - lastPolicyCheck.current < VERSION_CHECK_INTERVAL_MS
      ) {
        return;
      }
      runningPolicy.current = true;
      lastPolicyCheck.current = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const origin = apiOrigin(
          process.env.EXPO_PUBLIC_API_URL || "https://himoto.vercel.app",
          __DEV__,
        );
        const response = await fetch(`${origin}/api/mobile/v1/app-version`, {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        if (!response.ok) return;
        const body: unknown = await response.json().catch(() => null);
        if (alive && isMobileAppVersionPolicy(body)) {
          setPolicy(body);
        }
      } catch {
        /* Silent fallback when offline or before server endpoint rollout. */
      } finally {
        clearTimeout(timer);
        runningPolicy.current = false;
      }
    }

    const startupTimer = setTimeout(() => {
      if (!alive) return;
      // app.json already checks OTA automatically ON_LOAD; avoid a duplicate startup checkForUpdateAsync().
      lastOtaCheck.current = Date.now();
      void checkVersionPolicy();
    }, 2500);

    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") {
        setTimeout(() => {
          if (!alive) return;
          void checkOta();
          void checkVersionPolicy();
        }, 1200);
      }
    });

    return () => {
      alive = false;
      clearTimeout(startupTimer);
      subscription.remove();
    };
  }, []);

  async function applyNow() {
    if (applying || editing || activeWork.isBusy()) return;
    haptics.medium();
    setApplying(true);
    setApplyError("");
    try {
      await Updates.reloadAsync();
    } catch {
      setApplying(false);
      setApplyError("Chưa khởi động lại được. Vui lòng tắt và mở lại app.");
    }
  }

  if (Platform.OS === "web" || editing) return null;

  const outdated =
    !!policy?.minVersion && isVersionOutdated(currentVersion, policy.minVersion);
  const softOutdated =
    !outdated &&
    !!policy?.latestVersion &&
    isVersionOutdated(currentVersion, policy.latestVersion) &&
    dismissedSoftVersion !== policy.latestVersion;

  if ((outdated || softOutdated) && policy) {
    const downloadUrl =
      Platform.OS === "ios"
        ? policy.iosDownloadUrl
        : policy.androidDownloadUrl;
    const targetVersion = outdated ? policy.minVersion : policy.latestVersion;
    return (
      <SafeAreaView
        edges={["top", "left", "right"]}
        style={[
          styles.banner,
          {
            backgroundColor: outdated ? theme.warningBackground : theme.tint,
            borderBottomColor: outdated ? theme.warning : theme.border,
          },
        ]}
      >
        <View style={styles.row}>
          <AlertTriangle size={18} color={outdated ? theme.warning : theme.primary} accessible={false} />
          <View style={styles.body}>
            <Text style={[styles.title, { color: theme.text }]}>
              {outdated
                ? `Bản cài v${currentVersion} đã cũ (yêu cầu từ v${targetVersion})`
                : `Đã có bản cài Himoto mới v${targetVersion}`}
            </Text>
            <Text style={[styles.subtitle, { color: theme.muted }]}>
              {policy.message}
              {!downloadUrl ? " Liên hệ quản trị để nhận tệp cài bản mới nhất." : ""}
            </Text>
          </View>
          {!!downloadUrl && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Tải phiên bản Himoto mới"
              onPress={() => {
                void Linking.openURL(downloadUrl).catch(() => {});
              }}
              style={({ pressed }) => [
                styles.primaryBtn,
                {
                  backgroundColor: theme.primary,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Download size={14} color={theme.primaryText} accessible={false} />
              <Text style={[styles.primaryBtnText, { color: theme.primaryText }]}>
                Tải bản mới
              </Text>
            </Pressable>
          )}
          {softOutdated && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Để sau"
              hitSlop={8}
              onPress={() => setDismissedSoftVersion(policy.latestVersion)}
              style={({ pressed }) => [styles.closeBtn, { opacity: pressed ? 0.6 : 1 }]}
            >
              <X size={17} color={theme.muted} accessible={false} />
            </Pressable>
          )}
        </View>
      </SafeAreaView>
    );
  }

  if (__DEV__ || !state.isUpdatePending || dismissedId === downloadedId) {
    return null;
  }

  // Never reload automatically while an employee is entering a transaction;
  // offer an explicit 1-tap apply button so updates don't sit unapplied for days.
  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={[
        styles.banner,
        {
          backgroundColor: theme.tint,
          borderBottomColor: theme.border,
        },
      ]}
    >
      <View style={styles.row}>
        <RefreshCw size={17} color={theme.primary} accessible={false} />
        <View style={styles.body}>
          <Text
            accessibilityLiveRegion="polite"
            style={[styles.title, { color: theme.text }]}
          >
            Đã sẵn sàng bản cập nhật mới
          </Text>
          <Text style={[styles.subtitle, { color: theme.muted }]}>
            {applyError ||
              "Chạm Cập nhật ngay để áp dụng giao diện & tính năng mới nhất."}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cập nhật ngay"
          disabled={applying}
          onPress={() => {
            void applyNow();
          }}
          style={({ pressed }) => [
            styles.primaryBtn,
            {
              backgroundColor: theme.primary,
              opacity: applying ? 0.7 : pressed ? 0.85 : 1,
            },
          ]}
        >
          {applying ? (
            <ActivityIndicator size="small" color={theme.primaryText} />
          ) : (
            <Text style={[styles.primaryBtnText, { color: theme.primaryText }]}>
              Cập nhật ngay
            </Text>
          )}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Để sau"
          disabled={applying}
          hitSlop={8}
          onPress={() => setDismissedId(downloadedId)}
          style={({ pressed }) => [
            styles.closeBtn,
            { opacity: pressed ? 0.6 : 1 },
          ]}
        >
          <X size={17} color={theme.muted} accessible={false} />
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  banner: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    maxWidth: 760,
    width: "100%",
    alignSelf: "center",
  },
  body: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 13.5,
    fontWeight: "700",
    lineHeight: 18,
  },
  subtitle: {
    fontSize: 12,
    lineHeight: 17,
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 9,
  },
  primaryBtnText: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  closeBtn: {
    minWidth: 32,
    minHeight: 36,
    alignItems: "center",
    justifyContent: "center",
  },
});
