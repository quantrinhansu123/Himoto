import React, { type ComponentRef, useEffect, useRef, useState } from "react";
import {
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { router } from "expo-router";
import { uuid } from "expo";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeftRight,
  BatteryCharging,
  Bike,
  CalendarPlus,
  FileCheck,
  FilePenLine,
  FileSpreadsheet,
  FileText,
  MessageCircle,
  MoreHorizontal,
  Phone,
  Printer,
  QrCode,
  RotateCcw,
  Send,
  Trash2,
  User,
  Wallet,
  X,
} from "lucide-react-native";
import type { MobileRecord } from "@himoto/mobile-contract";
import { NOTICE_STATUS_LABELS } from "../../../shared/contract-telegram";
import { rentalDayCount } from "../../../shared/rental-time";
import { paymentMethodLabel, type PaymentMethod } from "../../../shared/payment-methods";
import { contextualStatusLabel } from "@/lib/catalogue-config";
import { haptics } from "@/lib/haptics";
import { usePullToRefresh } from "@/hooks/use-pull-to-refresh";
import { useSession } from "@/providers/session";
import { dateTime, money, useTheme } from "@/theme";
import { Button, Card, InfoBanner, InlineError, KeyValueRow, StatusBadge } from "./ui";
import { ChoiceField } from "./form-fields";
import { ConfirmEdit } from "./editor-sheet";
import { SectionTabs } from "./section-tabs";
import { ContractApprovalSummary } from "./contract-approval-summary";
import { ContractPhotosTab } from "./contract-photos-tab";
import { CollapsibleList } from "./collapsible-list";
import { toast } from "./toast";

// Exact 11 tabs matching Web ContractDetail.tsx (SECTIONS) in order and labels.
type ContractTab =
  | "vehicle"
  | "contract"
  | "lifecycle"
  | "customer"
  | "payment"
  | "battery"
  | "signing"
  | "changes"
  | "cashflow"
  | "photos"
  | "telegram";

const CONTRACT_TABS = [
  { id: "vehicle" as ContractTab, label: "Thông tin phương tiện" },
  { id: "contract" as ContractTab, label: "Hợp đồng" },
  { id: "lifecycle" as ContractTab, label: "Nợ xấu / bảo lưu" },
  { id: "customer" as ContractTab, label: "Khách hàng (Bên B)" },
  { id: "payment" as ContractTab, label: "Chi phí" },
  { id: "battery" as ContractTab, label: "Pin / sạc" },
  { id: "signing" as ContractTab, label: "Ký kết & ghi chú" },
  { id: "changes" as ContractTab, label: "Lịch sử chỉnh sửa" },
  { id: "cashflow" as ContractTab, label: "Lịch sử thu chi" },
  { id: "photos" as ContractTab, label: "Ảnh thuê / trả xe" },
  { id: "telegram" as ContractTab, label: "Telegram" },
] as const;

const CHANGE_LABELS: Record<string, string> = {
  created: "Tạo mới",
  renew: "Gia hạn",
  payment: "Thu / chi",
  swap: "Đổi xe",
  return: "Trả xe",
  edit: "Chỉnh sửa",
  status: "Trạng thái",
};

const CHANGE_TONES: Record<string, string> = {
  created: "active",
  renew: "completed",
  payment: "income",
  swap: "pending",
  return: "completed",
  edit: "warning",
  status: "overdue",
};

function telegramStatusLabel(status: string | null | undefined, canResume?: boolean): string {
  if (canResume) return "Gửi chưa hoàn tất";
  if (!status) return "Chưa gửi";
  return NOTICE_STATUS_LABELS[status] || status;
}

function parseStampMillis(value: string): number {
  if (!value) return NaN;
  const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)
    ? `${value}:00+07:00`
    : /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(value)
      ? `${value.slice(0, 10)}T${value.slice(11, 16)}:00+07:00`
      : value;
  return Date.parse(normalized);
}

function formatRentalDuration(start: string, end: string): string {
  const from = parseStampMillis(start);
  const to = parseStampMillis(end);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
    const fallback = rentalDayCount(start.slice(0, 16), end.slice(0, 16));
    return fallback ? `${fallback} ngày` : "—";
  }
  const minutes = Math.round((to - from) / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.ceil((minutes % 1440) / 60);
  return hours === 24 ? `${days + 1} ngày` : `${days} ngày${hours ? ` ${hours} giờ` : ""}`;
}

function InlineChangesTab({ id }: { id: string }) {
  const theme = useTheme();
  const { api, session } = useSession();
  const [expanded, setExpanded] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["contract-history-inline", api?.origin, session?.user.id, id, "changes"],
    queryFn: ({ signal }) => api!.contractHistory(id, new URLSearchParams({ tab: "changes", page: "1" }), signal),
    enabled: Boolean(api && typeof api.contractHistory === "function"),
    staleTime: 15_000,
    retry: false,
  });
  const changes = Array.isArray(query.data?.changes) ? query.data!.changes : [];
  return (
    <View style={{ gap: 12 }}>
      <Card style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <Text style={[styles.cardTitle, { color: theme.text, flex: 1 }]}>Danh sách chỉnh sửa hợp đồng</Text>
          <Button size="sm" secondary label="Làm mới" loading={query.isFetching} onPress={() => void query.refetch()} />
        </View>
        <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
          Ghi nhận tạo hợp đồng, gia hạn, thu thêm, đổi xe và trả xe.
        </Text>
        {query.isError && <InlineError message={(query.error as Error).message} />}
        {query.isPending && !changes.length && <Text style={{ color: theme.muted, fontSize: 13.5 }}>Đang tải lịch sử…</Text>}
        {!query.isPending && !query.isError && !changes.length && (
          <Text style={{ color: theme.muted, fontSize: 13.5 }}>Chưa có lần chỉnh sửa nào.</Text>
        )}
        {changes.map((change) => (
          <View
            key={change.id}
            style={{
              borderTopWidth: 1,
              borderTopColor: theme.border,
              paddingTop: 10,
              gap: 6,
            }}
          >
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <StatusBadge status={CHANGE_TONES[change.kind] || "active"} label={CHANGE_LABELS[change.kind] || change.kind} />
              <Text style={{ color: theme.muted, fontSize: 12, flex: 1, textAlign: "right" }}>{dateTime(change.at)} · {change.actor}</Text>
            </View>
            <Text style={{ color: theme.text, fontSize: 14.5, fontWeight: "700" }}>
              {change.title}
              {change.amount ? ` · ${change.amount < 0 ? "−" : ""}${money(Math.abs(change.amount))}` : ""}
            </Text>
            {!!change.detail && <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>{change.detail}</Text>}
            {(change.version || ["created", "swap"].includes(change.kind)) && (
              <View style={{ flexDirection: "row", gap: 8, paddingTop: 2 }}>
                {change.kind !== "swap" && change.version && (
                  <Button
                    size="sm"
                    equalWidth
                    secondary
                    label={expanded === change.id ? "Ẩn" : "Xem"}
                    onPress={() => setExpanded((cur) => (cur === change.id ? null : change.id))}
                  />
                )}
                <Button
                  size="sm"
                  equalWidth
                  secondary
                  label="In"
                  icon={<Printer size={14} color={theme.text} />}
                  onPress={() => router.push({ pathname: "/print/[kind]/[id]", params: { kind: "contracts", id, version: change.id } })}
                />
              </View>
            )}
            {expanded === change.id && change.version && (
              <View style={{ gap: 2, padding: 10, borderRadius: 9, backgroundColor: theme.background, borderWidth: 1, borderColor: theme.border }}>
                <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "700", marginBottom: 2 }}>{change.version.label}</Text>
                <KeyValueRow label="Hẹn trả" value={dateTime(change.version.return_at || "")} />
                <KeyValueRow label="Tiền thuê" value={money(change.version.total)} />
                <KeyValueRow label="Đã thu" value={money(change.version.paid)} emphasize />
              </View>
            )}
          </View>
        ))}
        <Button
          size="sm"
          secondary
          label="Tìm kiếm & xem đầy đủ lịch sử chỉnh sửa"
          onPress={() => router.push({ pathname: "/contract-history/[id]", params: { id, tab: "changes" } })}
        />
      </Card>
    </View>
  );
}

