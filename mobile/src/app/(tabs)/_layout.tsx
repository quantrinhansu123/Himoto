import { useRef } from "react";
import { Tabs } from "expo-router";
import * as Updates from "expo-updates";
import { useQueryClient } from '@tanstack/react-query';
import { haptics } from '@/lib/haptics';
import { notifyTabPress, refreshTabLookups } from '@/lib/query-persistence';
import {
  CarFront,
  Files,
  House,
  UsersRound,
  CircleUserRound,
} from "lucide-react-native";
import { useSession } from "@/providers/session";
import { isRestrictedCallRole } from "../../../../shared/access-permissions";
import { useTheme } from "@/theme";
import { Platform, Text } from "react-native";
import { useTextLayout } from "@/hooks/use-text-layout";

const maxLabelScale = 1.4;

export default function TabLayout() {
  const cache = useQueryClient();
  const theme = useTheme();
  const { safeWidth, scale, insets } = useTextLayout();
  const { session } = useSession();
  const updateState = Updates.useUpdates();
  const isDev = typeof __DEV__ !== "undefined" && __DEV__;
  const pendingUpdate = Platform.OS !== "web" && !isDev && updateState.isUpdatePending;
  const permissions = session?.user.permissions || [];
  const restrictedCall = isRestrictedCallRole(session?.user);
  const tabCount = (restrictedCall ? 1 : 2) + ["vehicles.read", "contracts.read", "customers.read"]
    .filter((permission) => permissions.includes(permission)).length;
  const labelScale = Math.min(maxLabelScale, scale);
  const twoLines = safeWidth / tabCount < 70 * labelScale;
  const labelHeight = Math.ceil(16 * labelScale * (twoLines ? 2 : 1));
  const bottomPadding = Math.max(insets.bottom, 8);
  const lastTabRefresh = useRef<Record<string, number>>({});
  const activeTabRef = useRef<string>('index');
  return (
    <Tabs
      screenListeners={({ route }) => ({
        focus: () => { activeTabRef.current = route.name; },
        tabPress: () => {
          haptics.selection();
          const retap = activeTabRef.current === route.name;
          const now = Date.now();
          const last = lastTabRefresh.current[route.name] || 0;
          requestAnimationFrame(() => {
            notifyTabPress(route.name);
            // Respect cache freshness on ordinary tab switches; allow immediate refresh on re-tap or >45s elapsed.
            if (retap || now - last >= 45_000) {
              lastTabRefresh.current[route.name] = now;
              void refreshTabLookups(cache, route.name);
            }
          });
        },
      })}
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.primary,
        tabBarInactiveTintColor: theme.muted,
        tabBarStyle: {
          backgroundColor: theme.surface,
          borderTopColor: theme.border,
          height: 42 + labelHeight + bottomPadding,
          paddingTop: 5,
          paddingBottom: bottomPadding,
        },
        tabBarLabelPosition: "below-icon",
        tabBarLabel: ({ color, children }) => (
          <Text
            maxFontSizeMultiplier={maxLabelScale}
            numberOfLines={twoLines ? 2 : 1}
            adjustsFontSizeToFit
            style={{ color, fontSize: 11, fontWeight: "600", textAlign: "center", maxWidth: "100%" }}
          >
            {twoLines ? children.replace(" ", "\n") : children}
          </Text>
        ),
        tabBarHideOnKeyboard: true,
        sceneStyle: { backgroundColor: theme.background },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Thao tác",
          tabBarAccessibilityLabel: "Thao tác",
          href: restrictedCall ? null : undefined,
          tabBarIcon: ({ color, size }) => (
            <House color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="vehicles"
        options={{
          title: "Danh sách xe",
          tabBarAccessibilityLabel: "Danh sách xe",
          href: permissions.includes("vehicles.read") ? undefined : null,
          tabBarIcon: ({ color, size }) => (
            <CarFront color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="contracts"
        options={{
          title: "Hợp đồng",
          tabBarAccessibilityLabel: "Hợp đồng",
          href: permissions.includes("contracts.read") ? undefined : null,
          tabBarIcon: ({ color, size }) => <Files color={color} size={size} />,
        }}
      />
      <Tabs.Screen
        name="customers"
        options={{
          title: "Khách hàng",
          tabBarAccessibilityLabel: "Khách hàng",
          href: permissions.includes("customers.read") ? undefined : null,
          tabBarIcon: ({ color, size }) => (
            <UsersRound color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="account"
        options={{
          title: "Tài khoản",
          tabBarAccessibilityLabel: pendingUpdate ? "Tài khoản, có bản cập nhật mới" : "Tài khoản",
          tabBarBadge: pendingUpdate ? "" : undefined,
          tabBarBadgeStyle: pendingUpdate
            ? {
                minWidth: 10,
                height: 10,
                borderRadius: 5,
                backgroundColor: theme.primary,
                marginTop: 2,
              }
            : undefined,
          tabBarIcon: ({ color, size }) => (
            <CircleUserRound color={color} size={size} />
          ),
        }}
      />
    </Tabs>
  );
}
