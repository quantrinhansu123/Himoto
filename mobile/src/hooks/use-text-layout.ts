import { useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** Width available to the app's centered, 760-point screens at the default type size. */
export function useTextLayout() {
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const safeWidth = width - insets.left - insets.right;
  const scale = Math.max(1, fontScale);
  return {
    height,
    insets,
    safeWidth,
    scale,
    textWidth: Math.min(safeWidth, 760) / scale,
  };
}
