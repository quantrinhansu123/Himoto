import { Platform } from "react-native";
import * as Haptics from "expo-haptics";
import * as SecureStore from "expo-secure-store";

const native = Platform.OS === "ios" || Platform.OS === "android";
const settingKey = "himoto.haptics.enabled";
let enabled = false;
const ready = native
  ? SecureStore.getItemAsync(settingKey)
      .then(value => { enabled = value !== "off"; })
      .catch(() => { enabled = true; })
  : Promise.resolve();

export async function readHapticsEnabled() {
  await ready;
  return enabled;
}

export async function setHapticsEnabled(value: boolean) {
  if (!native) return;
  await ready;
  await SecureStore.setItemAsync(settingKey, value ? "on" : "off");
  enabled = value;
  if (value) haptics.selection();
}

// A button and its handler may both signal a tap. A saved record and its
// confirmation toast may likewise signal the same successful write.
let lastTap = -Infinity;
let lastSuccess = -Infinity;
function canHaptic(kind: "tap" | "success" | "alert") {
  if (!native || !enabled) return false;
  const now = performance.now();
  if (kind === "tap" && now - lastTap < 90) return false;
  if (kind === "success" && now - lastSuccess < 350) return false;
  if (kind === "success") lastSuccess = now;
  lastTap = now;
  return true;
}

export const haptics = {
  /** Subtle tick for tab switches and filter chips. */
  selection() {
    if (!canHaptic("tap")) return;
    void Haptics.selectionAsync().catch(() => {});
  },
  /** Crisp light impact for primary button presses. */
  light() {
    if (!canHaptic("tap")) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  },
  /** Distinct medium impact for committing confirmed actions. */
  medium() {
    if (!canHaptic("tap")) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  },
  /** Positive confirmation for check-in/out, biometric unlock, and plate match. */
  success() {
    if (!canHaptic("success")) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  },
  /** Gentle warning cue for destructive actions. */
  warning() {
    if (!canHaptic("alert")) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
  },
  /** Clear error pulse for failed validation, auth, or network writes. */
  error() {
    if (!canHaptic("alert")) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
  },
};
