import { useScreenActive } from '@/hooks/use-screen-active';
import { pendingDelay } from '@/lib/poll-delay';
import { useEffect,useRef,useState } from "react";
import { useQuery,useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { Pencil } from "lucide-react-native";
import { Text,View } from "react-native";
import { useSession } from "@/providers/session";
import { haptics } from "@/lib/haptics";
import { toast } from "@/components/toast";
import { useTheme } from "@/theme";
import { Button,Card,InlineError } from "./ui";
import { ConfirmEdit } from "./editor-sheet";
const labels:Record<string,string>={pending:'Chờ gửi',sending:'Đang gửi',sent:'Đã gửi',failed:'Gửi thất bại',unknown:'Chưa rõ kết quả',awaiting_config:'Chưa cấu hình nhóm / bot'};
export function BatteryTelegramStatus({
  id,
  requestKey,
  title,
  disabled=false,
}: {
  id: string;
  requestKey: string;
  title?: string;
  disabled?:boolean;
}) {
  const { api, session } = useSession(),
    theme = useTheme(),
    cache = useQueryClient(),
    [busy, setBusy] = useState(false),
    [confirmingUnknown, setConfirmingUnknown] = useState(false),
    [error, setError] = useState(""),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const screenActive=useScreenActive();
  const queryKey = ["battery-telegram", session!.user.id, id, requestKey] as const;
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api!.batteryTelegram(id, requestKey, signal),
    retry: false,
    enabled:screenActive,
    refetchInterval: q => screenActive && !busy && ["pending", "sending"].includes(q.state.data?.status || "") ? pendingDelay(q.state) : false,
    refetchIntervalInBackground: false,
  });
  async function send(confirmUnknown = false) {
    if (!api || busy || disabled) return;
    setBusy(true);
    setError("");
    try {
      const updated = await api.sendBatteryTelegram(id, requestKey, confirmUnknown);
      if (alive.current) {
        cache.setQueryData(queryKey, updated);
        if (updated.status === "sent") {
          haptics.success();
          toast.success("Đã gửi tin Telegram.");
        } else if (confirmUnknown) {
          haptics.success();
          toast.success("Đã xếp gửi lại Telegram.");
        }
      }
    } catch (cause) {
      if (alive.current) setError((cause as Error).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  const heading =
    title ||
    (requestKey === "rental"
      ? "Telegram thuê pin / sạc"
      : "Telegram lượt trả pin");
  const actionLabel =
    requestKey === "rental"
      ? "thuê pin / sạc"
      : heading.toLowerCase().includes("gia hạn")
        ? "gia hạn pin"
        : "trả pin";

  return (
    <Card style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Text style={{ color: theme.text, fontSize: 20, fontWeight: "800", flex: 1 }}>
          {heading}
        </Text>
        {query.data && requestKey === "rental" && session!.user.permissions.includes("contracts.draft") && (
          <Button
            size="sm"
            secondary
            icon={<Pencil size={14} color={theme.text} />}
            label="Sửa HĐ pin"
            onPress={() => router.push({ pathname: "/battery-editor/[id]", params: { id } })}
          />
        )}
      </View>
      {query.data && (
        <>
          <Text style={{ color: theme.muted }}>
            {query.data.destination_label} ·{" "}
            {query.data.status
              ? labels[query.data.status] || query.data.status
              : "Chưa tạo tin"}
          </Text>
          <Text selectable style={{ color: theme.text, lineHeight: 24 }}>
            {query.data.text}
          </Text>
          <Text style={{color:theme.muted}}>{query.data.photo_count??0} ảnh sẽ gửi. {disabled?'Lưu hết bộ ảnh đang chọn trước khi gửi.':''}</Text>
          {!query.data.eligible && (
            <Text style={{ color: theme.muted, lineHeight: 22 }}>
              Lượt này chưa đủ điều kiện gửi Telegram (chỉ gửi cho hợp đồng hoặc lượt gia hạn/trả hợp lệ).
            </Text>
          )}
          {query.data.eligible && query.data.can_send && (
            <Button
              label={query.data.status === "sent" ? "Gửi ảnh bổ sung Telegram" : `Gửi Telegram ${actionLabel}`}
              loading={busy}
              disabled={disabled}
              onPress={() => { void send(); }}
            />
          )}
          {["unknown", "sending"].includes(query.data.status || "") && (
            <Text style={{ color: theme.muted, lineHeight: 24 }}>
              Kiểm tra nhóm Telegram trước khi gửi tiếp. Giữ nguyên mã giao dịch
              và kết quả đã có.
            </Text>
          )}
          {query.data.eligible && query.data.status === "unknown" && (
            <Button
              secondary
              label="Xác nhận chưa có trên nhóm & gửi lại"
              loading={busy}
              disabled={disabled}
              onPress={() => setConfirmingUnknown(true)}
            />
          )}
        </>
      )}
      {confirmingUnknown && (
        <ConfirmEdit
          title="Xác nhận gửi lại Telegram?"
          message="Chỉ bấm xác nhận sau khi đã kiểm tra nhóm Telegram và chắc chắn chưa có tin giao dịch pin này."
          confirmLabel="Đã kiểm tra & gửi lại"
          busy={busy}
          onCancel={() => setConfirmingUnknown(false)}
          onConfirm={() => {
            setConfirmingUnknown(false);
            void send(true);
          }}
        />
      )}
      {(error || query.error?.message) && (
        <InlineError message={error || query.error!.message} />
      )}
      <Button
        secondary
        label={`Kiểm tra Telegram ${actionLabel}`}
        loading={query.isFetching}
        onPress={() => {
          void query.refetch();
        }}
      />
    </Card>
  );
}
