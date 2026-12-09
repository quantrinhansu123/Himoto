import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { uuid } from "expo";
import { Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { reminderOperation } from "../../../../shared/mobile-debt-reminders";
import { useSession } from "@/providers/session";
import { pendingWrites } from "@/lib/pending-writes";
import { money, useTheme } from "@/theme";
import { FormField } from "@/components/form-fields";
import { KeyboardFormScrollView } from "@/components/keyboard-form-scroll-view";
import { Button, Card, InlineError, KeyValueRow, StateView } from "@/components/ui";
import { ConfirmEdit } from "@/components/editor-sheet";
function Editor({ id }: { id: string }) {
  const { api, session } = useSession(), theme = useTheme(), [message, setMessage] = useState<string | null>(null), [busy, setBusy] = useState(false), [attempted, setAttempted] = useState(false), [error, setError] = useState(""), [confirm, setConfirm] = useState(false);
  const running = useRef(false), alive = useRef(true); useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const allowed = session!.user.permissions.includes("contracts.read") && session!.user.permissions.some(p => p === "contracts.draft" || p === "finance.write");
  const query = useQuery({ queryKey: ["reminder-context", session!.user.id, id], queryFn: ({ signal }) => api!.reminderContext(id, signal), enabled: allowed, retry: false });
  if (!allowed) return <StateView title="Không có quyền gửi nhắc nợ" />;
  if (query.isPending) return <StateView title="Đang lấy công nợ hiện tại" loading />;
  if (query.isError) return <StateView title="Chưa thể soạn nhắc nợ" message={query.error.message} retry={() => { void query.refetch(); }} />;
  const context = query.data, content = message ?? context.message;
  async function send() {
    if (!api || !session || running.current || attempted || !content.trim()) return; running.current = true; setBusy(true); setConfirm(false); setError("");
    const scope = { origin: api.origin, userId: session.user.id, storeId: session.user.allStores ? null : session.user.storeId, allStores: session.user.allStores }, operation = reminderOperation(context.id);
    let activeKey = "";
    try {
      const intent = await pendingWrites.reserveExclusive(scope, operation, [operation], () => uuid.v4().toLowerCase()); if (!alive.current) return;
      setAttempted(true); if (!intent.created) throw Error("Còn lần gửi chưa đối chiếu. Mở Tài khoản để kiểm tra mã gốc trước khi tạo lần mới.");
      activeKey = intent.key;
      await api.sendReminder({ order_id: context.id, revision: context.revision, amount: context.amount, phone: context.phone, message: content }, intent.key); if (!alive.current) return;
      activeKey = "";
      router.replace({ pathname: "/reminder-result/[key]", params: { key: intent.key } });
    } catch (cause) {
      const status = typeof (cause as { status?: unknown })?.status === "number" ? (cause as { status: number }).status : 0;
      if (activeKey && status >= 400 && status < 500) {
        const resolved = await api.resolveWrite(activeKey, operation).catch(() => null);
        if (resolved && resolved.status === "cancelled") {
          await pendingWrites.complete(scope, operation, activeKey).catch(() => { });
          if (alive.current) setAttempted(false);
        }
      }
      if (alive.current) setError((cause as Error).message);
    } finally { running.current = false; if (alive.current) setBusy(false); }
  }
  return <SafeAreaView edges={["left", "right", "bottom"]} style={{ flex: 1, backgroundColor: theme.background }}><KeyboardFormScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 14, maxWidth: 760, width: "100%", alignSelf: "center" }}>
    <Card style={{ gap: 10 }}><Text style={{ color: theme.text, fontSize: 18, fontWeight: "800" }}>{context.code} · {context.customer_name}</Text><View style={{ gap: 2 }}><KeyValueRow label="Cơ sở" value={context.store_name} /><KeyValueRow label="Công nợ nhắc" value={money(context.amount)} emphasize valueColor={theme.danger} /><KeyValueRow label="Số Zalo" value={context.phone} selectable emphasize /></View><Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>Số điện thoại lấy từ hồ sơ khách của hợp đồng. Cập nhật hồ sơ khách nếu cần đổi số. Hợp đồng thuê sở hữu chỉ nhắc khoản đã đến hạn.</Text></Card>
    <FormField label="Nội dung nhắc nợ Zalo" value={content} onChangeText={setMessage} multiline maxLength={4000} editable={!busy && !attempted} />
    {!attempted && <Button size="sm" secondary label="Dùng nội dung nhắc nợ mẫu" onPress={() => setMessage(context.message)} />}
    <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>Bấm gửi sẽ chuyển nội dung tới hệ thống gửi Zalo. “Webhook đã tiếp nhận” chưa xác nhận khách đã nhận hoặc đọc tin.</Text>
    {!!error && <InlineError message={error} />}
    {!attempted && <Button label="Rà soát và gửi Zalo" loading={busy} disabled={!content.trim() || content.trim().length > 4000} onPress={() => setConfirm(true)} />}
    {attempted && !busy && <Button label="Mở Tài khoản để đối chiếu nhắc nợ" onPress={() => router.push("/(tabs)/account")} />}
    {confirm && <ConfirmEdit title="Gửi nhắc nợ qua Zalo?" message={`${context.code} · ${context.phone} · ${money(context.amount)}\n\n${content}`} confirmLabel="Xác nhận gửi Zalo" onCancel={() => setConfirm(false)} onConfirm={() => { void send(); }} />}
  </KeyboardFormScrollView></SafeAreaView>;
}
export default function Route() {
  const { id } = useLocalSearchParams<{ id: string }>(), { api, session } = useSession(); if (!api || !session || !/^[1-9]\d{0,14}$/.test(id)) return <StateView title="Không mở được hợp đồng nhắc nợ" />;
  return <Editor key={`${id}:${api.origin}:${session.token}:${session.user.storeId}:${session.user.allStores}:${session.user.permissions.join(",")}`} id={id} />;
}
