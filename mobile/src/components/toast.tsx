import { useEffect, useRef, useState } from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from "lucide-react-native";
import { cardShadow, useTheme } from "@/theme";

export type ToastTone = "success" | "info" | "warning" | "error";
type ToastPayload = { id: number; message: string; tone: ToastTone; durationMs: number };
type Listener = (payload: ToastPayload) => void;

const listeners = new Set<Listener>();
let nextId = 1;

export const toast = {
  show(message: string, tone: ToastTone = "success", durationMs = 2600) {
    const clean = message.trim();
    if (!clean) return;
    const payload: ToastPayload = { id: nextId++, message: clean, tone, durationMs };
    for (const listener of listeners) listener(payload);
  },
  success(message: string) {
    toast.show(message, "success", 2400);
  },
  info(message: string) {
    toast.show(message, "info", 2600);
  },
  warning(message: string) {
    toast.show(message, "warning", 3200);
  },
  error(message: string) {
    toast.show(message, "error", 3600);
  },
};

export function ToastHost() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [current, setCurrent] = useState<ToastPayload | null>(null);
  const [opacity] = useState(() => new Animated.Value(0));
  const [translateY] = useState(() => new Animated.Value(-16));
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onToast: Listener = (payload) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      setCurrent(payload);
      opacity.setValue(0);
      translateY.setValue(-16);
      Animated.parallel([
        Animated.timing(opacity, { toValue: 1, duration: 180, useNativeDriver: Platform.OS !== "web" }),
        Animated.timing(translateY, { toValue: 0, duration: 180, useNativeDriver: Platform.OS !== "web" }),
      ]).start();
      timerRef.current = setTimeout(() => {
        Animated.parallel([
          Animated.timing(opacity, { toValue: 0, duration: 180, useNativeDriver: Platform.OS !== "web" }),
          Animated.timing(translateY, { toValue: -12, duration: 180, useNativeDriver: Platform.OS !== "web" }),
        ]).start(({ finished }) => {
          if (finished) setCurrent((prev) => (prev?.id === payload.id ? null : prev));
        });
      }, payload.durationMs);
    };
    listeners.add(onToast);
    return () => {
      listeners.delete(onToast);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [opacity, translateY]);

  if (!current) return null;

  const palette =
    current.tone === "success"
      ? { bg: theme.surface, border: theme.success, icon: theme.success, Icon: CheckCircle2 }
      : current.tone === "warning"
        ? { bg: theme.surface, border: theme.warning, icon: theme.warning, Icon: AlertTriangle }
        : current.tone === "error"
          ? { bg: theme.surface, border: theme.danger, icon: theme.danger, Icon: AlertCircle }
          : { bg: theme.surface, border: theme.info, icon: theme.info, Icon: Info };

  const Icon = palette.Icon;

  return (
    <View pointerEvents="box-none" style={[styles.wrap, { top: Math.max(insets.top, 12) + 8 }]}>
      <Animated.View style={{ opacity, transform: [{ translateY }], width: "100%", maxWidth: 440 }}>
        <Pressable
          accessibilityRole="alert"
          onPress={() => setCurrent(null)}
          style={[
            styles.pill,
            cardShadow,
            { backgroundColor: palette.bg, borderColor: palette.border },
          ]}
        >
          <Icon size={18} color={palette.icon} accessible={false} />
          <Text style={[styles.text, { color: theme.text }]}>{current.message}</Text>
        </Pressable>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    left: 16,
    right: 16,
    zIndex: 9999,
    alignItems: "center",
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 14,
    borderWidth: 1.5,
  },
  text: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: "700",
    lineHeight: 19,
  },
});
