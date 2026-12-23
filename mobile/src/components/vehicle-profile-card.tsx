import React from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import type { MobileVehicleProfile } from "../../../shared/mobile-vehicles";
import { GPS_STATE_LABELS, gpsMapLink, gpsPositionOld } from "../../../shared/mobile-gps";
import { dateTime, money, useTheme } from "@/theme";
import { useTextLayout } from "@/hooks/use-text-layout";
import { Button, Card, StatusBadge } from "./ui";
import { Bike, Building2, Calendar, Gauge, KeyRound, MapPin, Palette, ShieldAlert, User, Wrench } from "lucide-react-native";

export function VehicleProfileCard({ profile }: { profile: MobileVehicleProfile }) {
  const theme = useTheme();
  const { textWidth } = useTextLayout();
  const stackOverview = textWidth < 400;
  const stackSpecs = textWidth < 340;
  const row = profile.values;
  const positionOld = gpsPositionOld(profile.gps?.positionRecordedAt);
  const specItem = [styles.specItem, stackSpecs && styles.stackedSpecItem, { borderBottomColor: theme.border }];
  const specLabel = [styles.specLabelCol, stackSpecs && styles.stackedSpecLabel];
  const specValue = [styles.specValue, stackSpecs && styles.stackedSpecValue, { color: theme.text }];

  return (
    <View style={{ gap: 14 }}>
      {/* Header Profile Card */}
      <Card style={{ gap: 10, padding: 18 }}>
        <View style={{ gap: 6 }}>
          <View style={[styles.identityRow, stackOverview && styles.identityColumn]}>
            <Text
              accessibilityRole="header"
              numberOfLines={row.license ? 1 : undefined}
              adjustsFontSizeToFit={Boolean(row.license)}
              style={{
                color: theme.text,
                fontSize: 26,
                flexShrink: 1,
                fontWeight: "800",
                fontVariant: ["tabular-nums"],
              }}
            >
              {row.license || "Chưa có biển số"}
            </Text>
            {!stackOverview && <StatusBadge status={row.status} />}
          </View>
          <View style={[styles.identityRow, { flexWrap: "wrap" }]}>
            <Text style={{ color: theme.muted, fontSize: 16, fontWeight: "600", maxWidth: "100%" }}>
              {row.name || "Xe chưa đặt tên"}
            </Text>
            {stackOverview && <StatusBadge status={row.status} />}
          </View>
        </View>

        <View
          style={[
            styles.storeRow,
            { backgroundColor: theme.background, borderColor: theme.border },
          ]}
        >
          <Building2 size={16} color={theme.primary} />
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ color: theme.text, fontSize: 13, fontWeight: "600" }}>
              Hiện tại: {profile.storeName || "Chưa xác định cơ sở"}
            </Text>
            {!!profile.beneficiaryStoreName && profile.beneficiaryStoreName !== profile.storeName && (
              <Text style={{ color: theme.text, fontSize: 13, fontWeight: "600" }}>
                Thụ hưởng: {profile.beneficiaryStoreName}
              </Text>
            )}
          </View>
        </View>
        {(profile.holderName || (profile.overdueDays ?? 0) > 0) && (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            {!!profile.holderName && (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" }}>
                <User size={15} color={theme.primary} />
                <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "700", flexShrink: 1 }}>
                  Người giữ xe: {profile.holderName}
                </Text>
              </View>
            )}
            {(profile.overdueDays ?? 0) > 0 && (
              <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: theme.dangerBackground }}>
                <Text style={{ color: theme.danger, fontSize: 12, fontWeight: "800" }}>
                  Quá hạn {profile.overdueDays} ngày
                </Text>
              </View>
            )}
          </View>
        )}
      </Card>

      {/* GPS Info Card */}
      {profile.gps && (
        <Card style={{ gap: 10, padding: 16 }}>
          <View style={{ flexDirection: stackOverview ? "column" : "row", justifyContent: "space-between", alignItems: stackOverview ? "flex-start" : "center", gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, maxWidth: "100%" }}>
              <MapPin size={16} color={theme.primary} />
              <Text style={[styles.sectionTitle, { color: theme.text, flexShrink: 1 }]}>Thiết bị định vị GPS</Text>
            </View>
            <Text style={{ maxWidth: "100%", color: profile.gps.status === "online" || profile.gps.status === "stopped" ? theme.success : theme.warning, fontSize: 13, fontWeight: "800" }}>
              {GPS_STATE_LABELS[profile.gps.status] || profile.gps.status}
            </Text>
          </View>
          <View style={styles.gpsDetails}>
            <Text style={[styles.gpsDetail, { color: theme.muted }]}>Nền tảng: {profile.gps.provider || "—"}</Text>
            <Text style={[styles.gpsDetail, { color: theme.muted }]}>IMEI: {profile.gps.externalDeviceId || "—"}</Text>
            {profile.gps.status === "online" && profile.gps.lastSpeed != null && <Text style={[styles.gpsDetail, { color: theme.muted }]}>Tốc độ: {profile.gps.lastSpeed} km/h</Text>}
            {profile.gps.lastIgnition != null && <Text style={[styles.gpsDetail, { color: theme.muted }]}>Khóa điện: {profile.gps.lastIgnition ? "Bật" : "Tắt"}</Text>}
          </View>
          <View style={{ gap: 2 }}>
            {!!profile.gps.syncReceivedAt && <Text style={{ color: theme.muted, fontSize: 12 }}>Đồng bộ Himoto: {dateTime(profile.gps.syncReceivedAt)}</Text>}
            {!!profile.gps.heartbeatAt && <Text style={{ color: theme.muted, fontSize: 12 }}>Tín hiệu thiết bị: {dateTime(profile.gps.heartbeatAt)}</Text>}
            <Text style={{ color: positionOld ? theme.warning : theme.muted, fontSize: 12 }}>{profile.gps.positionRecordedAt ? `${positionOld ? "Vị trí GPS cũ" : "Vị trí ghi nhận"}: ${dateTime(profile.gps.positionRecordedAt)}` : "Chưa có thời điểm ghi nhận vị trí"}</Text>
          </View>
          {gpsMapLink(profile.gps.lastLatitude, profile.gps.lastLongitude) && (
            <Button
              secondary
              label={positionOld ? "Mở vị trí cũ trên Google Maps" : stackOverview ? "Mở Google Maps" : "Mở vị trí GPS trên Google Maps"}
              onPress={() => {
                const url = gpsMapLink(profile.gps!.lastLatitude, profile.gps!.lastLongitude);
                if (url) void Linking.openURL(url);
              }}
            />
          )}
        </Card>
      )}

      {/* Pricing Group */}
      <Card style={{ gap: 12, padding: 16 }}>
        <Text style={[styles.sectionTitle, { color: theme.text }]}>Bảng giá & Giá trị</Text>
        <View style={{ flexDirection: stackOverview ? "column" : "row", gap: 10 }}>
          {[
            { label: "Giá thuê ngày", amount: row.daily_price, color: theme.primary },
            { label: "Giá trị định giá", amount: row.cost_price, color: theme.text },
          ].map(({ label, amount, color }) => (
            <View key={label} style={[styles.price, !stackOverview && { flex: 1, minWidth: 0 }, { backgroundColor: theme.background, borderColor: theme.border }]}>
              <Text style={{ color: theme.muted, fontSize: 12 }}>{label}</Text>
              <Text numberOfLines={amount ? 1 : undefined} adjustsFontSizeToFit={Boolean(amount)} style={{ color, fontSize: 16, fontWeight: "800", fontVariant: ["tabular-nums"] }}>
                {amount ? money(amount) : "Chưa ghi nhận"}
              </Text>
            </View>
          ))}
        </View>
      </Card>

      {/* Technical Specs Group */}
      <Card style={{ gap: 12, padding: 16 }}>
        <Text style={[styles.sectionTitle, { color: theme.text }]}>Định danh & Kỹ thuật</Text>
        
        <View style={styles.specList}>
          {[
            { icon: Bike, label: "Hãng / Dòng", value: [row.brand || "—", profile.typeLabel].filter(Boolean).join(" · ") },
            { icon: Gauge, label: "Số km (Odo)", value: row.odometer === null ? "—" : `${row.odometer.toLocaleString("vi-VN")} km`, style: styles.odometer },
            { icon: Palette, label: "Màu sắc", value: row.color || "—" },
            { icon: Calendar, label: "Năm sản xuất", value: row.year || "—" },
            { icon: KeyRound, label: "Số khung", value: row.chassis || "—", style: styles.identifier },
            { icon: Wrench, label: "Số máy", value: row.engine || "—", style: styles.identifier },
            { icon: Building2, label: "Cơ sở sở hữu", value: profile.ownerStoreName || "Chưa xác định" },
            { icon: ShieldAlert, label: "Ghi chú xe", value: row.note },
          ].map(({ icon: Icon, label, value, style }) => value ? (
            <View key={label} style={specItem}>
              <View style={specLabel}>
                <Icon size={15} color={theme.muted} accessible={false} />
                <Text style={{ color: theme.muted, fontSize: 13, flexShrink: 1 }}>{label}</Text>
              </View>
              <Text selectable style={[specValue, style]}>{value}</Text>
            </View>
          ) : null)}
        </View>
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  identityRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  identityColumn: { flexDirection: "column", alignItems: "stretch" },
  gpsDetails: { flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 4 },
  gpsDetail: { fontSize: 13, maxWidth: "100%" },
  sectionTitle: {
    fontSize: 15,
    fontWeight: "700",
  },
  storeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
  },
  price: {
    padding: 12,
    gap: 2,
    borderRadius: 10,
    borderWidth: 1,
  },
  specList: {
    gap: 10,
  },
  specItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingVertical: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  specLabelCol: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
  },
  specValue: {
    fontSize: 14,
    fontWeight: "600",
    textAlign: "right",
    flex: 1.2,
  },
  stackedSpecItem: { flexDirection: "column", alignItems: "stretch", gap: 4 },
  odometer: { fontWeight: "700" },
  identifier: { fontFamily: "monospace" },
  stackedSpecLabel: { flex: 0 },
  stackedSpecValue: { flex: 0, textAlign: "left" },
});