function InlineCashflowTab({
  id,
  status,
  canPay,
  remaining,
  depositHeld,
}: {
  id: string;
  status: string;
  canPay: boolean;
  remaining: number | null;
  depositHeld: number | null;
}) {
  const theme = useTheme();
  const { api, session } = useSession();
  const query = useQuery({
    queryKey: ["contract-history-inline", api?.origin, session?.user.id, id, "cashflow"],
    queryFn: ({ signal }) => api!.contractHistory(id, new URLSearchParams({ tab: "cashflow", page: "1" }), signal),
    enabled: Boolean(api && typeof api.contractHistory === "function"),
    staleTime: 15_000,
    retry: false,
  });
  const rows = Array.isArray(query.data?.cashflow) ? query.data!.cashflow : [];
  const receipts = query.data?.receipts;

  return (
    <View style={{ gap: 12 }}>
      <Card style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <Text style={[styles.cardTitle, { color: theme.text, flex: 1 }]}>Lịch sử thu chi</Text>
          <Button size="sm" secondary label="Làm mới" loading={query.isFetching} onPress={() => void query.refetch()} />
        </View>
        <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
          Tất cả phiếu thu / chi gắn với hợp đồng trong Sổ quỹ / Sổ két.
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {canPay && (
            <Button
              size="sm"
              equalWidth
              label="Điền phiếu thu"
              icon={<Wallet size={14} color={theme.primaryText} />}
              onPress={() => router.push({ pathname: "/payment/[id]", params: { id } })}
            />
          )}
          {status !== "cancelled" && (
            <Button
              size="sm"
              equalWidth
              secondary
              label="Mã QR"
              icon={<QrCode size={14} color={theme.text} />}
              onPress={() => router.push({ pathname: "/contract-qr/[id]", params: { id } })}
            />
          )}
        </View>
        {canPay && (
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button
                size="sm"
                equalWidth
                secondary
                label={`Thu công nợ${remaining && remaining > 0 ? ` (${money(remaining)})` : ""}`}
                disabled={remaining === 0}
                onPress={() => router.push({ pathname: "/payment/[id]", params: { id, purpose: "debt" } })}
              />
              <Button
                size="sm"
                equalWidth
                secondary
                label={`Trả cọc${depositHeld != null && depositHeld > 0 ? ` (${money(depositHeld)})` : ""}`}
                disabled={depositHeld == null || depositHeld <= 0}
                onPress={() => router.push({ pathname: "/payment/[id]", params: { id, purpose: "deposit_refund" } })}
              />
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {["renting", "overdue"].includes(status) && (
                <Button
                  size="sm"
                  equalWidth
                  secondary
                  label="Thu gia hạn"
                  onPress={() => router.push({ pathname: "/payment/[id]", params: { id, purpose: "renewal" } })}
                />
              )}
              <Button
                size="sm"
                equalWidth
                secondary
                label="Thu thêm"
                onPress={() => router.push({ pathname: "/payment/[id]", params: { id, purpose: "extra" } })}
              />
            </View>
          </View>
        )}
        {receipts && (
          <View style={{ gap: 2, borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 8 }}>
            <KeyValueRow label="Tổng thu (đã duyệt)" valueColor={theme.success} emphasize value={money(receipts.received)} />
            <KeyValueRow label="Tổng chi (đã duyệt)" valueColor={theme.danger} emphasize value={money(receipts.spent)} />
            <KeyValueRow label="Chênh lệch" emphasize value={money(receipts.net)} />
          </View>
        )}
        {query.isError && <InlineError message={(query.error as Error).message} />}
        {query.isPending && !rows.length && <Text style={{ color: theme.muted, fontSize: 13.5 }}>Đang tải lịch sử thu chi…</Text>}
        {!query.isPending && !query.isError && !rows.length && (
          <Text style={{ color: theme.muted, fontSize: 13.5 }}>Chưa có phiếu thu / chi nào cho hợp đồng này.</Text>
        )}
        {rows.map((item) => (
          <View
            key={item.id}
            style={{
              borderTopWidth: 1,
              borderTopColor: theme.border,
              paddingTop: 10,
              gap: 4,
            }}
          >
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <Text style={{ color: theme.text, fontSize: 14.5, fontWeight: "700", flex: 1 }}>
                Phiếu #{item.id} · {item.type === "income" ? "Thu" : "Chi"} {money(item.amount)}
              </Text>
              <StatusBadge status={item.status_code} label={item.status} />
            </View>
            <KeyValueRow label="Lý do" value={item.reason} />
            <KeyValueRow label="Thời điểm & người tạo" value={`${dateTime(item.at)} · ${item.actor}`} />
            <KeyValueRow label="Hình thức & tài khoản" value={`${item.method} · ${item.account}`} />
            {!!item.note && <KeyValueRow label="Ghi chú" value={item.note} />}
          </View>
        ))}
        <Button
          size="sm"
          secondary
          label="Tìm kiếm & xem đầy đủ lịch sử thu chi"
          onPress={() => router.push({ pathname: "/contract-history/[id]", params: { id, tab: "cashflow" } })}
        />
      </Card>
    </View>
  );
}

