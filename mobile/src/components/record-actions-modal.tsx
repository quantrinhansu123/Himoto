import React, { useEffect, useMemo, useState } from "react";
import {
  Animated,
  Easing,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { router, type Href } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import {
  AlertTriangle,
  ArrowLeftRight,
  BatteryCharging,
  CalendarPlus,
  CarFront,
  Eye,
  FilePenLine,
  Files,
  History,
  MessageCircle,
  Printer,
  QrCode,
  RotateCcw,
  ShieldBan,
  ShieldCheck,
  Wallet,
  X,
} from "lucide-react-native";
import type { CatalogueKind, ContractRowMenuItem, MobileRecord } from "@himoto/mobile-contract";
import { isAdminAccount } from "../../../shared/mobile-managed-accounts";
import { useSession } from "@/providers/session";
import { contextualStatusLabel } from "@/lib/catalogue-config";
import { StatusBadge } from "@/components/ui";
import { statuses, useTheme } from "@/theme";

interface RecordActionItem {
  id: string;
  label: string;
  description?: string;
  blockedReason?: string;
  icon: React.ComponentType<{ size: number; color: string }>;
  color?: string;
  onPress?: () => void;
}

export function RecordActionsModal({
  visible,
  onClose,
  kind,
  record: incomingRecord,
  permissions,
  onToggleBlacklist,
}: {
  visible: boolean;
  onClose: () => void;
  kind: CatalogueKind;
  record: MobileRecord | null;
  permissions: readonly string[];
  onToggleBlacklist?: (record: MobileRecord) => void;
}) {
  const theme = useTheme();
  const { api, session } = useSession();
  const reduced = useReducedMotion();
  const [mounted, setMounted] = useState(visible);
  const [lastRecord, setLastRecord] = useState<MobileRecord | null>(incomingRecord);
  if (incomingRecord && incomingRecord !== lastRecord) {
    setLastRecord(incomingRecord);
  }
  if (visible && incomingRecord && !mounted) {
    setMounted(true);
  }
  const record = incomingRecord ?? (mounted ? lastRecord : null);
  const menuQuery = useQuery({
    queryKey: ["contract-row-menu", api?.origin, session?.user.id, session?.user.storeId, record?.id],
    queryFn: ({ signal }) => api!.record("contracts", String(record!.id), signal),
    enabled: Boolean(visible && kind === "contracts" && record && !record.contractMenu && api && session),
    retry: false,
  });
  const [translateY] = useState(() => new Animated.Value(visible ? 0 : 420));
  const [backdropOpacity] = useState(() => new Animated.Value(visible ? 1 : 0));

  useEffect(() => {
    if (visible && incomingRecord) {
      if (reduced) {
        translateY.setValue(0);
        backdropOpacity.setValue(1);
      } else {
        translateY.stopAnimation();
        backdropOpacity.stopAnimation();
        translateY.setValue(360);
        backdropOpacity.setValue(0);
        Animated.parallel([
          Animated.timing(backdropOpacity, {
            toValue: 1,
            duration: 185,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.spring(translateY, {
            toValue: 0,
            damping: 24,
            stiffness: 260,
            mass: 0.9,
            useNativeDriver: true,
          }),
        ]).start();
      }
    } else if (mounted) {
      if (reduced) {
        translateY.setValue(420);
        backdropOpacity.setValue(0);
        const timer = setTimeout(() => {
          setLastRecord(null);
          setMounted(false);
        }, 0);
        return () => clearTimeout(timer);
      } else {
        translateY.stopAnimation();
        backdropOpacity.stopAnimation();
        Animated.parallel([
          Animated.timing(backdropOpacity, {
            toValue: 0,
            duration: 145,
            easing: Easing.in(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(translateY, {
            toValue: 420,
            duration: 165,
            easing: Easing.in(Easing.cubic),
            useNativeDriver: true,
          }),
        ]).start(({ finished }) => {
          if (finished) {
            setLastRecord(null);
            setMounted(false);
          }
        });
      }
    }
  }, [visible, incomingRecord, mounted, reduced, translateY, backdropOpacity]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) =>
          gesture.dy > 6 && Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.1,
        onPanResponderMove: (_event, gesture) => {
          const dy = Math.max(0, gesture.dy);
          translateY.setValue(dy);
          backdropOpacity.setValue(Math.max(0.2, 1 - dy / 360));
        },
        onPanResponderRelease: (_event, gesture) => {
          if (gesture.dy > 88 || gesture.vy > 0.55) {
            onClose();
          } else {
            Animated.parallel([
              Animated.spring(translateY, {
                toValue: 0,
                damping: 24,
                stiffness: 260,
                useNativeDriver: true,
              }),
              Animated.timing(backdropOpacity, {
                toValue: 1,
                duration: 140,
                useNativeDriver: true,
              }),
            ]).start();
          }
        },
        onPanResponderTerminate: () => {
          Animated.parallel([
            Animated.spring(translateY, {
              toValue: 0,
              damping: 24,
              stiffness: 260,
              useNativeDriver: true,
            }),
            Animated.timing(backdropOpacity, {
              toValue: 1,
              duration: 140,
              useNativeDriver: true,
            }),
          ]).start();
        },
      }),
    [onClose, translateY, backdropOpacity],
  );

  if (!record || (!visible && !mounted)) return null;

  const handleAction = (callback: () => void) => {
    onClose();
    setTimeout(() => {
      callback();
    }, 100);
  };

  const id = String(record.id);
  const status = record.status || "";
  const has = (permission: string) => permissions.includes(permission);
  const canRead = has(`${kind}.read`);
  if (!canRead) return null;
  const title =
    kind === "vehicles"
      ? record.license || record.code
      : kind === "customers"
        ? record.name
        : record.code;
  const subtitle =
    kind === "contracts"
      ? `${record.name || "Khách hàng"}${record.license ? ` · ${record.license}` : ""}`
      : kind === "vehicles"
        ? `${record.name || "Xe"}${record.brand ? ` · ${record.brand}` : ""}`
        : record.phone || record.contactDetail || "";

  const actions: RecordActionItem[] = [];

  if (kind === "contracts") {
    const view = { pathname: "/record/[kind]/[id]", params: { kind: "contracts", id } } as const;
    const print = { pathname: "/print/[kind]/[id]", params: { kind: "contracts", id } } as const;
    const payment = has("contracts.settle") && !session?.user.allStoreOperations
      ? { pathname: "/contract-operation/[action]/[id]", params: { action: "payment_settlement", id } } as const
      : { pathname: "/payment/[id]", params: { id, purpose: "debt", fromMenu: "1" } } as const;
    const options: Record<ContractRowMenuItem["key"], [RecordActionItem["icon"], Href]> = {
      view: [Eye, view],
      telegram: [MessageCircle, { pathname: "/contract-telegram/[id]", params: { id, ...(status === "completed" || status === "wait_payment" ? { eventKind: "return" } : {}) } }],
      print: [Printer, print],
      qr: [QrCode, { pathname: "/contract-qr/[id]", params: { id } }],
      reminder: [MessageCircle, { pathname: "/reminder-editor/[id]", params: { id } }],
      payment: [Wallet, payment],
      handover: [ShieldCheck, { pathname: "/contract/[id]", params: { id } }],
      "continue-reservation": [FilePenLine, print],
      return: [RotateCcw, { pathname: "/return-editor/[id]", params: { id } }],
      "mark-bad-debt": [AlertTriangle, { pathname: "/contract-lifecycle/[id]", params: { id, action: "mark_bad_debt" } }],
      "close-bad-debt": [ShieldCheck, { pathname: "/contract-lifecycle/[id]", params: { id, action: "close_bad_debt" } }],
      renew: [CalendarPlus, { pathname: "/renewal/[id]", params: { id } }],
      vehicle: [CarFront, { pathname: "/swap-editor/[id]", params: { id } }],
      battery: [BatteryCharging, { pathname: "/battery-contracts", params: { source: id } }],
      "ownership-terms": [FilePenLine, { pathname: "/ownership-terms/[id]", params: { id } }],
      approve: [ShieldCheck, { pathname: "/contract-approval/[id]", params: { id } }],
      "approve-draft": [ShieldCheck, { pathname: "/draft/[id]", params: { id } }],
      edit: [FilePenLine, status === "draft" ? { pathname: "/draft/[id]", params: { id } } : { pathname: "/contract-edit/[id]", params: { id } }],
      "rental-terms": [FilePenLine, { pathname: "/rental-terms/[id]", params: { id } }],
      delete: [X, status === "draft"
        ? { pathname: "/draft-delete/[id]", params: { id } }
        : status === "deposit_contract"
          ? { pathname: "/contract-operation/[action]/[id]", params: { action: "delete_reservation", id } }
          : { ...view, params: { ...view.params, action: "hide" } }],
    };
    const menu = record.contractMenu ?? menuQuery.data?.contractMenu ?? ([{ key: "view", label: "Xem chi tiết" }] satisfies ContractRowMenuItem[]);
    for (const { key, label, blockedReason } of menu) {
      const option = options[key];
      if (!option) continue;
      const [icon, href] = option;
      actions.push({ id: key, label, icon, blockedReason, onPress: blockedReason ? undefined : () => router.push(href) });
    }
  } else if (kind === "vehicles") {
    // Vehicles actions (khớp Web DataTable.tsx)
    actions.push({
      id: "view",
      label: "Xem chi tiết",
      icon: Eye,
      onPress: () =>
        router.push({
          pathname: "/vehicle/[id]",
          params: { id },
        }),
    });

    if (has("vehicles.write")) {
      actions.push({
        id: "edit",
        label: "Chỉnh sửa",
        description: "Biển số, loại xe, giá thuê, số khung / số máy",
        icon: FilePenLine,
        color: "#2563EB",
        onPress: () =>
          router.push({
            pathname: "/vehicle-editor/[id]",
            params: { id },
          }),
      });
      actions.push({
        id: "status",
        label: "Đổi trạng thái",
        description: "Lưu kho, bảo dưỡng, sẵn sàng",
        icon: RotateCcw,
        color: "#059669",
        onPress: () =>
          router.push({
            pathname: "/vehicle-status-editor/[id]",
            params: { id },
          }),
      });
      const isAdmin = isAdminAccount(session?.user);
      actions.push({
        id: "media",
        label: isAdmin ? "Ảnh & giấy tờ xe" : "Ảnh nghiệp vụ xe",
        description: isAdmin
          ? "Ảnh đại diện xe và đăng ký xe"
          : "Ảnh chuyển xe, nhận xe",
        icon: Files,
        color: "#0284C7",
        onPress: () =>
          router.push({
            pathname: "/record-media/[entity]/[id]",
            params: isAdmin
              ? { entity: "vehicles", id, kind: "vehicle", referenceId: id }
              : { entity: "vehicles", id },
          }),
      });
    }

    if (has("vehicles.transfer")) {
      if (record.status === "in_transit" || record.status === "sold") {
        actions.push({
          id: "transfer",
          label: "Chuyển xe",
          blockedReason: record.status === "in_transit"
            ? "Xe đang Chờ luân chuyển — cơ sở đích cần Nhận xe hoặc Từ chối trước khi chuyển tiếp."
            : "Xe đã bán — không điều chuyển cơ sở.",
          icon: ArrowLeftRight,
        });
      } else {
        actions.push({
          id: "transfer",
          label: "Chuyển xe",
          description: "Chuyển xe sang cơ sở khác",
          icon: ArrowLeftRight,
          color: "#4F46E5",
          onPress: () =>
            router.push({
              pathname: "/vehicle-transfer-editor/[id]",
              params: { id },
            }),
        });
      }
    }
    if (record.status === "in_transit" && (has("vehicles.receive") || has("vehicles.transfer"))) {
      actions.push({
        id: "receive_transfer",
        label: "Xử lý xe đang luân chuyển",
        description: "Nhận xe, từ chối hoặc hủy phiếu điều chuyển",
        icon: ShieldCheck,
        color: "#059669",
        onPress: () =>
          router.push({
            pathname: "/vehicle-transfer-editor/[id]",
            params: { id },
          }),
      });
    }

    actions.push({
      id: "history",
      label: "Lịch sử hợp đồng & luân chuyển",
      icon: History,
      onPress: () =>
        router.push({
          pathname: "/vehicle-history/[id]",
          params: { id },
        }),
    });
  } else if (kind === "customers") {
    // Customer actions (khớp Web DataTable.tsx)
    actions.push({
      id: "view",
      label: "Xem chi tiết",
      icon: Eye,
      onPress: () =>
        router.push({
          pathname: "/record/[kind]/[id]",
          params: { kind: "customers", id },
        }),
    });

    const canOperateCustomer = Boolean(
      session?.user.allStores ||
      session?.user.allStoreOperations ||
      !record.storeId ||
      record.storeId === session?.user.storeId,
    );
    if (has("customers.write") && canOperateCustomer) {
      actions.push({
        id: "edit",
        label: "Chỉnh sửa",
        description: "Cập nhật thông tin, cảnh báo hoặc Blacklist",
        icon: FilePenLine,
        color: "#2563EB",
        onPress: () =>
          router.push({
            pathname: "/customer/[id]",
            params: { id },
          }),
      });
      actions.push({
        id: "documents",
        label: "Giấy tờ & CCCD khách hàng",
        description: "Xem hoặc chụp bổ sung CCCD, GPLX",
        icon: Files,
        color: "#0284C7",
        onPress: () =>
          router.push({
            pathname: "/record-media/[entity]/[id]",
            params: { entity: "customers", id, kind: "customer", referenceId: id },
          }),
      });
      if (onToggleBlacklist) {
        const isBlacklisted = status === "blacklist";
        actions.push({
          id: "blacklist",
          label: isBlacklisted ? "Bỏ Blacklist" : "Đưa vào Blacklist",
          description: isBlacklisted
            ? "Khôi phục trạng thái bình thường cho khách"
            : "Đánh dấu khách nợ xấu / hạn chế cho thuê",
          icon: isBlacklisted ? ShieldCheck : ShieldBan,
          color: isBlacklisted ? "#059669" : "#DC2626",
          onPress: () => onToggleBlacklist(record),
        });
      }
    }

    if (has("contracts.read")) actions.push({
      id: "history",
      label: "Hợp đồng của khách",
      icon: Files,
      onPress: () =>
        router.push({
          pathname: "/(tabs)/contracts",
          params: { customer_id: id, customer_name: record.name || "", status: "all", store: "all" },
        }),
    });
  }

  return (
    <Modal
      visible={visible || mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <Animated.View style={[styles.backdrop, { opacity: backdropOpacity }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        </Animated.View>
        <Animated.View
          style={[
            styles.sheet,
            {
              backgroundColor: theme.surface,
              borderColor: theme.border,
              transform: [{ translateY }],
            },
          ]}
        >
          {/* Swipe Handle & Sheet Header */}
          <View {...panResponder.panHandlers}>
            <View style={styles.handleWrap}>
              <View
                style={[styles.handleBar, { backgroundColor: theme.border }]}
              />
            </View>
            <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <View style={{ flex: 1, gap: 3 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text
                  style={{
                    color: theme.text,
                    fontSize: 18,
                    fontWeight: "800",
                  }}
                >
                  {title}
                </Text>
                <StatusBadge
                  status={status}
                  label={contextualStatusLabel(kind, status) || statuses[status]}
                />
              </View>
              {!!subtitle && (
                <Text style={{ color: theme.muted, fontSize: 13 }}>
                  {subtitle}
                </Text>
              )}
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Đóng menu thao tác" onPress={onClose} hitSlop={8} style={styles.closeBtn}>
              <X size={20} color={theme.muted} />
            </Pressable>
          </View>
          </View>

          {/* Action List */}
          <ScrollView
            style={{ maxHeight: 420 }}
            contentContainerStyle={styles.actionList}
          >
            {actions.map((action) => {
              const Icon = action.icon;
              if (action.blockedReason || !action.onPress) {
                return (
                  <View
                    key={action.id}
                    accessible
                    accessibilityRole="button"
                    accessibilityState={{ disabled: true }}
                    accessibilityLabel={`${action.label}. ${action.blockedReason || ""}`}
                    style={[
                      styles.actionItem,
                      {
                        borderBottomColor: theme.border,
                        opacity: 0.62,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.actionIconBox,
                        { backgroundColor: theme.background },
                      ]}
                    >
                      <Icon size={20} color={theme.muted} />
                    </View>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text
                        style={{
                          color: theme.muted,
                          fontSize: 15,
                          fontWeight: "600",
                        }}
                      >
                        {action.label}
                      </Text>
                      {!!action.blockedReason && (
                        <Text style={{ color: theme.muted, fontSize: 12, lineHeight: 17 }}>
                          {action.blockedReason}
                        </Text>
                      )}
                    </View>
                  </View>
                );
              }
              const run = action.onPress;
              return (
                <Pressable
                  key={action.id}
                  accessibilityRole="button"
                  onPress={() => handleAction(run)}
                  style={({ pressed }) => [
                    styles.actionItem,
                    {
                      backgroundColor: pressed ? theme.background : "transparent",
                      borderBottomColor: theme.border,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.actionIconBox,
                      {
                        backgroundColor: action.color
                          ? `${action.color}18`
                          : theme.tint,
                      },
                    ]}
                  >
                    <Icon
                      size={20}
                      color={action.color || theme.primary}
                    />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text
                      style={{
                        color: theme.text,
                        fontSize: 15,
                        fontWeight: "600",
                      }}
                    >
                      {action.label}
                    </Text>
                    {!!action.description && (
                      <Text style={{ color: theme.muted, fontSize: 12 }}>
                        {action.description}
                      </Text>
                    )}
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(0,0,0,0.48)",
  },
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    paddingTop: 6,
    paddingBottom: 28,
    maxHeight: "82%",
  },
  handleWrap: {
    alignItems: "center",
    paddingTop: 4,
    paddingBottom: 10,
  },
  handleBar: {
    width: 40,
    height: 4.5,
    borderRadius: 3,
  },
  header: {
    paddingHorizontal: 20,
    paddingBottom: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: 1,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  actionList: {
    paddingHorizontal: 12,
    paddingTop: 4,
  },
  actionItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderBottomWidth: 1,
  },
  actionIconBox: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
});
