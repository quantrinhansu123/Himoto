import React, { type ComponentRef, useCallback, useEffect, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useTheme } from "@/theme";
import { useReducedMotion } from "@/hooks/use-reduced-motion";

export interface TabSection<T extends string = string> {
  id: T;
  label: string;
  badge?: string | number | null;
}

interface SectionTabsProps<T extends string = string> {
  sections: readonly TabSection<T>[] | TabSection<T>[];
  active: T;
  onChange: (id: T) => void;
  style?: StyleProp<ViewStyle>;
  compact?: boolean;
  equalWidth?: boolean;
}

export function SectionTabs<T extends string = string>({
  sections,
  active,
  onChange,
  style,
  compact = false,
  equalWidth = false,
}: SectionTabsProps<T>) {
  const theme = useTheme();
  const { fontScale } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const layouts = useRef<Record<string, { x: number; width: number }>>({});

  const centerActive = useCallback((animated: boolean) => {
    const item = layouts.current[active];
    if (equalWidth || !item || !containerWidth) return;
    const targetX = Math.max(0, item.x + item.width / 2 - containerWidth / 2);
    scrollRef.current?.scrollTo({ x: targetX, animated });
  }, [active, containerWidth, equalWidth]);
  useEffect(() => centerActive(!reducedMotion), [centerActive, reducedMotion]);

  return (
    <View style={[styles.wrapper, { borderColor: theme.border, backgroundColor: theme.surface }, style]}>
      <ScrollView
        ref={scrollRef}
        horizontal
        onLayout={(event) => setContainerWidth(event.nativeEvent.layout.width)}
        scrollEnabled={!equalWidth}
        onContentSizeChange={() => centerActive(false)}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[styles.container, compact && styles.compactContainer, equalWidth && { flex: 1 }]}
      >
        {sections.map((section, index) => {
          const isSelected = active === section.id;
          return (
            <Pressable
              key={section.id}
              onLayout={(event) => {
                layouts.current[section.id] = {
                  x: event.nativeEvent.layout.x,
                  width: event.nativeEvent.layout.width,
                };
              }}
              accessibilityRole="tab"
              accessibilityState={{ selected: isSelected }}
              accessibilityLabel={section.label}
              onPress={() => onChange(section.id)}
              style={({ pressed }) => [
                styles.tab,
                compact && styles.compactTab,
                equalWidth ? styles.equalTab : containerWidth > 0 && { maxWidth: containerWidth },
                isSelected && {
                  borderBottomColor: theme.primary,
                  backgroundColor: theme.tint,
                },
                pressed && { opacity: 0.75 },
              ]}
            >
              {(!equalWidth || containerWidth / sections.length >= 138 * fontScale) && (
                <Text
                  style={[styles.tabIndex, { color: isSelected ? theme.primary : theme.muted }]}
                >
                  {String(index + 1).padStart(2, "0")}
                </Text>
              )}
              <Text
                maxFontSizeMultiplier={equalWidth ? 1.75 : undefined}
                style={[
                  styles.tabLabel,
                  {
                    color: isSelected ? theme.primary : theme.text,
                    fontWeight: isSelected ? "700" : "500",
                  },
                ]}
              >
                {section.label}
              </Text>
              {section.badge !== undefined && section.badge !== null && (
                <View
                  style={[
                    styles.badge,
                    {
                      backgroundColor: isSelected ? theme.primary : theme.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.badgeText,
                      { color: isSelected ? theme.primaryText : theme.text },
                    ]}
                  >
                    {section.badge}
                  </Text>
                </View>
              )}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    borderWidth: 1,
    borderRadius: 14,
    overflow: "hidden",
  },
  container: {
    flexDirection: "row",
    alignItems: "stretch",
  },
  compactContainer: {
    paddingVertical: 2,
  },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 3,
    borderBottomColor: "transparent",
    minHeight: 46,
  },
  compactTab: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    minHeight: 38,
  },
  equalTab: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 6,
    minHeight: 48,
  },
  tabIndex: {
    fontSize: 11,
    fontWeight: "700",
  },
  tabLabel: {
    fontSize: 14,
    textAlign: "center",
    flexShrink: 1,
  },
  badge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 10,
    minWidth: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "700",
  },
});

