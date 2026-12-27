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
import { haptics } from "@/lib/haptics";
import { useTheme } from "@/theme";
import {
  isMobileAppVersionPolicy,
  isVersionOutdated,
  type MobileAppVersionPolicy,
} from "../../../shared/mobile-app-version";

const OTA_CHECK_INTERVAL_MS = 5 * 60_000;
const VERSION_CHECK_INTERVAL_MS = 10 * 60_000;

export function AppUpdateBridge() {
  const path = usePathname();
  const editing = /^\/(?:return|return-editor|return-correction|payment|contract-edit|contract-new|swap|renewal)(?:\/|$)/.test(path);
  const theme = useTheme();
  const state = Updates.useUpdates();
  const runningOta = useRef(false);
  const lastOtaCheck = useRef(0);
  const runningPolicy = useRef(false);
  const lastPolicyCheck = useRef(0);

  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState("");
  const [dismissedId, setDismissedId] = useState<string | null>(null);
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
        runningOta.current ||
        Date.now() - lastOtaCheck.current < OTA_CHECK_INTERVAL_MS
      ) {
        return;
      }
      runningOta.current = true;
      lastOtaCheck.current = Date.now();
      try {
        const result = await Updates.checkForUpdateAsync();
        if (result.isAvailable) await Updates.fetchUpdateAsync();
      } catch {
        /* Retry on the next foreground; an update outage must not interrupt work. */
      } finally {
        runningOta.current = false;
      }
    }

    async function checkVersionPolicy() {
      if (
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
      void checkOta();
      void checkVersionPolicy();
    }, 1500);

    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") {
        setTimeout(() => {
          if (!alive) return;
          void checkOta();
          void checkVersionPolicy();
        }, 800);
      }
    });

    return () => {
      alive = false;
      clearTimeout(startupTimer);
      subscription.remove();
    };
  }, []);

  async function applyNow() {
    if (applying || editing) return;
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

  if (Platform.OS === "web") return null;

  const outdated =
    !!policy?.minVersion && isVersionOutdated(currentVersion, policy.minVersion);

  if (outdated && policy) {
    const downloadUrl =
      Platform.OS === "ios"
        ? policy.iosDownloadUrl
        : policy.androidDownloadUrl;
    return (
      <SafeAreaView
        edges={["top", "left", "right"]}
        style={[
          styles.banner,
          {
            backgroundColor: theme.warningBackground,
            borderBottomColor: theme.warning,
          },
        ]}
      >
        <View style={styles.row}>
          <AlertTriangle size={18} color={theme.warning} accessible={false} />
          <View style={styles.body}>
            <Text style={[styles.title, { color: theme.text }]}>
              Bản cài v{currentVersion} đã cũ (yêu cầu từ v{policy.minVersion})
            </Text>
            <Text style={[styles.subtitle, { color: theme.muted }]}>
              {policy.message}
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
        </View>
      </SafeAreaView>
    );
  }

  if (__DEV__ || editing || !state.isUpdatePending || dismissedId === downloadedId) {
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