function InlineTelegramTab({ id, status }: { id: string; status: string }) {
  const theme = useTheme();
  const { api, session } = useSession();
  const isDraft = status === "draft";
  const preferredKind =
    status === "completed" || status === "wait_payment"
      ? "return"
      : status === "deposit_contract"
        ? "reservation"
        : undefined;
  const [selectedKey, setSelectedKey] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");

  const query = useQuery({
    queryKey: ["telegram-inline", api?.origin, session?.user.id, id],
    queryFn: ({ signal }) => api!.contractTelegram(id, signal),
    enabled: !isDraft && Boolean(api && typeof api.contractTelegram === "function"),
    staleTime: 10_000,
    retry: false,
    refetchInterval: (q) =>
      !sending &&
      q.state.data?.events.some(
        (e) =>
          ["pending", "sending", "retracting"].includes(e.status || "") ||
          e.deliveries?.some((d) => ["pending", "retracting", "processing"].includes(d.retraction_state || "")),
      )
        ? 2500
        : false,
    refetchIntervalInBackground: false,
  });

  const events = Array.isArray(query.data?.events) ? query.data!.events : [];
  const activeEvent =
    events.find((e) => e.key === selectedKey) ||
    (preferredKind ? events.find((e) => e.kind === preferredKind) : undefined) ||
    events[0];

  if (isDraft) {
    return (
      <Card style={{ gap: 10 }}>
        <Text style={[styles.cardTitle, { color: theme.text }]}>Gửi thông tin và ảnh vào nhóm Telegram</Text>
        <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
          Hợp đồng đang lưu nháp. Bấm Tiếp tục hoàn tất hợp đồng, kiểm tra thanh toán rồi Xác nhận lưu chính thức. Sau khi phát hành mới gửi được thông tin và ảnh lên Telegram.
        </Text>
      </Card>
    );
  }

  async function sendDirect(action: "send" | "update_summary") {
    if (!api || !activeEvent || sending) return;
    haptics.light();
    setSending(true);
    setSendError("");
    try {
      const requestKey = uuid.v4().toLowerCase();
      await api.saveContractTelegram(
        id,
        action === "update_summary"
          ? { action: "update_summary", event_key: activeEvent.key, hash: activeEvent.hash, notice_id: activeEvent.notice_id }
          : { action: "send", event_key: activeEvent.key, hash: activeEvent.hash },
        requestKey,
      );
      haptics.success();
      toast.success(
        action === "update_summary"
          ? "Đã cập nhật nội dung tin Telegram."
          : "Đã xếp gửi Telegram. Trạng thái sẽ tự cập nhật.",
      );
      await query.refetch();
    } catch (cause) {
      haptics.error();
      setSendError(cause instanceof Error ? cause.message : "Chưa gửi được Telegram.");
    } finally {
      setSending(false);
    }
  }

  const openFullTelegram = () =>
    router.push({
      pathname: "/contract-telegram/[id]",
      params: {
        id,
        ...(activeEvent ? { event: activeEvent.key } : {}),
        ...(preferredKind ? { eventKind: preferredKind } : {}),
      },
    });

  return (
    <Card style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <Text style={[styles.cardTitle, { color: theme.text, flex: 1 }]}>Gửi thông tin và ảnh vào nhóm Telegram</Text>
        <Button size="sm" secondary label="Làm mới" loading={query.isFetching} onPress={() => void query.refetch()} />
      </View>

      {status === "cancelled" && (
        <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
          Hợp đồng đã hủy. Có thể xem lịch sử và thu hồi tin đã gửi.
        </Text>
      )}
      {query.isError && <InlineError message={(query.error as Error).message} />}
      {!!sendError && <InlineError message={sendError} />}
      {query.isPending && !events.length && (
        <Text style={{ color: theme.muted, fontSize: 13.5 }}>Đang tải nội dung và ảnh Telegram…</Text>
      )}
      {!query.isPending && !query.isError && !events.length && (
        <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
          Chưa có giao dịch hoàn tất. Ảnh đã lưu sẽ tập hợp tại đây sau khi xác nhận giao dịch.
        </Text>
      )}

      {events.length > 0 && activeEvent && (
        <>
          <ChoiceField
            label="Giao dịch cần gửi"
            value={activeEvent.key}
            searchable={events.length > 5}
            disabled={sending}
            choices={events.map((ev) => ({
              value: ev.key,
              label: `${ev.label} · ${ev.photo_count} ảnh · ${ev.video_count || 0} video · ${telegramStatusLabel(ev.status, ev.can_resume)}`,
            }))}
            onChange={(nextKey) => {
              haptics.selection();
              setSelectedKey(nextKey);
              setSendError("");
            }}
          />

          <View style={{ borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 10, gap: 6 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <Text style={{ color: theme.text, fontSize: 15, fontWeight: "800", flex: 1 }}>{activeEvent.label}</Text>
              <StatusBadge
                status={
                  activeEvent.status === "sent"
                    ? "completed"
                    : activeEvent.status === "failed" || activeEvent.status === "retraction_failed"
                      ? "overdue"
                      : "pending"
                }
                label={telegramStatusLabel(activeEvent.status, activeEvent.can_resume)}
              />
            </View>
            <KeyValueRow label="Nơi nhận" value={activeEvent.destination_label || "Theo cấu hình giao dịch"} />
            <KeyValueRow
              label="Tệp đính kèm"
              value={`${activeEvent.photo_count} ảnh · ${activeEvent.video_count || 0} video${
                (activeEvent.delivery_attachment_count || 0) > 0
                  ? ` (Đã gửi ${activeEvent.delivery_message_count || 0}/${activeEvent.delivery_attachment_count})`
                  : ""
              }`}
            />
            {!!activeEvent.sent_at && <KeyValueRow label="Thời điểm gửi" value={dateTime(activeEvent.sent_at)} />}
            {!!activeEvent.preparation_error && <InlineError message={activeEvent.preparation_error} />}
            {!!activeEvent.permission_error && <InlineError message={activeEvent.permission_error} />}
            {activeEvent.renewal_receipts_cancelled && (
              <InlineError message="Phiếu thu kỳ này đã hủy. Chọn kỳ có phiếu thu đang có hiệu lực." />
            )}
            {activeEvent.archived_renewal && (
              <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
                Kỳ này đã được đưa vào lịch sử. Phiếu thu và tin Telegram trước đó được giữ để đối soát.
              </Text>
            )}
            {!!activeEvent.delivery_error && (
              <Text style={{ color: theme.danger, fontSize: 13, lineHeight: 19 }}>
                Lỗi lần trước: {activeEvent.delivery_error}
                {activeEvent.delivery_error_description ? ` · ${activeEvent.delivery_error_description}` : ""}
              </Text>
            )}
            {activeEvent.unchanged && ["sent", "pending", "sending"].includes(activeEvent.status || "") && (
              <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
                {activeEvent.status === "sent"
                  ? "Telegram đã nhận đủ nội dung và tệp này. Nút gửi được khóa để tránh gửi trùng."
                  : "Nội dung và tệp này đã vào hàng đợi. Trạng thái sẽ tự cập nhật."}
              </Text>
            )}
          </View>

          {!activeEvent.preparation_error && !!activeEvent.text && (
            <View
              style={{
                backgroundColor: theme.background,
                borderColor: theme.border,
                borderWidth: 1,
                borderRadius: 10,
                padding: 12,
              }}
            >
              <Text selectable style={{ color: theme.text, fontSize: 13.5, lineHeight: 20 }}>
                {activeEvent.text}
              </Text>
            </View>
          )}

          {activeEvent.can_update_summary ? (
            <Button
              label="Cập nhật nội dung tin đã gửi"
              icon={<Send size={15} color={theme.primaryText} />}
              loading={sending}
              disabled={sending || query.isFetching}
              onPress={() => void sendDirect("update_summary")}
            />
          ) : activeEvent.can_resume || activeEvent.status === "unknown" ? (
            <Button
              label={activeEvent.can_resume ? "Gửi tiếp phần Telegram còn thiếu" : "Đối chiếu & gửi lại Telegram"}
              icon={<MessageCircle size={15} color={theme.primaryText} />}
              onPress={openFullTelegram}
            />
          ) : !activeEvent.preparation_error && !activeEvent.archived_renewal ? (
            <Button
              label={
                activeEvent.unchanged && activeEvent.status === "sent"
                  ? "Đã gửi Telegram"
                  : activeEvent.status === "pending" || activeEvent.status === "sending"
                    ? "Đang gửi Telegram…"
                    : activeEvent.status === "failed"
                      ? `Gửi lại Telegram · ${activeEvent.photo_count} ảnh · ${activeEvent.video_count || 0} video`
                      : `Gửi toàn bộ Telegram · ${activeEvent.photo_count} ảnh · ${activeEvent.video_count || 0} video`
              }
              icon={<Send size={15} color={theme.primaryText} />}
              loading={sending || activeEvent.status === "pending" || activeEvent.status === "sending"}
              disabled={sending || query.isFetching || !activeEvent.can_send}
              onPress={() => void sendDirect("send")}
            />
          ) : null}

          <Button
            size="sm"
            secondary
            label={
              activeEvent.deliveries?.length
                ? "Xem ảnh/video & Thu hồi tin đã gửi"
                : "Xem ảnh/video & Chi tiết Telegram"
            }
            icon={<MessageCircle size={14} color={theme.text} />}
            onPress={openFullTelegram}
          />
        </>
      )}
    </Card>
  );
}

export function ContractDetailView({
  record,
  isRefetching,
  onRefresh,
}: {
  record: MobileRecord;
  isRefetching: boolean;
  onRefresh: () => Promise<unknown>;
}) {
  const theme = useTheme();
  const { api, session } = useSession();
  const cache = useQueryClient();
  // First useState MUST remain activeTab so regression tests targeting 'customer' stay compatible.
  const [activeTab, setActiveTab] = useState<ContractTab>("vehicle");
  const [callError, setCallError] = useState("");
  const [hideConfirm, setHideConfirm] = useState(false);
  const [hideBusy, setHideBusy] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

  const id = String(record.id);
  const permissions = session?.user.permissions || [];

  const detailQuery = useQuery({
    queryKey: ["contract-detail", session?.user.id, id],
    queryFn: ({ signal }) => api!.contractDetail(id, signal),
    enabled: !!api && permissions.includes("contracts.read"),
    staleTime: 30_000,
    retry: false,
  });

  const detail = detailQuery.data;
  const displayPhone = detail?.customer.phone || record.phone || "";
  const cleanPhone = displayPhone.replace(/[\s().-]/g, "");
  const canCall = /^\+?[0-9]{8,15}$/.test(cleanPhone);

  const handleCall = async () => {
    if (!canCall) return;
    setCallError("");
    try {
      await Linking.openURL(`tel:${cleanPhone}`);
    } catch {
      setCallError("Thiết bị không hỗ trợ cuộc gọi trực tiếp. Vui lòng bấm sao chép số điện thoại.");
    }
  };

  async function submitHideContract() {
    if (!api || hideBusy) return;
    setHideBusy(true);
    setHideConfirm(false);
    setCallError("");
    try {
      await api.hideContract(id);
      await cache.invalidateQueries({ queryKey: ["catalogue"] });
      router.replace("/(tabs)/contracts");
    } catch (error) {
      setCallError((error as Error).message);
      setHideBusy(false);
    }
  }

  const status = detail?.status || record.status;
  const isRenting = ["renting", "overdue", "wait_payment"].includes(status);
  const isDraft = ["draft", "deposit_contract"].includes(status);
  const isBadDebt = status === "bad_debt";
  const isInstallment = Boolean(detail?.hasBillingPlan);
  const canRecoverVehicle = (isBadDebt || Boolean(detail?.badDebtClosedAt)) && permissions.includes("contracts.return");
  const isOwnership = ["ownership", "ownership_cd"].includes(detail?.rentalType || record.monitoring?.rentalType || "");
  const canEdit = session?.user.role === "admin" || permissions.includes("contracts.draft");
  const canPay = status !== "draft" && status !== "cancelled" && permissions.includes("finance.write");
  const issued = status !== "draft" && status !== "cancelled";
  const canEditRentalTerms = issued && !isOwnership && !isInstallment && canEdit;
  const totalAmount = detail?.totalAmount ?? record.totalAmount;
  const paidAmount = detail?.paidAmount ?? record.paidAmount;
  const remaining = !detail?.paymentMismatch && totalAmount != null && paidAmount != null ? Math.max(totalAmount - paidAmount, 0) : null;
  const depositHeld = detail?.depositHeld ?? null;

  const vehicles = detail?.vehicles.length
    ? detail.vehicles
    : [
        {
          id: "",
          name: record.vehicleName || "",
          license: record.license || "",
          stockStoreName: record.storeName || "",
          color: "",
          typeText: "",
          brand: "",
          year: "",
          driverName: "",
          driverLicenseNumber: "",
          driverLicenseIssuedOn: "",
          borrowHats: "",
          borrowRaincoats: "",
          rentAt: record.startsAt,
          returnAt: record.endsAt,
          completedAt: "",
          swappedAt: "",
        },
      ];

  const pullRefresh = usePullToRefresh(async () => {
    await onRefresh();
    await detailQuery.refetch();
  });

  const canEditOwnershipTerms =
    issued &&
    isOwnership &&
    permissions.includes("contracts.draft") &&
    ["admin", "ownership_manager", "ownership_staff"].includes(session?.user.role || "");
  const canRentBattery = issued && permissions.includes("contracts.draft");

  useEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  }, [activeTab]);

  function openTab(tab: ContractTab) {
    haptics.selection();
    setActiveTab(tab);
  }

  type FooterAction = {
    key: string;
    label: string;
    icon?: React.ReactNode;
    primary?: boolean;
    danger?: boolean;
    onPress: () => void;
  };
  const allActions: FooterAction[] = [];
  if (status === "draft") {
    if (permissions.includes("contracts.draft")) {
      allActions.push({
        key: "edit-draft",
        label: "Tiếp tục hoàn tất",
        primary: true,
        onPress: () => router.push({ pathname: "/draft/[id]", params: { id } }),
      });
    }
    if (permissions.includes("contracts.finalize")) {
      allActions.push({
        key: "finalize",
        label: "Phát hành HĐ",
        primary: !permissions.includes("contracts.draft"),
        onPress: () => router.push({ pathname: "/contract/[id]", params: { id } }),
      });
    }
    allActions.push({
      key: "print",
      label: "In hợp đồng",
      icon: <Printer size={15} color={theme.text} />,
      onPress: () => router.push({ pathname: "/print/[kind]/[id]", params: { kind: "contracts", id } }),
    });
    if (permissions.includes("contracts.draft")) {
      allActions.push({
        key: "hide-draft",
        label: "Ẩn bản nháp",
        danger: true,
        icon: <Trash2 size={15} color={theme.danger} />,
        onPress: () => router.push({ pathname: "/draft-delete/[id]", params: { id } }),
      });
    }
  } else if (status === "deposit_contract") {
    if (permissions.includes("contracts.finalize")) {
      allActions.push({
        key: "handover",
        label: "Giao xe đặt cọc",
        primary: true,
        icon: <Bike size={15} color={theme.primaryText} />,
        onPress: () => router.push({ pathname: "/contract/[id]", params: { id } }),
      });
    }
    allActions.push({
      key: "telegram",
      label: "Gửi Telegram",
      icon: <MessageCircle size={15} color={theme.text} />,
      onPress: () => openTab("telegram"),
    });
    if (canEdit) {
      allActions.push({
        key: "edit-profile",
        label: "Bổ sung hồ sơ hợp đồng cọc",
        icon: <FilePenLine size={15} color={theme.text} />,
        onPress: () => router.push({ pathname: "/contract-edit/[id]", params: { id, mode: "profile" } }),
      });
    }
    if (canPay) {
      allActions.push({
        key: "finance",
        label: "Điền sổ quỹ",
        icon: <Wallet size={15} color={theme.text} />,
        onPress: () => router.push({ pathname: "/finance/[id]", params: { id } }),
      });
    }
    allActions.push({
      key: "qr",
      label: "Mã QR",
      icon: <QrCode size={15} color={theme.text} />,
      onPress: () => router.push({ pathname: "/contract-qr/[id]", params: { id } }),
    });
    allActions.push({
      key: "print",
      label: "In hợp đồng",
      icon: <Printer size={15} color={theme.text} />,
      onPress: () => router.push({ pathname: "/print/[kind]/[id]", params: { kind: "contracts", id } }),
    });
    if (permissions.includes("contracts.finalize")) {
      allActions.push({
        key: "no-show",
        label: "Khách không đến nhận xe",
        onPress: () => router.push({ pathname: "/contract-operation/[action]/[id]", params: { id, action: "no_show" } }),
      });
    }
    if (permissions.includes("contracts.delete")) {
      allActions.push({
        key: "delete-deposit",
        label: "Xóa hợp đồng cọc",
        danger: true,
        icon: <Trash2 size={15} color={theme.danger} />,
        onPress: () => router.push({ pathname: "/contract-operation/[action]/[id]", params: { id, action: "delete_reservation" } }),
      });
    }
  } else {
    // Issued contracts: renting, overdue, wait_payment, bad_debt, completed, reserved, cancelled
    if ((isRenting || isBadDebt) && permissions.includes("contracts.renew") && !isInstallment) {
      allActions.push({
        key: "renew",
        label: "Gia hạn",
        primary: true,
        icon: <CalendarPlus size={15} color={theme.primaryText} />,
        onPress: () => router.push({ pathname: "/renewal/[id]", params: { id } }),
      });
    }
    if (isRenting && permissions.includes("contracts.return")) {
      allActions.push({
        key: "return",
        label: "Trả xe",
        icon: <RotateCcw size={15} color={theme.text} />,
        onPress: () => router.push({ pathname: "/return-editor/[id]", params: { id } }),
      });
    }
    if (status === "completed" && permissions.includes("contracts.return")) {
      allActions.push({
        key: "return-history",
        label: "Hồ sơ trả xe",
        primary: true,
        icon: <RotateCcw size={15} color={theme.primaryText} />,
        onPress: () => router.push({ pathname: "/return-correction/[id]", params: { id } }),
      });
    }
    if (isBadDebt && permissions.includes("contracts.settle")) {
      allActions.push({
        key: "close-bad-debt",
        label: "Đóng hợp đồng nợ xấu",
        primary: !allActions.some((a) => a.primary),
        icon: <FileCheck size={15} color={!allActions.some((a) => a.primary) ? theme.primaryText : theme.text} />,
        onPress: () => router.push({ pathname: "/contract-operation/[action]/[id]", params: { action: "payment_settlement", id, mode: "close_unpaid" } }),
      });
    }
    if (canRecoverVehicle) {
      allActions.push({
        key: "recover",
        label: "Thu hồi xe nợ xấu",
        danger: true,
        icon: <AlertTriangle size={15} color={theme.danger} />,
        onPress: () => router.push({ pathname: "/recovery-editor/[id]", params: { id } }),
      });
    }
    allActions.push({
      key: "telegram",
      label: status === "cancelled" ? "Lịch sử Telegram" : "Gửi Telegram",
      icon: <MessageCircle size={15} color={theme.text} />,
      onPress: () => openTab("telegram"),
    });
    if (isRenting && permissions.includes("contracts.return")) {
      allActions.push({
        key: "swap",
        label: "Đổi xe",
        icon: <ArrowLeftRight size={15} color={theme.text} />,
        onPress: () => router.push({ pathname: "/swap-editor/[id]", params: { id } }),
      });
    }
    if (canPay) {
      allActions.push({
        key: "finance",
        label: "Điền sổ quỹ",
        icon: <Wallet size={15} color={theme.text} />,
        onPress: () => router.push({ pathname: "/finance/[id]", params: { id } }),
      });
    }
    if (status !== "cancelled") {
      allActions.push({
        key: "qr",
        label: "Mã QR / Nhập phiếu chi",
        icon: <QrCode size={15} color={theme.text} />,
        onPress: () => router.push({ pathname: "/contract-qr/[id]", params: { id } }),
      });
    }
    if (canEdit) {
      allActions.push({
        key: "edit",
        label: "Sửa hợp đồng",
        icon: <FilePenLine size={15} color={theme.text} />,
        onPress: () => router.push({ pathname: "/contract-edit/[id]", params: { id } }),
      });
    }
    if (canEditOwnershipTerms) {
      allActions.push({
        key: "ownership-terms",
        label: "Sửa loại HĐ / mức đóng ngày",
        icon: <FilePenLine size={15} color={theme.text} />,
        onPress: () => router.push({ pathname: "/ownership-terms/[id]", params: { id } }),
      });
    }
    if (canRentBattery) {
      allActions.push({
        key: "battery",
        label: "Thuê pin / sạc",
        icon: <BatteryCharging size={15} color={theme.text} />,
        onPress: () => router.push({ pathname: "/battery-contracts", params: { source: id } }),
      });
    }
    if (record.reminderEligible && permissions.some((p) => p === "contracts.draft" || p === "finance.write")) {
      allActions.push({
        key: "reminder",
        label: "Nhắc nợ",
        icon: <MessageCircle size={15} color={theme.text} />,
        onPress: () => router.push({ pathname: "/reminder-editor/[id]", params: { id } }),
      });
    }
    if (issued) {
      allActions.push({
        key: "lifecycle",
        label: "Trạng thái & xử lý",
        onPress: () => openTab("lifecycle"),
      });
    }
    allActions.push({
      key: "print",
      label: "In hợp đồng",
      icon: <Printer size={15} color={theme.text} />,
      onPress: () => router.push({ pathname: "/print/[kind]/[id]", params: { kind: "contracts", id } }),
    });
    if (status === "completed" && permissions.includes("contracts.delete")) {
      allActions.push({
        key: "hide-contract",
        label: "Ẩn hợp đồng",
        danger: true,
        icon: <Trash2 size={15} color={theme.danger} />,
        onPress: () => setHideConfirm(true),
      });
    }
  }

  const barActions = allActions.slice(0, 2);
  const sheetActions = allActions.slice(2);

  return (
    <View style={{ flex: 1, backgroundColor: theme.background }}>
      {/* Contract Top Header */}
      <View style={styles.headerCard}>
        <View style={styles.headerTop}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: theme.primary, fontSize: 12, fontWeight: "800", letterSpacing: 0.5 }}>
              HỢP ĐỒNG THUÊ XE{detail?.contractTypeName ? ` · ${detail.contractTypeName.toUpperCase()}` : ""}
            </Text>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 21, fontWeight: "800" }}>
              {detail?.code || record.code}
            </Text>
          </View>
          <StatusBadge
            status={status}
            label={contextualStatusLabel("contracts", status)}
          />
        </View>

        <View style={styles.vehicleSummaryRow}>
          <Bike size={15} color={theme.primary} />
          <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "700" }}>
            {detail?.vehicles.length
              ? detail.vehicles.map((v) => v.license || v.name).filter(Boolean).join(", ")
              : record.license || record.vehicleName || "Chưa có xe bàn giao"}
          </Text>
          <Text style={{ color: theme.muted, fontSize: 12.5 }}>· {detail?.storeName || record.storeName}</Text>
        </View>
      </View>

      {/* 11 Web-Matched Numbered Section Tabs (01 → 11) */}
      <View style={styles.tabContainer}>
        <SectionTabs
          sections={CONTRACT_TABS}
          active={activeTab}
          onChange={(tab) => openTab(tab)}
        />
      </View>

      {/* Main Content Area */}
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            {...pullRefresh}
            tintColor={theme.primary}
          />
        }
      >
        {!!callError && <InlineError message={callError} />}

        {!!detail?.holdUntil && (
          <InfoBanner
            tone="info"
            title="Hợp đồng đang bảo lưu"
            message={`Hạn bảo lưu đến ${dateTime(detail.holdUntil)}${detail.heldAt ? ` (bắt đầu ${dateTime(detail.heldAt)})` : ""}.`}
          />
        )}

        {!!detail?.badDebtClosedAt && (
          <InfoBanner
            tone="warning"
            title="Đã đóng hợp đồng nợ xấu"
            message={`Đóng lúc ${dateTime(detail.badDebtClosedAt)}. Công nợ và thu hồi xe vẫn tiếp tục theo dõi.`}
          />
        )}

        {/* TAB 01: THÔNG TIN PHƯƠNG TIỆN */}
        {activeTab === "vehicle" && (
          <View style={{ gap: 12 }}>
            <Card style={{ gap: 4 }}>
              <Text style={[styles.cardTitle, { color: theme.text, marginBottom: 4 }]}>Thời gian thuê</Text>
              <KeyValueRow label="Thuê lúc" value={dateTime(detail?.startDate || record.startsAt)} />
              <KeyValueRow label="Hẹn trả" strong value={dateTime(detail?.endDate || record.endsAt)} />
              {!!(detail?.startDate || record.startsAt) && !!(detail?.endDate || record.endsAt) && (
                <KeyValueRow label="Số ngày thuê" value={formatRentalDuration(detail?.startDate || record.startsAt, detail?.endDate || record.endsAt)} />
              )}
              {record.monitoring?.basis === "return" && (record.monitoring.overdueMinutes ?? 0) > 0 && !!record.monitoring.overdueDueAt && dateTime(record.monitoring.overdueDueAt) !== dateTime(detail?.endDate || record.endsAt) && (
                <KeyValueRow label="Mốc tính quá hạn" strong valueColor={theme.warning} value={dateTime(record.monitoring.overdueDueAt)} />
              )}
            </Card>
            <CollapsibleList title="Thông tin xe trong hợp đồng" count={vehicles.length}
              summary={`${vehicles.length} xe`} collapse={vehicles.length > 2}>
            {vehicles.map((vehicle, index) => (
              <Card key={`${vehicle.id}:${index}`} style={{ gap: 4 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 4 }}>
                  <Text style={[styles.cardTitle, { color: theme.text, flex: 1 }]}>
                    Thông tin xe thuê số {index + 1}
                  </Text>
                  {vehicle.swappedAt ? <StatusBadge status="pending" label="Đã đổi" /> : vehicle.completedAt ? <StatusBadge status="completed" label="Đã trả" /> : null}
                </View>
                <KeyValueRow label="Tên xe" strong value={vehicle.name} />
                <KeyValueRow label="Biển số" strong valueColor={theme.primary} selectable value={vehicle.license} />
                <KeyValueRow label="Cơ sở quản lý xe lúc lập hợp đồng" value={vehicle.stockStoreName} />
                {!!vehicle.color && <KeyValueRow label="Màu xe" value={vehicle.color} />}
                {!!vehicle.typeText && <KeyValueRow label="Loại xe" value={vehicle.typeText} />}
                {!!vehicle.brand && <KeyValueRow label="Hãng xe" value={vehicle.brand} />}
                {!!vehicle.year && <KeyValueRow label="Đời xe" value={vehicle.year} />}
                {!!vehicle.driverName && <KeyValueRow label="Tên người lái" value={vehicle.driverName} />}
                {!!vehicle.driverLicenseNumber && <KeyValueRow label="Số GP lái xe" value={vehicle.driverLicenseNumber} />}
                {!!vehicle.driverLicenseIssuedOn && <KeyValueRow label="Ngày cấp GPLX" value={vehicle.driverLicenseIssuedOn} />}
                {!!vehicle.borrowHats && <KeyValueRow label="Số mũ mượn" value={vehicle.borrowHats} />}
                {!!vehicle.borrowRaincoats && <KeyValueRow label="Số áo mưa" value={vehicle.borrowRaincoats} />}
                <KeyValueRow label="Thuê lúc" value={vehicle.rentAt ? dateTime(vehicle.rentAt) : "—"} />
                <KeyValueRow label={vehicle.swappedAt ? "Đã đổi" : vehicle.completedAt ? "Đã trả" : "Hẹn trả"} strong value={vehicle.swappedAt ? dateTime(vehicle.swappedAt) : vehicle.completedAt ? dateTime(vehicle.completedAt) : vehicle.returnAt ? dateTime(vehicle.returnAt) : "—"} />
                {!!vehicle.rentAt && !!(vehicle.swappedAt || vehicle.completedAt || vehicle.returnAt) && (
                  <KeyValueRow label="Số ngày thuê" value={formatRentalDuration(vehicle.rentAt, vehicle.swappedAt || vehicle.completedAt || vehicle.returnAt) } />
                )}
              </Card>
            ))}
            </CollapsibleList>
            <Button
              size="sm"
              secondary
              label="Ảnh biển số xe"
              icon={<FileText size={14} color={theme.text} />}
              onPress={() => router.push({ pathname: "/record-media/[entity]/[id]", params: { entity: "contracts", id } })}
            />
          </View>
        )}

        {/* TAB 02: HỢP ĐỒNG */}
        {activeTab === "contract" && (
          <View style={{ gap: 12 }}>
            <Card style={{ gap: 4 }}>
              <Text style={[styles.cardTitle, { color: theme.text, marginBottom: 4 }]}>Thông tin hợp đồng & Pháp lý</Text>
              <KeyValueRow label="Mã hợp đồng / Số HĐ giấy" strong selectable value={detail?.code || record.code} />
              <KeyValueRow label="Trạng thái hợp đồng" value={contextualStatusLabel("contracts", status)} />
              <KeyValueRow label="Loại hợp đồng" value={detail?.contractTypeName || record.monitoring?.contractTypeName || "Thuê ngày / tháng"} />
              {isOwnership && (
                <>
                  <KeyValueRow
                    label="Thời hạn sở hữu"
                    value={detail?.ownershipTermMonths && detail.ownershipTermMonths !== "custom" ? `${detail.ownershipTermMonths} tháng` : "Chưa phân loại"}
                  />
                  {status !== "draft" && (
                    <KeyValueRow
                      label="Số tiền đóng mỗi ngày"
                      strong
                      value={detail?.ownershipDailyAmount != null ? `${money(detail.ownershipDailyAmount)} / ngày` : "Chưa xác định"}
                    />
                  )}
                </>
              )}
              <KeyValueRow label="Ngày ký hợp đồng" value={detail?.signedOn} />
              <KeyValueRow label="Ngày tạo / nhập hợp đồng" value={detail?.createdOn} />
              {!!detail?.customerSource && <KeyValueRow label="Nguồn khách" value={detail.customerSource} />}
              {!!detail?.customerSourceUrl && <KeyValueRow label="Liên kết nguồn khách" selectable value={detail.customerSourceUrl} />}
              <KeyValueRow label="Cơ sở nguồn khách / doanh thu" value={detail?.storeName || record.storeName} />
              {!!detail?.vehicleStoreName && detail.vehicleStoreName !== detail.storeName && (
                <KeyValueRow label="Cửa hàng xe" value={detail.vehicleStoreName} />
              )}
              <KeyValueRow label="Nhân viên lập HĐ" value={detail?.staffName} />
              {!!detail?.salesStaffName && <KeyValueRow label="NVKD ghi nhận doanh số" value={detail.salesStaffName} />}
              {!!(detail?.billingNextDueAt || record.monitoring?.nextDueAt) && (
                <KeyValueRow label="Ngày hẹn cần đóng tiếp theo" strong valueColor={theme.primary} value={dateTime(detail?.billingNextDueAt || record.monitoring?.nextDueAt || "")} />
              )}
            </Card>

            <ContractApprovalSummary id={id} />
          </View>
        )}

        {/* TAB 03: NỢ XẤU / BẢO LƯU */}
        {activeTab === "lifecycle" && (
          <View style={{ gap: 12 }}>
            <Card style={{ gap: 10 }}>
              <Text style={[styles.cardTitle, { color: theme.text }]}>Nợ xấu / bảo lưu</Text>
              {status === "draft" ? (
                <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
                  Hợp đồng này đang Lưu nháp, chưa thể bảo lưu hoặc xử lý nợ xấu. Để bảo lưu, chọn hợp đồng thuê sở hữu đã phát hành ở trạng thái Đang thuê hoặc Quá hạn.
                </Text>
              ) : (
                <>
                  <KeyValueRow label="Trạng thái hiện tại" strong value={contextualStatusLabel("contracts", status)} />
                  {!!detail?.heldAt && <KeyValueRow label="Bắt đầu bảo lưu" value={dateTime(detail.heldAt)} />}
                  {!!detail?.holdUntil && <KeyValueRow label="Hạn bảo lưu" strong value={dateTime(detail.holdUntil)} />}
                  {!!detail?.badDebtClosedAt && <KeyValueRow label="Đóng hợp đồng nợ xấu lúc" value={dateTime(detail.badDebtClosedAt)} />}
                  <Button
                    size="sm"
                    label="Trạng thái & xử lý"
                    onPress={() => router.push({ pathname: "/contract-lifecycle/[id]", params: { id } })}
                  />
                  {permissions.includes("contracts.settle") && ["renting", "overdue", "wait_payment", "bad_debt", "completed"].includes(status) && (
                    <Button
                      size="sm"
                      secondary
                      label="Thanh toán và đóng hợp đồng"
                      onPress={() => router.push({ pathname: "/contract-operation/[action]/[id]", params: { id, action: "payment_settlement" } })}
                    />
                  )}
                  <Button
                    size="sm"
                    secondary
                    label="Ghi chú tình trạng khách"
                    onPress={() => router.push({ pathname: "/collection-followup/[id]", params: { id } })}
                  />
                </>
              )}
            </Card>
          </View>
        )}

        {/* TAB 04: KHÁCH HÀNG (BÊN B) */}
        {activeTab === "customer" && (
          <View style={{ gap: 12 }}>
            <Card style={{ gap: 4 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                <Text style={[styles.cardTitle, { color: theme.text }]}>Thông tin khách hàng (Bên B)</Text>
                <User size={17} color={theme.muted} />
              </View>
              {!!detail?.vehicleStoreName && <KeyValueRow label="Cửa hàng xe" value={detail.vehicleStoreName} />}
              <KeyValueRow label="Cơ sở nguồn khách / doanh thu" value={detail?.storeName || record.storeName} />
              {!!detail?.staffName && <KeyValueRow label="Đại diện ủy quyền Bên A" value={detail.staffName} />}
              <KeyValueRow label="Tên khách hàng" strong value={detail?.customer.name || record.name || "Chưa ghi nhận"} />
              {detail?.customer.customerType === "foreign" && <KeyValueRow label="Phân loại khách" value="Khách nước ngoài" />}
              {!!detail?.customer.nationality && <KeyValueRow label="Quốc tịch" value={detail.customer.nationality} />}
              <KeyValueRow label="SĐT" strong selectable valueColor={theme.primary} value={displayPhone} />
              {!!(detail?.customer.contactChannel || record.contactChannel) && (
                <KeyValueRow label="Kênh liên hệ" value={detail?.customer.contactChannel || record.contactChannel} />
              )}
              {!!(detail?.customer.contactDetail || record.contactDetail) && (
                <KeyValueRow label="Tài khoản / ID liên hệ" selectable value={detail?.customer.contactDetail || record.contactDetail} />
              )}
              <KeyValueRow label={detail?.customer.customerType === "foreign" ? "Số hộ chiếu / giấy tờ" : "Số CMTND/CCCD"} selectable strong value={detail?.customer.idCard} />
              {!!detail?.customer.idCardIssuedOn && <KeyValueRow label="Ngày cấp CCCD" value={detail.customer.idCardIssuedOn} />}
              {!!detail?.customer.idCardIssuedBy && <KeyValueRow label="Nơi cấp CCCD" value={detail.customer.idCardIssuedBy} />}
              {!!detail?.customer.driverLicenseNumber && <KeyValueRow label="Số giấy phép lái xe" selectable value={detail.customer.driverLicenseNumber} />}
              {!!detail?.customer.driverLicenseIssuedOn && <KeyValueRow label="Ngày cấp GPLX" value={detail.customer.driverLicenseIssuedOn} />}
              <KeyValueRow label="Nơi ở hiện tại" selectable value={detail?.customer.address || record.address} />
              {!!detail?.customer.email && <KeyValueRow label="Email" selectable value={detail.customer.email} />}

              {!!(detail?.customer.customerNote || record.customerNote) && (
                <View style={[styles.noteBox, { backgroundColor: theme.warningBackground, borderColor: theme.warning }]}>
                  <Text style={{ color: theme.warning, fontSize: 12, fontWeight: "700" }}>Cảnh báo:</Text>
                  <Text selectable style={{ color: theme.text, fontSize: 13, lineHeight: 19 }}>
                    {detail?.customer.customerNote || record.customerNote}
                  </Text>
                </View>
              )}

              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 8 }}>
                {canCall && (
                  <Button
                    size="sm"
                    label={`Gọi ${cleanPhone}`}
                    icon={<Phone size={14} color={theme.primaryText} />}
                    onPress={handleCall}
                  />
                )}
                {detail?.customer.id && permissions.includes("customers.read") && (
                  <Button
                    size="sm"
                    secondary
                    label="Mở hồ sơ khách"
                    onPress={() => router.push({ pathname: "/record/[kind]/[id]", params: { kind: "customers", id: String(detail.customer.id) } })}
                  />
                )}
                <Button
                  size="sm"
                  secondary
                  label={detail?.customer.id && permissions.includes('customers.read') ? 'Giấy tờ và CCCD khách hàng' : 'Giấy tờ và CCCD trong hợp đồng'}
                  icon={<FileText size={14} color={theme.text} />}
                  onPress={() =>
                    router.push({
                      pathname: "/record-media/[entity]/[id]",
                      params: detail?.customer.id && permissions.includes('customers.read')
                        ? { entity: "customers", id: String(detail.customer.id), kind: "customer", referenceId: String(detail.customer.id) }
                        : { entity: "contracts", id, kind: "rental", referenceId: id },
                    })
                  }
                />
              </View>
            </Card>

            {detail && detail.customer.relatives.length > 0 && (
              <Card style={{ gap: 6 }}>
                <Text style={[styles.cardTitle, { color: theme.text }]}>Người thân ({detail.customer.relatives.length})</Text>
                {detail.customer.relatives.map((rel, idx) => (
                  <KeyValueRow
                    key={idx}
                    label={rel.relationship || `Người thân ${idx + 1}`}
                    selectable
                    value={`${rel.name}${rel.phone ? ` · ${rel.phone}` : ""}`}
                  />
                ))}
              </Card>
            )}
          </View>
        )}

        {/* TAB 05: CHI PHÍ */}
        {activeTab === "payment" && (
          <View style={{ gap: 12 }}>
            <Card style={{ gap: 12 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <Text style={[styles.cardTitle, { color: theme.text, flex: 1 }]}>Phí thuê xe & Tiền cọc</Text>
                {canEditRentalTerms && (
                  <Button
                    size="sm"
                    secondary
                    label="Sửa giá thuê"
                    icon={<FilePenLine size={14} color={theme.text} />}
                    onPress={() => router.push({ pathname: "/rental-terms/[id]", params: { id } })}
                  />
                )}
              </View>

              <View style={styles.grid2}>
                <View style={[styles.gridCol, { backgroundColor: theme.background, borderColor: theme.border }]}>
                  <Text style={{ color: theme.muted, fontSize: 12 }}>Tổng phí thuê xe</Text>
                  <Text style={{ color: theme.text, fontSize: 16, fontWeight: "800", marginTop: 3 }}>
                    {money(totalAmount)}
                  </Text>
                </View>

                <View style={[styles.gridCol, { backgroundColor: theme.background, borderColor: theme.border }]}>
                  <Text style={{ color: theme.muted, fontSize: 12 }}>Đã thu tiền thuê</Text>
                  <Text style={{ color: theme.success, fontSize: 16, fontWeight: "800", marginTop: 3 }}>
                    {money(paidAmount)}
                  </Text>
                </View>
              </View>

              <View style={{ gap: 2 }}>
                {!!(detail?.startDate || record.startsAt) && !!(detail?.endDate || record.endsAt) && (
                  <KeyValueRow label="Số ngày thuê" value={formatRentalDuration(detail?.startDate || record.startsAt, detail?.endDate || record.endsAt)} />
                )}
                {detail?.returnAdjustmentAmount != null && detail.returnAdjustmentAmount !== 0 && (
                  <KeyValueRow
                    label="Phát sinh trả xe (+ trễ / − trả sớm)"
                    valueColor={detail.returnAdjustmentAmount > 0 ? theme.warning : theme.success}
                    value={`${detail.returnAdjustmentAmount > 0 ? "+" : "−"}${money(Math.abs(detail.returnAdjustmentAmount))}`}
                  />
                )}
                <KeyValueRow label="Còn thiếu tiền thuê" strong valueColor={remaining && remaining > 0 ? theme.danger : theme.text} value={money(remaining)} />
                {detail?.packageName ? <KeyValueRow label="Gói thuê / Đơn giá áp dụng" value={`${detail.packageName}${detail.unitPrice != null ? ` · ${money(detail.unitPrice)}` : ""}`} /> : null}
                <KeyValueRow label="Số tiền đặt cọc" value={money(detail?.depositAmount ?? null)} />
                <KeyValueRow label="Cọc đã thu" valueColor={theme.success} value={money(detail?.depositPaid ?? null)} />
                <KeyValueRow label="Đã trả cọc" value={money(detail?.depositRefunded ?? null)} />
                <KeyValueRow label="Cọc đang giữ" strong valueColor={theme.primary} value={money(detail?.depositHeld ?? null)} />
                {!!detail?.paymentMethod && <KeyValueRow label="Hình thức thanh toán" value={detail.paymentMethod} />}
                {!!detail?.depositPaymentMethod && <KeyValueRow label="Hình thức đặt cọc" value={detail.depositPaymentMethod} />}
              </View>

              {detail?.hasBillingPlan && (
                <View style={{ gap: 2, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.border }}>
                  <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "700", marginBottom: 2 }}>Lịch đóng tiền thuê sở hữu</Text>
                  <KeyValueRow label="Tiền thuê theo lịch (cọc riêng)" value={money(detail.billingExpectedTotal ?? null)} />
                  <KeyValueRow label="Đã đóng đủ kỳ" value={`${detail.billingPaidPeriods ?? "—"} / ${detail.billingPeriodCount ?? "—"}`} />
                  <KeyValueRow label="Ngày hẹn cần đóng tiếp theo" value={detail.billingNextDueAt ? dateTime(detail.billingNextDueAt) : "Không còn khoản đến hẹn"} />
                  <KeyValueRow label="Tiền đến hạn còn thiếu" value={money(detail.billingDueAmount)} />
                </View>
              )}

              {detail && detail.extraCharges.length > 0 && (
                <View style={{ gap: 2, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.border }}>
                  {detail.extraCharges.length <= 4 && <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "700", marginBottom: 2 }}>Phí khác trong hợp đồng</Text>}
                  <CollapsibleList title="Phí khác trong hợp đồng" count={detail.extraCharges.length}
                    summary={`${detail.extraCharges.length} khoản phí`}>
                  {detail.extraCharges.map((ch, idx) => (
                    <KeyValueRow key={idx} label={ch.name || `Phí #${idx + 1}`} value={`${money(Number(ch.amount || 0))}${ch.method ? ` · ${paymentMethodLabel(ch.method as PaymentMethod)}` : ""}`} />
                  ))}
                  </CollapsibleList>
                </View>
              )}

              {detail?.receipts && (
                <View style={{ gap: 2, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.border }}>
                  <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "700", marginBottom: 2 }}>Tổng hợp phiếu đã duyệt</Text>
                  <KeyValueRow label="Tổng thu (đã duyệt)" valueColor={theme.success} value={money(detail.receipts.received)} />
                  <KeyValueRow label="Tổng chi (đã duyệt)" valueColor={theme.danger} value={money(detail.receipts.spent)} />
                  <KeyValueRow label="Chênh lệch" strong value={money(detail.receipts.net)} />
                </View>
              )}

              {detail?.paymentMismatch && (
                <InfoBanner
                  tone="warning"
                  title="Cần đối chiếu số thu"
                  message={`Số thu thuê / phí theo phiếu (sau hoàn tiền thuê) là ${money(detail.receiptsPaid)}, khác số tổng hợp ${money(detail.paidAmount)} đang lưu trên hợp đồng. Cần đối chiếu trước khi quyết toán.`}
                />
              )}

              {record.monitoring && (
                <View style={{ gap: 2, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.border }}>
                  {record.monitoring.dueAmount !== null && (
                    <KeyValueRow
                      label="Tiền đến hạn còn thiếu"
                      strong
                      valueColor={record.monitoring.collectionOverdue ? theme.danger : theme.text}
                      value={money(record.monitoring.dueAmount)}
                    />
                  )}
                  {record.monitoring.lateFeeEstimate !== null && (
                    <KeyValueRow label="Phí quá hạn tạm tính" valueColor={theme.warning} value={money(record.monitoring.lateFeeEstimate)} />
                  )}
                  {record.monitoring.companyPaidAmount !== null && (
                    <KeyValueRow label="Đã vào TK công ty (SePay)" value={money(record.monitoring.companyPaidAmount)} />
                  )}
                </View>
              )}

              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
                {canPay && (
                  <Button
                    size="sm"
                    equalWidth
                    label="Điền sổ quỹ"
                    icon={<Wallet size={15} color={theme.primaryText} />}
                    onPress={() => router.push({ pathname: "/finance/[id]", params: { id } })}
                  />
                )}
                {status !== "cancelled" && (
                  <Button
                    size="sm"
                    equalWidth
                    secondary
                    label="Mã QR"
                    icon={<QrCode size={15} color={theme.text} />}
                    onPress={() => router.push({ pathname: "/contract-qr/[id]", params: { id } })}
                  />
                )}
              </View>

              {!["draft", "cancelled"].includes(status) && permissions.some((p) => p === "contracts.draft" || p === "finance.write") && (
                <Button
                  size="sm"
                  secondary
                  label="Sửa tiền cọc / khoản đã thu"
                  onPress={() => router.push({ pathname: "/contract-correction/[kind]/[id]", params: { kind: "receipts", id } })}
                />
              )}
              {!["draft", "cancelled"].includes(status) && permissions.some((p) => p === "contracts.renew" || p === "finance.write") && (
                <Button
                  size="sm"
                  secondary
                  label="Sửa ngày / tiền thực thu gia hạn"
                  onPress={() => router.push({ pathname: "/contract-correction/[kind]/[id]", params: { kind: "renewal", id } })}
                />
              )}
              {issued && permissions.includes("contracts.renew") && (
                <Button
                  size="sm"
                  secondary
                  label="Xem bill gia hạn đã lưu"
                  icon={<FileSpreadsheet size={15} color={theme.text} />}
                  onPress={() => router.push({ pathname: "/renewal-bill/[id]", params: { id } })}
                />
              )}
            </Card>
          </View>
        )}

        {/* TAB 06: PIN / SẠC */}
        {activeTab === "battery" && (
          <Card style={{ gap: 10 }}>
            <Text style={[styles.cardTitle, { color: theme.text }]}>Hợp đồng pin / sạc liên kết</Text>
            {status === "draft" ? (
              <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
                Phát hành hợp đồng xe trước khi liên kết hợp đồng pin / sạc.
              </Text>
            ) : (
              <>
                <KeyValueRow label="Số hợp đồng pin / sạc liên kết" strong value={String(detail?.batteryCount ?? 0)} />
                <Button
                  size="sm"
                  label={`Thuê pin / sạc${detail?.batteryCount ? ` (${detail.batteryCount})` : ""}`}
                  icon={<BatteryCharging size={15} color={theme.primaryText} />}
                  onPress={() => router.push({ pathname: "/battery-contracts", params: { source: id } })}
                />
                {!isDraft && (
                  <Button
                    size="sm"
                    secondary
                    label="Đổi pin theo hợp đồng xe"
                    onPress={() => router.push({ pathname: "/contract-operation/[action]/[id]", params: { id, action: "battery_swap" } })}
                  />
                )}
              </>
            )}
          </Card>
        )}

        {/* TAB 07: KÝ KẾT & GHI CHÚ */}
        {activeTab === "signing" && (
          <View style={{ gap: 12 }}>
            <Card style={{ gap: 6 }}>
              <Text style={[styles.cardTitle, { color: theme.text }]}>Ký kết & Ghi chú</Text>
              <KeyValueRow label="Tài sản thế chấp / Đặt cọc tài sản" value={detail?.collateralDescription} />
              <KeyValueRow label="Người ký Bên A (Himoto)" value={detail?.staffName} />
              <KeyValueRow label="Người ký Bên B (Khách thuê)" value={detail?.customer.name || record.name} />
              <KeyValueRow label="Ghi chú hợp đồng" selectable value={detail?.notes} />
              <KeyValueRow label="Cảnh báo" selectable value={detail?.customer.customerNote || record.customerNote} />
            </Card>

            <Card style={{ gap: 8 }}>
              <Text style={[styles.cardTitle, { color: theme.text }]}>Ảnh hợp đồng đã ký & bill chuyển khoản</Text>
              <Button
                size="sm"
                secondary
                label="Xem / tải ảnh hợp đồng & bill"
                icon={<FileText size={14} color={theme.text} />}
                onPress={() => router.push({ pathname: "/record-media/[entity]/[id]", params: { entity: "contracts", id, kind: "rental", referenceId: id } })}
              />
            </Card>
          </View>
        )}

        {/* TAB 08: LỊCH SỬ CHỈNH SỬA */}
        {activeTab === "changes" && <InlineChangesTab id={id} />}

        {/* TAB 09: LỊCH SỬ THU CHI */}
        {activeTab === "cashflow" && (
          <InlineCashflowTab
            id={id}
            status={status}
            canPay={canPay}
            remaining={remaining}
            depositHeld={depositHeld}
          />
        )}

        {/* TAB 10: ẢNH THUÊ / TRẢ XE */}
        {activeTab === "photos" && <ContractPhotosTab id={id} />}

        {/* TAB 11: TELEGRAM */}
        {activeTab === "telegram" && <InlineTelegramTab id={id} status={status} />}
      </ScrollView>

      {/* Sticky Web-Matched Bottom Action Bar (replaces oversized mid-page card) */}
      {allActions.length > 0 && (
        <View style={[styles.stickyBar, { backgroundColor: theme.surface, borderTopColor: theme.border }]}>
          <View style={styles.stickyBarInner}>
            {barActions.map((act) => (
              <View key={act.key} style={{ flex: 1 }}>
                <Button
                  size="sm"
                  secondary={!act.primary}
                  danger={act.danger}
                  label={act.label}
                  icon={act.icon}
                  onPress={() => {
                    haptics.light();
                    act.onPress();
                  }}
                />
              </View>
            ))}
            {sheetActions.length > 0 && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Thao tác khác"
                onPress={() => {
                  haptics.selection();
                  setMoreOpen(true);
                }}
                style={({ pressed }) => [
                  styles.moreBtn,
                  {
                    borderColor: theme.border,
                    backgroundColor: theme.background,
                    opacity: pressed ? 0.72 : 1,
                  },
                ]}
              >
                <MoreHorizontal size={20} color={theme.text} />
              </Pressable>
            )}
          </View>
        </View>
      )}

      {/* Overflow Action Sheet matching remaining Web ContractDetail footer buttons */}
      <Modal visible={moreOpen} transparent animationType="fade" onRequestClose={() => setMoreOpen(false)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => setMoreOpen(false)}>
          <Pressable
            onPress={(e) => e.stopPropagation()}
            style={[styles.sheetBody, { backgroundColor: theme.surface, borderColor: theme.border }]}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
              <Text style={{ color: theme.text, fontSize: 16, fontWeight: "800" }}>
                Thao tác hợp đồng · {detail?.code || record.code}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Đóng"
                onPress={() => setMoreOpen(false)}
                style={{ padding: 6 }}
              >
                <X size={20} color={theme.muted} />
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: 420 }} contentContainerStyle={{ gap: 8, paddingBottom: 8 }}>
              {sheetActions.map((act) => (
                <Button
                  key={act.key}
                  size="sm"
                  secondary={!act.primary}
                  danger={act.danger}
                  label={act.label}
                  icon={act.icon}
                  onPress={() => {
                    haptics.light();
                    setMoreOpen(false);
                    act.onPress();
                  }}
                />
              ))}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      {hideConfirm && (
        <ConfirmEdit
          title="Ẩn hợp đồng đã hoàn thành?"
          message={`Hợp đồng ${detail?.code || record.code} sẽ được ẩn khỏi danh sách đang quản lý. Lịch sử và phiếu thu/chi vẫn được giữ trên hệ thống.`}
          confirmLabel="Xác nhận ẩn hợp đồng"
          busy={hideBusy}
          onCancel={() => setHideConfirm(false)}
          onConfirm={() => { void submitHideContract(); }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  headerCard: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 6,
    gap: 6,
    maxWidth: 760,
    width: "100%",
    alignSelf: "center",
  },
  headerTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 8,
  },
  vehicleSummaryRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
  },
  tabContainer: {
    paddingHorizontal: 16,
    paddingBottom: 6,
    maxWidth: 760,
    width: "100%",
    alignSelf: "center",
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 24,
    gap: 12,
    maxWidth: 760,
    width: "100%",
    alignSelf: "center",
  },
  stickyBar: {
    borderTopWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  stickyBarInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    maxWidth: 760,
    width: "100%",
    alignSelf: "center",
  },
  moreBtn: {
    width: 44,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent: "flex-end",
  },
  sheetBody: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    padding: 18,
    paddingBottom: 28,
    gap: 8,
    maxWidth: 760,
    width: "100%",
    alignSelf: "center",
  },
  cardTitle: {
    fontSize: 15.5,
    fontWeight: "800",
  },
  noteBox: {
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
    gap: 4,
    marginTop: 6,
  },
  grid2: {
    flexDirection: "row",
    gap: 8,
  },
  gridCol: {
    flex: 1,
    padding: 11,
    borderRadius: 10,
    borderWidth: 1,
  },
});
