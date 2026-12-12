import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { uuid } from "expo";
import { Text, View } from "react-native";
import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import { CASHBOOK_DELETE_OPERATION, CASHBOOK_DELETE_BATCH_SIZE, type VoucherDeleteRow } from "../../../shared/mobile-cashbook-delete";
import { pendingWrites } from "@/lib/pending-writes";
import { releasePendingOnRejection } from "@/lib/write-error";
import { useSession } from "@/providers/session";
import { money, useTheme } from "@/theme";
import { Button, Card, InlineError } from "./ui";
import { FormField } from "./form-fields";
import { EditorSheet } from "./editor-sheet";
type ReviewRow = VoucherDeleteRow & { store?: string };
type Plan = { nonce: number; type: "income" | "expense"; filters: string; rows: ReviewRow[] | null; storeLabel: string; period: string };
function DeleteReview({ plan, onClose, onDeleted }: { plan: Plan; onClose: () => void; onDeleted: () => void }) {
  const { api, session } = useSession(), theme = useTheme(), cache = useQueryClient();
  const [busy, setBusy] = useState(false), [pending, setPending] = useState(false), [error, setError] = useState(""), [done, setDone] = useState(0), [complete, setComplete] = useState(false), [confirm, setConfirm] = useState("");
  const running = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [page, setPage] = useState(0);
  const selection = useQuery({ queryKey: ["cashbook-delete-selection", session!.user.id, plan.filters, plan.type, plan.nonce], queryFn: ({ signal }) => api!.cashbookDeleteSelection(new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(plan.filters)), type: plan.type }).toString(), signal), enabled: plan.rows === null, gcTime: 0, retry: false });
  const rows: ReviewRow[] = plan.rows ?? selection.data?.rows ?? [];
  const loading = plan.rows === null && selection.isPending, failed = plan.rows === null && selection.isError;
  const totals = new Map<string, number>();
  for (const row of rows) {
    const name = row.store || plan.storeLabel;
    totals.set(name, (totals.get(name) || 0) + row.amount);
  }
  const offset = page * 10;
  const amount = rows.reduce((sum, row) => sum + row.amount, 0), ready = rows.length > 0 && Number.isFinite(amount) && !loading && !failed;
  async function remove() {
    if (!api || !session || running.current || pending || !ready || complete || plan.rows === null && confirm.trim().toUpperCase() !== "XOA") return;
    running.current = true; setBusy(true); setError("");
    const scope = { origin: api.origin, userId: session.user.id, storeId: session.user.allStores ? null : session.user.storeId, allStores: session.user.allStores };
    let activeKey: string | null = null;
    try {
      for (let index = 0; index < rows.length; index += CASHBOOK_DELETE_BATCH_SIZE) {
        if (!alive.current) return;
        const ids = rows.slice(index, index + CASHBOOK_DELETE_BATCH_SIZE).map(row => Number(row.id));
        const intent = await pendingWrites.reserveExclusive(scope, CASHBOOK_DELETE_OPERATION, [CASHBOOK_DELETE_OPERATION], () => uuid.v4().toLowerCase());
        if (!alive.current) return;
        setPending(true);
        if (!intent.created) throw Error("Còn đợt xóa phiếu chưa rõ kết quả. Mở Tài khoản để đối chiếu mã gốc trước khi tiếp tục.");
        activeKey = intent.key;
        await api.deleteCashbookVouchers(ids, intent.key);
        if (!alive.current) return;
        const proof = await api.cashbookDeletion(intent.key);
        if (!alive.current) return;
        if (proof.deletedCount !== ids.length) throw Error("Số phiếu xác nhận chưa khớp. Giữ mã gốc để đối chiếu.");
        // The one confirmation authorizes this frozen list. Each batch's own
        // committed receipt is read before clearing its exact UUID or proceeding.
        await pendingWrites.complete(scope, CASHBOOK_DELETE_OPERATION, intent.key);
        activeKey = null;
        if (!alive.current) return;
        setPending(false); setDone(index + ids.length);
        for (const queryKey of [["cashbook"], ["cashbook-accounts"], ["cashbook-account"], ["cashbook-account-transactions"], ["finance"], ["catalogue"], ["record"]]) void cache.invalidateQueries({ queryKey });
      }
      if (alive.current) { setComplete(true); }
    } catch (cause) {
      if (activeKey && await releasePendingOnRejection(scope, CASHBOOK_DELETE_OPERATION, activeKey, cause)) {
        if (alive.current) setPending(false);
      }
      if (alive.current) setError((cause as Error).message);
    }
    finally { running.current = false; if (alive.current) setBusy(false); }
  }
  return <EditorSheet title={complete ? "Kết quả xóa phiếu" : "Rà soát xóa phiếu sổ quỹ"} onClose={() => { if (!busy) { if (complete) onDeleted(); onClose(); } }}>
    <KeyboardFormScrollView inModal keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, paddingBottom: 40, gap: 16 }}>
      <Card style={{ gap: 12 }}>
        <Text accessibilityRole="header" style={{ color: complete ? theme.success : theme.text, fontSize: 22, fontWeight: "800" }}>{complete ? `Đã xác nhận xóa ${done} phiếu` : loading ? "Đang lấy toàn bộ phiếu theo bộ lọc" : `${rows.length} phiếu trong danh sách xóa`}</Text>
        <Text style={{ color: theme.text, lineHeight: 23 }}>{plan.type === "income" ? "Phiếu thu" : "Phiếu chi"} · {plan.storeLabel} · {plan.period}</Text>
        <Text style={{ color: theme.text, lineHeight: 23 }}>Tổng số tiền trên phiếu: {ready ? money(amount) : "—"}</Text>
        {totals.size > 1 && [...totals].map(([name, total]) => <Text key={name} style={{ color: theme.text }}>{name} · {money(total)}</Text>)}
        <Text style={{ color: theme.muted, lineHeight: 23 }}>{plan.rows === null ? "Toàn bộ phiếu theo bộ lọc lúc mở xác nhận, kể cả các trang chưa xem." : "Các phiếu đã chọn trong cùng bộ lọc."}</Text>
        {!complete && <Text style={{ color: theme.danger, lineHeight: 23 }}>Xóa vĩnh viễn phiếu. Khoản đã thu, tổng tiền hợp đồng hoặc tiền pin liên quan sẽ được điều chỉnh tương ứng.</Text>}
        {!complete && <Text style={{ color: theme.muted, lineHeight: 23 }}>Mỗi đợt tối đa 500 phiếu. Chỉ chuyển sang đợt tiếp theo sau khi đọc được xác nhận của đợt trước.</Text>}
        {rows.slice(offset, offset + 10).map(row => (
          <Text key={row.id} selectable style={{ color: theme.text }}>#{row.id} · {row.store || plan.storeLabel} · {money(row.amount)}</Text>
        ))}
        {rows.length > 10 && <View style={{ gap: 8 }}>
          <Text style={{ color: theme.muted }}>Trang {page + 1}/{Math.ceil(rows.length / 10)}</Text>
          <Button size="sm" secondary label="Trang trước" disabled={!page} onPress={() => setPage(page - 1)} />
          <Button size="sm" secondary label="Trang tiếp" disabled={offset + 10 >= rows.length} onPress={() => setPage(page + 1)} />
        </View>}
      </Card>
      {(busy || done > 0) && <Text accessibilityLiveRegion="polite" style={{ color: theme.text, fontWeight: "700" }}>Đã đối chiếu {done}/{rows.length} phiếu{busy ? " · Đang xử lý…" : ""}</Text>}
      {failed && <InlineError message={selection.error.message} />}
      {failed && <Button secondary label="Tải lại danh sách phiếu cần xóa" onPress={() => { void selection.refetch(); }} />}
      {!!error && <InlineError message={error} />}
      {pending && !busy && <>
        <Text style={{ color: theme.muted, lineHeight: 23 }}>Đợt vừa gửi chưa được đối chiếu xong. Không gửi lại hoặc tạo mã mới. Các đợt trước đã xác nhận vẫn được giữ; sau đối chiếu có thể lọc lại các phiếu còn lại.</Text>
        <Button secondary label="Mở Tài khoản để đối chiếu xóa phiếu" onPress={() => { onClose(); router.push("/(tabs)/account"); }} />
      </>}
      {!complete && !pending && plan.rows === null && <FormField label="Gõ XOA để xác nhận xóa toàn bộ danh sách" value={confirm} onChangeText={setConfirm} editable={!busy} autoCapitalize="characters" autoCorrect={false} maxLength={8} />}
      {!complete && <Button label={`Xóa ${rows.length} phiếu đã rà soát`} loading={busy} disabled={!ready || pending || plan.rows === null && confirm.trim().toUpperCase() !== "XOA"} onPress={() => { void remove(); }} />}
      <Button secondary label={complete ? "Đóng kết quả xóa phiếu" : "Đóng rà soát xóa phiếu"} disabled={busy} onPress={() => { if (complete) onDeleted(); onClose(); }} />
    </KeyboardFormScrollView>
  </EditorSheet>;
}
export function CashbookDeleteActions({ selected, filters, type, storeLabel, period, disabled, onDeleted }: { selected: ReviewRow[]; storeLabel: string; period: string; filters: string; type: "income" | "expense"; disabled: boolean; onDeleted: () => void }) {
  const { session } = useSession();
  const [plan, setPlan] = useState<Plan | null>(null), sequence = useRef(0);
  if (!session!.user.permissions.includes("settings.write")) return null;
  return <View style={{ gap: 12 }}>
    <Button secondary label={`Xóa phiếu đã chọn (${selected.length})`} disabled={disabled || !selected.length} onPress={() => setPlan({ nonce: ++sequence.current, rows: [...selected], filters, type, storeLabel, period })} />
    <Button secondary label={`Xóa hết ${type === "income" ? "phiếu thu" : "phiếu chi"} theo bộ lọc`} disabled={disabled} onPress={() => setPlan({ nonce: ++sequence.current, rows: null, filters, type, storeLabel, period })} />
    {plan && <DeleteReview key={plan.nonce} plan={plan} onClose={() => setPlan(null)} onDeleted={onDeleted} />}
  </View>;
}
