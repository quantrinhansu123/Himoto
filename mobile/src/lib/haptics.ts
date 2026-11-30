import { Platform } from "react-native";
import * as Haptics from "expo-haptics";

const canHaptic = () => Platform.OS === "ios" || Platform.OS === "android";

export const haptics = {
  /** Subtle tick for tab switches and filter chips. */
  selection() {
    if (!canHaptic()) return;
    void Haptics.selectionAsync().catch(() => {});
  },
  /** Crisp light impact for primary button presses. */
  light() {
    if (!canHaptic()) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  },
  /** Distinct medium impact for committing confirmed actions. */
  medium() {
    if (!canHaptic()) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  },
  /** Positive confirmation for check-in/out, biometric unlock, and plate match. */
  success() {
    if (!canHaptic()) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  },
  /** Gentle warning cue for destructive actions. */
  warning() {
    if (!canHaptic()) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
  },
  /** Clear error pulse for failed validation, auth, or network writes. */
  error() {
    if (!canHaptic()) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
  },
};
