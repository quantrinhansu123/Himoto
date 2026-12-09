import { useEffect,useRef,useState } from "react";
import { useQuery,useQueryClient } from "@tanstack/react-query";
import { Text } from "react-native";
import { useSession } from "@/providers/session";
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
    [error, setError] = useState(""),
    [confirm, setConfirm] = useState(false),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const queryKey = ["battery-telegram", session!.user.id, id, requestKey] as const;
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api!.batteryTelegram(id, requestKey, signal),
    retry: false,
    refetchInterval: q => !busy && ["pending", "sending"].includes(q.state.data?.status || "") ? 2000 : false,
    refetchIntervalInBackground: false,
  });
  async function send() {
    if (!api || busy || disabled) return;
    setBusy(true);
    setConfirm(false);
    setError("");
    try {
      const updated = await api.sendBatteryTelegram(id, requestKey);
      if (alive.current) cache.setQueryData(queryKey, updated);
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
      <Text style={{ color: theme.text, fontSize: 20, fontWeight: "800" }}>
        {heading}
      </Text>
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
              label={query.data.status === "sent" ? "Gửi ảnh bổ sung Telegram" : `Rà soát gửi Telegram ${actionLabel}`}
              loading={busy}
              disabled={disabled}
              onPress={() => setConfirm(true)}
            />
          )}
          {["unknown", "sending"].includes(query.data.status || "") && (
            <Text style={{ color: theme.muted, lineHeight: 24 }}>
              Kiểm tra nhóm Telegram trước khi gửi tiếp. Giữ nguyên mã giao dịch
              và kết quả đã có.
            </Text>
          )}
        </>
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
      {confirm && (
        <ConfirmEdit
          title={`Gửi Telegram ${actionLabel}?`}
          message={`Đích: ${query.data?.destination_label}\n\n${query.data?.text || ""}`}
          confirmLabel={`Xác nhận gửi Telegram ${actionLabel}`}
          onCancel={() => setConfirm(false)}
          onConfirm={() => {
            void send();
          }}
        />
      )}
    </Card>
  );
}
