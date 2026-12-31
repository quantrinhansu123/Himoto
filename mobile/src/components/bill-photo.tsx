import { useState, useSyncExternalStore, type ReactNode } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { Image, type ImageSource } from "expo-image";
import { X } from "lucide-react-native";
import { useSession } from "@/providers/session";
import { offlineScopeKey } from "@/lib/offline-policy";
import { getAccessVersion, subscribeAccessVersion } from "@/lib/session-refresh";
import { useTheme } from "@/theme";
import { Button, InlineError } from "./ui";

export function PhotoGrid({ children }: { children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {children}
    </View>
  );
}

export function PhotoGridCell({ children, columns = 3 }: { children: ReactNode; columns?: 2 | 3 }) {
  return (
    <View style={{ width: columns === 2 ? "48.4%" : "31.2%" }}>
      {children}
    </View>
  );
}

export function BillPhoto({
  source,
  previewSource,
  label,
  caption,
  onReady,
  onDelete,
  deleteDisabled = false,
  compact = false,
  context = "bill",
}: {
  source: ImageSource;
  previewSource?: ImageSource;
  label: string;
  caption?: string;
  onReady?: (ready: boolean) => void;
  onDelete?: () => void;
  deleteDisabled?: boolean;
  compact?: boolean;
  context?: string;
}) {
  const theme = useTheme(), window = useWindowDimensions(), { api, session } = useSession();
  const accessGen = useSyncExternalStore(subscribeAccessVersion, getAccessVersion, getAccessVersion);
  const [expanded, setExpanded] = useState(false), [zoom, setZoom] = useState(1), [errorGen, setErrorGen] = useState<number | null>(null), [loading, setLoading] = useState(true);
  const error = errorGen === accessGen;
  const [aspect, setAspect] = useState(1);
  const imageWidth = window.width * zoom, imageHeight = imageWidth / aspect;
  const bindSource = (item: ImageSource) => {
    const uri = typeof item === "object" && item && "uri" in item ? item.uri : undefined;
    if (!api || !session || !uri || uri.startsWith("file:")) return { source: item, cachePolicy: "none" as const };
    return { source: { ...item, cacheKey: JSON.stringify([offlineScopeKey({ origin: api.origin, user: session.user }), session.sessionId || session.expiresAt, uri]) }, cachePolicy: "memory" as const };
  };
  const cardImage = bindSource(previewSource ?? source), fullImage = bindSource(source);
  const modal = (
    <Modal visible={expanded} animationType="none" onRequestClose={() => setExpanded(false)} accessibilityViewIsModal>
      <SafeAreaProvider><SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
        <View style={{ padding: 12, gap: 8, flexShrink: 0, zIndex: 1, backgroundColor: theme.background }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <Text accessibilityRole="header" style={{ flex: 1, color: theme.text, fontSize: 18, fontWeight: "800" }} numberOfLines={2}>{label}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={"Đóng ảnh " + context} onPress={() => setExpanded(false)}
              style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: theme.controlBorder, borderRadius: 12 }}>
              <X size={20} color={theme.text} accessible={false} />
            </Pressable>
          </View>
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Button size="sm" equalWidth secondary label="Thu nhỏ" disabled={zoom === 1} onPress={() => setZoom(value => Math.max(1, value - 1))} />
            <Button size="sm" equalWidth label="Phóng to" disabled={zoom === 3} onPress={() => setZoom(value => Math.min(3, value + 1))} />
          </View>
          <Text accessibilityLiveRegion="polite" style={{ color: theme.muted, fontSize: 13.5 }}>Mức {zoom}× · Kéo để xem chi tiết.</Text>
        </View>
        <View style={{ flex: 1, minHeight: 0, overflow: "hidden" }}><ScrollView horizontal nestedScrollEnabled style={{ flex: 1 }} contentContainerStyle={{ width: imageWidth }}>
          <ScrollView nestedScrollEnabled style={{ width: imageWidth }} contentContainerStyle={{ height: imageHeight }}>
            <Image source={fullImage.source} cachePolicy={fullImage.cachePolicy} contentFit="contain" accessibilityLabel={label}
              style={{ width: imageWidth, height: imageHeight }} />
          </ScrollView>
        </ScrollView></View>
      </SafeAreaView></SafeAreaProvider>
    </Modal>
  );
  if (compact) {
    return (
      <View style={{ gap: 4 }}>
        <View style={{ position: "relative", borderRadius: 10, overflow: "hidden", borderWidth: 1, borderColor: error ? theme.danger : theme.border, backgroundColor: theme.surface }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Xem lớn ${label}`}
            onPress={() => { setZoom(1); setExpanded(true); }}
            style={{ width: "100%", aspectRatio: 1, backgroundColor: theme.background, justifyContent: "center", alignItems: "center" }}
          >
            <Image
              key={`bill-compact-${accessGen}`}
              source={cardImage.source}
              accessibilityLabel={label}
              cachePolicy={cardImage.cachePolicy}
              contentFit="cover"
              transition={120}
              style={{ width: "100%", height: "100%", backgroundColor: theme.background }}
              onLoadStart={() => { setLoading(true); }}
              onLoad={event => {
                setLoading(false);
                setErrorGen(null);
                if (event.source.width > 0 && event.source.height > 0) {
                  setAspect(Math.max(0.1, Math.min(10, event.source.width / event.source.height)));
                }
                onReady?.(true);
              }}
              onError={() => { setLoading(false); setErrorGen(accessGen); onReady?.(false); }}
            />
            {loading && !error && (
              <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center", backgroundColor: theme.background }]}>
                <ActivityIndicator size="small" color={theme.primary} />
              </View>
            )}
            {error && (
              <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center", padding: 6, backgroundColor: theme.surface }]}>
                <Text style={{ color: theme.danger, fontSize: 11, fontWeight: "700", textAlign: "center" }}>Lỗi ảnh</Text>
              </View>
            )}
          </Pressable>
          {onDelete && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Xóa ${label}`}
              disabled={deleteDisabled}
              hitSlop={8}
              onPress={onDelete}
              style={{
                position: "absolute",
                top: 4,
                right: 4,
                width: 24,
                height: 24,
                borderRadius: 12,
                backgroundColor: "rgba(18, 22, 28, 0.78)",
                alignItems: "center",
                justifyContent: "center",
                opacity: deleteDisabled ? 0.5 : 1,
              }}
            >
              <X size={14} color="#FFFFFF" />
            </Pressable>
          )}
        </View>
        {!!(caption ?? label) && (
          <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 11, fontWeight: "600" }}>
            {caption ?? label}
          </Text>
        )}
        {modal}
      </View>
    );
  }
  return (
    <View style={{ gap: 10 }}>
      {error && <InlineError message={"Chưa tải được ảnh " + context + ". Tải lại số liệu để kiểm tra đúng ảnh hiện tại."} />}
      <Pressable accessibilityRole="button" accessibilityLabel={`Xem lớn ${label}`} onPress={() => { setZoom(1); setExpanded(true); }}
        style={{ borderRadius: 14, overflow: "hidden", borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
        <View style={{ width: "100%", height: 210, backgroundColor: theme.background, justifyContent: "center", alignItems: "center" }}>
          <Image key={`bill-full-${accessGen}`} source={cardImage.source} accessibilityLabel={label} cachePolicy={cardImage.cachePolicy} contentFit="contain" transition={140} style={{ width: "100%", height: 210, backgroundColor: theme.background }}
            onLoadStart={() => { setLoading(true); }}
            onLoad={event => { setLoading(false); setErrorGen(null); if (event.source.width > 0 && event.source.height > 0) setAspect(Math.max(0.1, Math.min(10, event.source.width / event.source.height))); onReady?.(true); }}
            onError={() => { setLoading(false); setErrorGen(accessGen); onReady?.(false); }} />
          {loading && !error && (
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: theme.background }]}>
              <ActivityIndicator size="small" color={theme.primary} />
              <Text style={{ color: theme.muted, fontSize: 12.5, fontWeight: "600" }}>Đang tải ảnh…</Text>
            </View>
          )}
        </View>
        <Text style={{ color: theme.primary, textAlign: "center", paddingVertical: 10, paddingHorizontal: 14, fontSize: 14, fontWeight: "700" }}>Chạm để xem ảnh lớn</Text>
      </Pressable>
      {modal}
    </View>
  );
}
