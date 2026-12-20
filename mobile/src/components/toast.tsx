import { useEffect, useLayoutEffect, useState } from "react";
import { Animated, Easing, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from "lucide-react-native";
import { cardShadow, useTheme } from "@/theme";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { haptics } from "@/lib/haptics";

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
    if (tone === "success" && listeners.size) haptics.success();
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
  const reduced = useReducedMotion();
  const [current, setCurrent] = useState<ToastPayload | null>(null);
  const [progress] = useState(() => new Animated.Value(1));

  useEffect(() => {
    listeners.add(setCurrent);
    return () => { listeners.delete(setCurrent); };
  }, []);

  useLayoutEffect(() => {
    if (!current) return;
    const dismiss = () => setCurrent(prev => prev?.id === current.id ? null : prev);
    const timing = (toValue: number, duration: number) =>
      Animated.timing(progress, {
        toValue, duration, easing: Easing.out(Easing.cubic),
        isInteraction: false, useNativeDriver: Platform.OS !== "web",
      });
    progress.setValue(reduced ? 1 : 0);
    if (!reduced) timing(1, 280).start();
    const timer = setTimeout(() => {
      if (reduced) dismiss();
      else timing(0, 140).start(({ finished }) => { if (finished) dismiss(); });
    }, current.durationMs);
    return () => {
      clearTimeout(timer);
      progress.stopAnimation();
    };
  }, [current, progress, reduced]);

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
      <Animated.View style={{
        opacity: progress,
        transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [-10, 0] }) }],
        width: "100%", maxWidth: 440,
      }}>
        <Pressable
          accessibilityRole="alert"
          onPress={() => setCurrent(null)}
          style={[
            styles.pill,
            cardShadow,
            { backgroundColor: palette.bg, borderColor: palette.border },
          ]}
        >
          <Animated.View style={current.tone === "success" && !reduced ? {
            transform: [
              { rotate: progress.interpolate({ inputRange: [0, 1], outputRange: ["-18deg", "0deg"] }) },
              { scale: progress.interpolate({ inputRange: [0, 0.74, 1], outputRange: [0.74, 1.1, 1] }) },
            ],
          } : undefined}>
            <Icon size={21} color={palette.icon} accessible={false} />
          </Animated.View>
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
