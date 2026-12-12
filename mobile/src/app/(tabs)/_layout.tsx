import { Tabs } from "expo-router";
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
import { Text } from "react-native";
import { useTextLayout } from "@/hooks/use-text-layout";

const maxLabelScale = 1.4;

export default function TabLayout() {
  const cache = useQueryClient();
  const theme = useTheme();
  const { safeWidth, scale, insets } = useTextLayout();
  const { session } = useSession();
  const permissions = session?.user.permissions || [];
  const restrictedCall = isRestrictedCallRole(session?.user);
  const tabCount = (restrictedCall ? 1 : 2) + ["vehicles.read", "contracts.read", "customers.read"]
    .filter((permission) => permissions.includes(permission)).length;
  const labelScale = Math.min(maxLabelScale, scale);
  const twoLines = safeWidth / tabCount < 70 * labelScale;
  const labelHeight = Math.ceil(16 * labelScale * (twoLines ? 2 : 1));
  const bottomPadding = Math.max(insets.bottom, 8);
  return (
    <Tabs
      screenListeners={({ route }) => ({
        tabPress: () => {
          haptics.selection();
          requestAnimationFrame(() => {
            notifyTabPress(route.name);
            void refreshTabLookups(cache, route.name);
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
          tabBarAccessibilityLabel: "Tài khoản",
          tabBarIcon: ({ color, size }) => (
            <CircleUserRound color={color} size={size} />
          ),
        }}
      />
    </Tabs>
  );
}
