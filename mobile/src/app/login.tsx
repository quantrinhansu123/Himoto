import { useEffect, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputInstance,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  Check,
  Eye,
  EyeOff,
  Fingerprint,
  LockKeyhole,
  ScanFace,
  Trash2,
} from "lucide-react-native";
import { Brand, Button, InfoBanner, InlineError } from "@/components/ui";
import { activeWork } from "@/lib/active-work";
import { ApiError } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import {
  biometricLabel,
  biometricLock,
  type BiometricKind,
  type QuickLoginInfo,
} from "@/lib/biometric-lock";
import { useSession } from "@/providers/session";
import { useTheme } from "@/theme";

export default function Login() {
  const theme = useTheme();
  const { login, origin } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [error, setError] = useState("");
  const [expiredNotice] = useState(() => activeWork.consumeSessionExpiredNotice());
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricKind, setBiometricKind] = useState<BiometricKind>("biometric");
  const [quickLogin, setQuickLogin] = useState<QuickLoginInfo | null>(null);
  const [saveQuickLogin, setSaveQuickLogin] = useState(true);
  const passwordInput = useRef<TextInputInstance>(null);

  useEffect(() => {
    if (Platform.OS === "web") return;
    let alive = true;
    const load = async () => {
      const [avail, kind, saved] = await Promise.all([
        biometricLock.available(),
        biometricLock.kind(),
        origin ? biometricLock.quickLoginInfo(origin) : Promise.resolve(null),
      ]);
      if (!alive) return;
      setBiometricAvailable(avail);
      setBiometricKind(kind);
      setQuickLogin(saved);
      if (saved) {
        setEmail((current) => current || saved.login);
        setSaveQuickLogin(true);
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
  }, [origin]);

  async function submit() {
    if (busy || biometricBusy) return;
    if (!email.trim() || !password) {
      setError("Nhập tài khoản và mật khẩu để tiếp tục.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await login(
        email.trim(),
        password,
        biometricAvailable ? { saveQuickLogin } : undefined,
      );
      haptics.success();
      setPassword("");
    } catch (failure) {
      haptics.error();
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submitQuickLogin() {
    if (busy || biometricBusy || !origin || !quickLogin) return;
    setBiometricBusy(true);
    setError("");
    try {
      const cred = await biometricLock.authenticateQuickLogin(origin);
      try {
        await login(cred.login, cred.password, { saveQuickLogin: true });
        haptics.success();
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 401) {
          await biometricLock.clearQuickLogin(origin).catch(() => {});
          setQuickLogin(null);
          setEmail(cred.login);
          throw new Error(
            "Mật khẩu tài khoản đã thay đổi. Vui lòng nhập mật khẩu mới để cập nhật đăng nhập nhanh.",
          );
        }
        throw cause;
      }
    } catch (failure) {
      haptics.error();
      setError((failure as Error).message);
    } finally {
      setBiometricBusy(false);
    }
  }

  async function forgetQuickLogin() {
    if (!origin || busy || biometricBusy) return;
    await biometricLock.clearQuickLogin(origin).catch(() => {});
    setQuickLogin(null);
  }

  const label = biometricLabel(biometricKind);
  const BiometricIcon = biometricKind === "face" ? ScanFace : Fingerprint;
  const locked = busy || biometricBusy;

  const inputStyle = [
    styles.input,
    {
      color: theme.text,
      backgroundColor: theme.surface,
      borderColor: theme.controlBorder,
    },
  ];
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.container}
        >
          <View style={styles.top}>
            <View style={{ alignSelf: "center" }}>
              <Brand highlight />
            </View>
            <Text style={[styles.eyebrow, { color: theme.muted }]}>
              KHÔNG GIAN LÀM VIỆC
            </Text>
          </View>
          <View style={{ gap: 12 }}>
            <Text
              accessibilityRole="header"
              style={[styles.heading, { color: theme.text }]}
            >
              Đăng nhập
            </Text>
            {!!expiredNotice && (
              <InfoBanner tone="warning" title="Phiên đăng nhập đã hết hạn" message={expiredNotice} />
            )}
            <Text style={[styles.label, { color: theme.text }]}>Tài khoản</Text>
            <TextInput
              nativeID="himoto-account-input"
              accessibilityLabel="Tài khoản"
              value={email}
              onChangeText={setEmail}
              style={inputStyle}
              placeholder="Email hoặc tên đăng nhập"
              placeholderTextColor={theme.muted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType={
                Platform.OS === "android" ? "visible-password" : "email-address"
              }
              spellCheck={false}
              autoComplete="username"
              textContentType="username"
              returnKeyType="next"
              onSubmitEditing={() => passwordInput.current?.focus()}
              editable={!locked}
              maxLength={254}
            />
            <Text style={[styles.label, { color: theme.text }]}>Mật khẩu</Text>
            <View style={{ position: "relative" }}>
              <TextInput
                ref={passwordInput}
                accessibilityLabel="Mật khẩu"
                value={password}
                onChangeText={setPassword}
                style={[inputStyle, { paddingRight: 60 }]}
                secureTextEntry={!visible}
                placeholder="Nhập mật khẩu"
                placeholderTextColor={theme.muted}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="current-password"
                textContentType="password"
                returnKeyType="go"
                onSubmitEditing={() => {
                  void submit();
                }}
                editable={!locked}
                maxLength={256}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={visible ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                onPress={() => setVisible((value) => !value)}
                style={styles.eye}
              >
                {visible ? (
                  <EyeOff color={theme.muted} size={21} />
                ) : (
                  <Eye color={theme.muted} size={21} />
                )}
              </Pressable>
            </View>
            {biometricAvailable && (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: saveQuickLogin, disabled: locked }}
                disabled={locked}
                onPress={() => setSaveQuickLogin((value) => !value)}
                style={styles.checkRow}
              >
                <View
                  style={[
                    styles.checkbox,
                    {
                      borderColor: saveQuickLogin
                        ? theme.primary
                        : theme.controlBorder,
                      backgroundColor: saveQuickLogin
                        ? theme.primary
                        : theme.surface,
                    },
                  ]}
                >
                  {saveQuickLogin && (
                    <Check size={14} color={theme.primaryText} strokeWidth={3} />
                  )}
                </View>
                <Text style={[styles.checkLabel, { color: theme.text }]}>
                  Lưu đăng nhập nhanh bằng {label} trên máy này
                </Text>
              </Pressable>
            )}
            {!!error && <InlineError message={error} />}
            <View style={{ height: 4 }} />
            <Button
              label="Đăng nhập"
              loading={busy}
              disabled={biometricBusy}
              onPress={() => {
                void submit();
              }}
            />
            {biometricAvailable && quickLogin && (
              <View
                style={[
                  styles.quickBox,
                  {
                    backgroundColor: theme.surface,
                    borderColor: theme.border,
                  },
                ]}
              >
                <Button
                  secondary
                  label={`Đăng nhập nhanh bằng ${label}`}
                  loading={biometricBusy}
                  disabled={busy}
                  icon={
                    <BiometricIcon
                      size={18}
                      color={theme.primary}
                      accessible={false}
                    />
                  }
                  onPress={() => {
                    void submitQuickLogin();
                  }}
                />
                <View style={styles.quickMeta}>
                  <Text
                    style={{ color: theme.muted, fontSize: 12.5, flex: 1 }}
                  >
                    Đã lưu:{" "}
                    <Text style={{ color: theme.text, fontWeight: "600" }}>
                      {quickLogin.displayName || quickLogin.login}
                    </Text>
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Xóa đăng nhập nhanh đã lưu"
                    disabled={locked}
                    hitSlop={8}
                    onPress={() => {
                      void forgetQuickLogin();
                    }}
                    style={({ pressed }) => [
                      styles.forgetBtn,
                      { opacity: pressed ? 0.6 : 1 },
                    ]}
                  >
                    <Trash2 size={13} color={theme.muted} accessible={false} />
                    <Text style={{ color: theme.muted, fontSize: 12.5 }}>
                      Xóa
                    </Text>
                  </Pressable>
                </View>
              </View>
            )}
            <View style={styles.note}>
              <LockKeyhole size={15} color={theme.muted} accessible={false} />
              <Text
                style={{
                  color: theme.muted,
                  fontSize: 13,
                  lineHeight: 20,
                  flex: 1,
                }}
              >
                Dùng tài khoản Himoto đã được cấp quyền.
              </Text>
            </View>
          </View>
          <View style={[styles.footer, { borderTopColor: theme.border }]}>
            <Text
              style={{ color: theme.muted, fontSize: 12, letterSpacing: 2 }}
            >
              HIMOTO
            </Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    padding: 24,
    paddingTop: 40,
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    justifyContent: "center",
    gap: 32,
  },
  top: { gap: 18, alignItems: "center", paddingBottom: 12 },
  eyebrow: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 2,
    textAlign: "center",
  },
  heading: { fontSize: 24, fontWeight: "700", marginBottom: 8 },
  label: { fontSize: 14, fontWeight: "600" },
  input: {
    minHeight: 56,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 16,
  },
  eye: {
    position: "absolute",
    right: 4,
    top: 4,
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  checkRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 4,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  checkLabel: {
    fontSize: 13.5,
    lineHeight: 20,
    flex: 1,
  },
  quickBox: {
    marginTop: 4,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    gap: 8,
  },
  quickMeta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 2,
  },
  forgetBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  note: { flexDirection: "row", gap: 8, alignItems: "center", marginTop: 4 },
  footer: {
    paddingTop: 20,
    borderTopWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
});
