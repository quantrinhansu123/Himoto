import { useEffect, useState } from "react";
import { Platform, Text, View } from "react-native";
import { Fingerprint, ScanFace, Trash2 } from "lucide-react-native";
import { useSession } from "@/providers/session";
import {
  biometricLabel,
  biometricLock,
  type BiometricKind,
  type QuickLoginInfo,
} from "@/lib/biometric-lock";
import { useTheme } from "@/theme";
import { Button, Card, InlineError, StatusBadge } from "./ui";

export function BiometricSettings() {
  const { api, session } = useSession();
  const theme = useTheme();
  const [enabled, setEnabled] = useState(false);
  const [kind, setKind] = useState<BiometricKind>("biometric");
  const [quickLogin, setQuickLogin] = useState<QuickLoginInfo | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!api || !session || Platform.OS === "web") return;
    let alive = true;
    const load = async () => {
      try {
        const [value, detectedKind, savedQuick] = await Promise.all([
          biometricLock.enabled(api.origin, session.user.id),
          biometricLock.kind(),
          biometricLock.quickLoginInfo(api.origin),
        ]);
        if (alive) {
          setEnabled(value);
          setKind(detectedKind);
          setQuickLogin(savedQuick);
          setReady(true);
        }
      } catch {
        if (alive) {
          setError("Không đọc được cài đặt mở khóa trên thiết bị.");
        }
      }
    };
    void load();
    const unsubscribe = biometricLock.subscribe(() => {
      void load();
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [api, session]);

  async function toggle() {
    if (!api || !session || busy) return;
    setBusy(true);
    setError("");
    try {
      await biometricLock.set(
        api.origin,
        session.user.id,
        !enabled,
        session.sessionId || session.token,
      );
      setEnabled(!enabled);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function clearQuick() {
    if (!api || busy) return;
    setBusy(true);
    setError("");
    try {
      await biometricLock.clearQuickLogin(api.origin);
      setQuickLogin(null);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (Platform.OS === "web") return null;

  const label = biometricLabel(kind);
  const BiometricIcon = kind === "face" ? ScanFace : Fingerprint;

  return (
    <Card style={{ gap: 12, padding: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View
          style={{
            width: 38,
            height: 38,
            borderRadius: 10,
            backgroundColor: theme.tint,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <BiometricIcon size={20} color={theme.primary} accessible={false} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text
            accessibilityRole="header"
            style={{ color: theme.text, fontSize: 15, fontWeight: "700" }}
          >
            Bảo mật {label}
          </Text>
          <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 17 }}>
            {enabled
              ? "Tự khóa khi rời app sau 1 phút và che màn hình đa nhiệm."
              : "Bảo vệ phiên làm việc mà không cần nhập lại mật khẩu."}
          </Text>
        </View>
        <StatusBadge
          status={enabled ? "active" : "inactive"}
          label={enabled ? "Đang bật" : "Đang tắt"}
        />
      </View>

      <View
        style={{
          borderTopWidth: 1,
          borderTopColor: theme.border,
          paddingTop: 10,
          gap: 6,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "600" }}>
              Đăng nhập nhanh ngoài màn hình đăng nhập
            </Text>
            <Text style={{ color: theme.muted, fontSize: 12, lineHeight: 17 }}>
              {quickLogin
                ? `Đã lưu an toàn trên máy cho ${quickLogin.displayName || quickLogin.login}.`
                : `Chưa lưu. Chọn "Lưu đăng nhập nhanh" khi đăng nhập để bật.`}
            </Text>
          </View>
          {quickLogin && (
            <Button
              size="sm"
              secondary
              danger
              label="Xóa"
              icon={<Trash2 size={14} color={theme.danger} accessible={false} />}
              disabled={busy}
              onPress={() => {
                void clearQuick();
              }}
            />
          )}
        </View>
      </View>

      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <Button
          size="sm"
          secondary={enabled}
          label={enabled ? `Tắt khóa ${label}` : `Bật khóa ${label}`}
          disabled={!ready}
          loading={busy}
          onPress={() => {
            void toggle();
          }}
        />
      </View>
      {!!error && <InlineError message={error} />}
    </Card>
  );
}
