import { SafeAreaView } from 'react-native-safe-area-context';
import { useEffect, useRef, useState } from "react";
import { router, usePreventRemove } from "expo-router";
import { uuid } from "expo";
import { Text, View } from "react-native";
import { AUDIT_FIELDS, emptyAuditInput, parseAuditInput, auditComparisons, validateAuditConfirmation, type AuditInput, type ShiftMedia, type ShiftReport, type ShiftSnapshot } from "../../../shared/mobile-shift-reports";
import { useSession } from "@/providers/session";
import { haptics } from "@/lib/haptics";
import { toast } from "@/components/toast";
import { pendingWrites } from "@/lib/pending-writes";
import { requireShiftPhotosSaved } from '@/lib/shift-photo-work';
import { isDefiniteClientRejection } from '@/lib/write-error';
import { useQueryClient } from '@tanstack/react-query';
import { dateTime, useTheme } from "@/theme";
import { FormField } from "./form-fields";
import { ShiftNumberField } from "./shift-number-field";
import { Button, Card, InlineError, KeyValueRow, SegmentedBar, StatusBadge } from "./ui";
import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import { ConfirmEdit } from "./editor-sheet";
import { ShiftAuditExport } from './shift-audit-export';
import { ShiftGpsAlerts } from './shift-gps-alerts';
import { ShiftTelegramStatus } from './shift-telegram-status';
import { ShiftInlineEvidence, disposePendingShiftMedia, uploadPendingShiftMediaItem, type PendingShiftMediaItem } from './shift-inline-evidence';
import { SHIFT_PHOTOS } from "../../../shared/mobile-shift-reports";
import { MOBILE_SHIFT_VIDEO_SECONDS } from "../../../shared/mobile-video";
type AuditSavePlan = { status: "draft" | "confirmed"; key: string; auditRevision: number; reportRevision: number; fingerprint: string; input: AuditInput };
export function ShiftAuditEditor({ report, snapshot, refreshingSnapshot = false, onRefresh, onReportChanged }: { report: ShiftReport; snapshot: ShiftSnapshot; refreshingSnapshot?: boolean; onRefresh: () => void; onReportChanged?: () => void }) {
  const { api, session } = useSession(), theme = useTheme(), cache = useQueryClient(), [input, setInput] = useState<AuditInput>(() => report.audit?.input || emptyAuditInput()), [part, setPart] = useState("counts"), [busy, setBusy] = useState(false), [pending, setPending] = useState(false), [error, setError] = useState(""), [confirm, setConfirm] = useState<"draft" | "confirmed" | null>(null), [deletingMedia, setDeletingMedia] = useState<ShiftMedia | null>(null), [exit, setExit] = useState<(() => void) | null>(null), [leaving, setLeaving] = useState(false);
  const [pendingMedia, setPendingMedia] = useState<PendingShiftMediaItem[]>([]);
  const [invalidVideoIds, setInvalidVideoIds] = useState<Record<string, boolean>>({});
  const [latestMedia, setLatestMedia] = useState<{ revision: number; media: ShiftMedia[] } | null>(null);
  const currentMedia = latestMedia && latestMedia.revision >= report.revision ? latestMedia : { revision: report.revision, media: report.media || [] };
  const { revision: liveRevision, media: liveMedia } = currentMedia;
  const pendingMediaRef = useRef<PendingShiftMediaItem[]>([]);
  const pendingPlanRef = useRef<AuditSavePlan | null>(null);
  useEffect(() => { pendingMediaRef.current = pendingMedia; }, [pendingMedia]);
  const [baseline] = useState(() => JSON.stringify(input)); const alive = useRef(true), running = useRef(false); useEffect(() => { alive.current = true; return () => { alive.current = false; disposePendingShiftMedia(pendingMediaRef.current); }; }, []);
  const prevent = usePreventRemove(!leaving && (busy || pending || baseline !== JSON.stringify(input) || pendingMedia.length > 0), ({ repeat }) => { if (!busy) setExit(() => repeat); });
  const readonly = !session!.user.permissions.includes("shift.review") || report.audit?.status === "confirmed", comparisons = auditComparisons(report.payload, input, snapshot);
  const update = (next: AuditInput) => setInput(next), format = (v: number | null, currency = false) => v === null ? "Chưa có" : Number.isNaN(v) ? "Chưa hợp lệ" : `${v.toLocaleString("vi-VN")}${currency ? " đ" : ""}`;
  function findInvalidVideo() {
    return pendingMediaRef.current.find(
      (item) =>
        item.kind === "video" &&
        (invalidVideoIds[item.id] ||
          (typeof item.video?.duration === "number" && item.video.duration > MOBILE_SHIFT_VIDEO_SECONDS)),
    );
  }
  function review(status: "draft" | "confirmed") {
    const badVideo = findInvalidVideo();
    if (badVideo) {
      setError(`Video minh chứng “${badVideo.filename}” vượt quá ${MOBILE_SHIFT_VIDEO_SECONDS} giây hoặc không hợp lệ. Vui lòng bỏ video đó trước khi lưu.`);
      return;
    }
    try { const parsed = parseAuditInput(input); if (status === "confirmed") validateAuditConfirmation(report.payload, parsed, snapshot); setError(""); setConfirm(status); } catch (cause) { setError((cause as Error).message); }
  }
  async function handleDeleteSavedMedia(file: ShiftMedia) {
    if (!api || !session || running.current || readonly) return;
    running.current = true; setBusy(true); setDeletingMedia(null); setError("");
    try {
      const saved = await api.deleteShiftMedia(report.id, file.id, file.stage, file.category, liveRevision, uuid.v4().toLowerCase());
      if (!alive.current) return;
      setLatestMedia({ revision: saved.revision, media: liveMedia.filter(m => m.id !== file.id) });
      onReportChanged?.();
    } catch (cause) {
      if (alive.current) setError((cause as Error).message || "Chưa xóa được minh chứng.");
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function save(retryExisting = false, directStatus?: 'draft' | 'confirmed') {
    if (!api || !session || running.current || (!confirm && !directStatus && !retryExisting) || readonly) return;
    const badVideo = findInvalidVideo();
    if (badVideo) {
      setConfirm(null);
      setError(`Video minh chứng “${badVideo.filename}” vượt quá ${MOBILE_SHIFT_VIDEO_SECONDS} giây hoặc không hợp lệ. Vui lòng bỏ video đó trước khi lưu.`);
      return;
    }
    running.current = true; setBusy(true); setError(""); const status = retryExisting && pendingPlanRef.current ? pendingPlanRef.current.status : (directStatus ?? confirm!); setConfirm(null);
    const operation = `shift.audit:${report.id}`, scope = { origin: api.origin, userId: session.user.id, storeId: session.user.allStores ? null : session.user.storeId, allStores: session.user.allStores };
    let reservedKey: string | undefined;
    let uploadedAny = false;
    try {
      if (status === 'confirmed') await requireShiftPhotosSaved(scope, report.id, 'audit');
      let rev = liveRevision;
      let media = liveMedia;
      for (const item of [...pendingMediaRef.current]) {
        const uploaded = await uploadPendingShiftMediaItem({ api, actorId: session.user.id, reportId: report.id, revision: rev, stage: 'audit', item });
        rev = uploaded.revision;
        uploadedAny = true;
        item.photo?.dispose(); item.video?.dispose();
        if (!alive.current) return;
        media = [...media.filter(row => row.id !== uploaded.media.id), uploaded.media];
        setLatestMedia({ revision: rev, media });
        setPendingMedia(prev => prev.filter(r => r.id !== item.id));
      }
      if (!pendingPlanRef.current) {
        const intent = await pendingWrites.reserveExclusive(scope, operation, [operation, `shift.update:${report.id}`, `shift.media:${report.id}`], () => uuid.v4().toLowerCase());
        if (!alive.current) return;
        if (!intent.created) throw Error("Còn thao tác báo cáo ca chưa đối chiếu. Mở Tài khoản để kiểm tra mã gốc.");
        pendingPlanRef.current = { status, key: intent.key, auditRevision: report.audit?.revision || 0, reportRevision: rev, fingerprint: snapshot.fingerprint, input: parseAuditInput(input) };
      }
      const plan = pendingPlanRef.current;
      reservedKey = plan.key;
      setPending(true);
      await api.saveShiftAudit(String(report.id), { input: plan.input, status: plan.status, revision: plan.auditRevision, report_revision: plan.reportRevision, fingerprint: plan.fingerprint }, plan.key);
      await pendingWrites.complete(scope, operation, plan.key).catch(() => { });
      pendingPlanRef.current = null;
      if (!alive.current) return;
      setPending(false);
      void cache.invalidateQueries({ queryKey: ['shifts'] });
      void cache.invalidateQueries({ queryKey: ['shift'] });
      onReportChanged?.();
      haptics.success();
      toast.success(plan.status === "confirmed" ? "Đã xác nhận đối soát KTNB." : "Đã lưu nháp đối soát KTNB.");
      setLeaving(true); prevent();
      router.replace({ pathname: "/shift/[id]", params: { id: String(report.id) } });
    } catch (cause) {
      if (reservedKey && isDefiniteClientRejection(cause)) {
        await pendingWrites.complete(scope, operation, reservedKey).catch(() => { });
        pendingPlanRef.current = null;
        if (alive.current) setPending(false);
      }
      if (alive.current) setError((cause as Error).message);
    } finally {
      if (uploadedAny) onReportChanged?.();
      running.current = false; if (alive.current) setBusy(false);
    }
  }
  return <SafeAreaView edges={['bottom', 'left', 'right']} style={{ flex: 1, backgroundColor: theme.background }}><KeyboardFormScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 12, maxWidth: 760, width: "100%", alignSelf: "center" }}>
    <View style={{ gap: 2 }}>
      <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: "800" }}>KTNB đối soát · {report.store_name}</Text>
      <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>{report.payload.date.split("-").reverse().join("/")} · Số PGD đã chốt giữ nguyên. Nhập số sổ và KTNB độc lập.</Text>
    </View>
    <ShiftGpsAlerts alerts={report.gps_alerts} />
    {report.audit && <Card style={{ gap: 6, padding: 13 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <Text style={{ color: theme.text, fontSize: 15, fontWeight: "800", flex: 1 }}>Trạng thái đối soát</Text>
        <StatusBadge status={report.audit.status === "confirmed" ? (report.audit.result === "matched" ? "completed" : "warning") : "draft"} label={report.audit.status === "confirmed" ? `Đã xác nhận · ${report.audit.result === "matched" ? "Khớp" : "Có chênh lệch"}` : "Nháp KTNB"} />
      </View>
      <KeyValueRow label="Người đối soát" value={report.audit.reviewer_name} />
      {!!report.audit.confirmed_at && <KeyValueRow label="Xác nhận lúc" value={dateTime(report.audit.confirmed_at)} />}
    </Card>}
    {report.audit?.status === "confirmed" && <ShiftTelegramStatus id={String(report.id)} stage="audit" />}
    <ShiftAuditExport key={`${report.id}:${report.audit?.revision || 0}`} report={report} liveInput={input} liveSnapshot={snapshot} disabled={busy || pending} />
    <SegmentedBar value={part} options={[{ value: "counts", label: "Số lượng & Tiền" }, { value: "external", label: "Xe ngoài / ĐC" }, { value: "notes", label: "Giải trình" }, { value: "evidence", label: "Minh chứng" }]} onChange={setPart} disabled={busy} />
    {part === "counts" && comparisons.map(row => <Card key={row.key} style={{ gap: 10, padding: 14 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <Text style={{ color: theme.text, fontSize: 16, fontWeight: "800", flex: 1 }}>{row.label}</Text>
        <StatusBadge status={row.unavailable ? "warning" : row.missing ? "pending" : row.different ? "danger" : "completed"} label={row.unavailable ? "Thiếu nguồn app" : row.missing ? "Chưa đủ số liệu" : row.different ? "Có chênh lệch" : "Khớp"} />
      </View>
      <KeyValueRow label="Số PGD / Số App" value={`${format(row.pgd, row.currency)} / ${format(row.app, row.currency)}`} />
      {row.key === "assets_total" && <KeyValueRow label="Số Sổ / Số KTNB" value={`${format(row.book, row.currency)} / ${format(row.actual, row.currency)}`} emphasize />}
      {row.key !== "assets_total" && <><ShiftNumberField label={`Sổ · ${row.label}`} value={input.book[row.key]} nullable signed={['personal', 'company', 'revenue_day', 'revenue_month'].includes(row.key)} disabled={readonly || busy || pending} onChange={v => update({ ...input, book: { ...input.book, [row.key]: v } })} /><ShiftNumberField label={`KTNB · ${row.label}`} value={input.actual[row.key]} nullable signed={['personal', 'company', 'revenue_day', 'revenue_month'].includes(row.key)} disabled={readonly || busy || pending} onChange={v => update({ ...input, actual: { ...input.actual, [row.key]: v } })} /></>}
      <KeyValueRow label="Chênh lệch (KTNB − PGD / Sổ / App)" value={`${format(row.delta_pgd, row.currency)} / ${format(row.delta, row.currency)} / ${format(row.delta_app, row.currency)}`} valueColor={row.different ? theme.danger : theme.muted} emphasize={row.different} />
      {(row.different || row.unavailable || input.explanations[row.key]) && <FormField label={`Giải trình · ${row.label}`} value={input.explanations[row.key] || ""} editable={!readonly && !busy && !pending} multiline maxLength={3000} onChangeText={v => update({ ...input, explanations: { ...input.explanations, [row.key]: v } })} />}
    </Card>)}
    {part === "external" && <><Card style={{ gap: 12, padding: 14 }}><Text style={{ color: theme.text, fontSize: 16, fontWeight: "800" }}>Xe giữ bên ngoài</Text>{input.external.map((r, index) => <View key={index} style={{ gap: 10 }}><FormField label={`Biển số KTNB bên ngoài ${index + 1}`} value={r.plate} editable={!readonly && !busy && !pending} maxLength={30} onChangeText={v => update({ ...input, external: input.external.map((x, i) => i === index ? { ...x, plate: v } : x) })} /><FormField label={`Lý do KTNB bên ngoài ${index + 1}`} value={r.reason} editable={!readonly && !busy && !pending} maxLength={500} onChangeText={v => update({ ...input, external: input.external.map((x, i) => i === index ? { ...x, reason: v } : x) })} /><Button size="sm" secondary danger label={`Bỏ xe KTNB bên ngoài ${index + 1}`} disabled={readonly || busy || pending} onPress={() => update({ ...input, external: input.external.filter((_, i) => i !== index) })} /></View>)}<Button size="sm" secondary label="Thêm xe KTNB giữ bên ngoài" disabled={readonly || busy || pending || input.external.length >= 100} onPress={() => update({ ...input, external: [...input.external, { plate: "", reason: "" }] })} /></Card>
      <Card style={{ gap: 12, padding: 14 }}><Text style={{ color: theme.text, fontSize: 16, fontWeight: "800" }}>Điều chuyển KTNB ghi nhận</Text>{snapshot.transfers.length === 0 && input.transfers.length === 0 && <Text style={{ color: theme.muted, fontSize: 13.5 }}>Không có lượt điều chuyển xe nào trong ngày.</Text>}{snapshot.transfers.map((t, i) => <KeyValueRow key={i} label={`App · ${t.plate}`} value={`${t.from} → ${t.to}`} />)}{input.transfers.map((r, index) => <View key={index} style={{ gap: 10 }}>{([['plate', 'Biển số'], ['from', 'Nơi đi'], ['to', 'Nơi đến']] as const).map(([key, label]) => <FormField key={key} label={`${label} KTNB điều chuyển ${index + 1}`} value={r[key]} editable={!readonly && !busy && !pending} maxLength={key === "plate" ? 30 : 191} onChangeText={v => update({ ...input, transfers: input.transfers.map((x, i) => i === index ? { ...x, [key]: v } : x) })} />)}<Button size="sm" secondary danger label={`Bỏ điều chuyển KTNB ${index + 1}`} disabled={readonly || busy || pending} onPress={() => update({ ...input, transfers: input.transfers.filter((_, i) => i !== index) })} /></View>)}<Button size="sm" secondary label="Thêm điều chuyển KTNB" disabled={readonly || busy || pending || input.transfers.length >= 100} onPress={() => update({ ...input, transfers: [...input.transfers, { plate: "", from: "", to: "" }] })} /></Card></>}
    {part === "notes" && <Card style={{ gap: 12, padding: 14 }}>{[...AUDIT_FIELDS.map(([key, label]) => ({ key, label })), { key: "assets_total", label: "Tổng tài sản xe" }, { key: "transfers", label: "Điều chuyển" }].map(({ key, label }) => <FormField key={key} label={`Giải trình ${label}`} value={input.explanations[key as keyof AuditInput['explanations']] || ""} editable={!readonly && !busy && !pending} multiline maxLength={3000} onChangeText={v => update({ ...input, explanations: { ...input.explanations, [key]: v } })} />)}<FormField label="Kết luận và ghi chú KTNB" value={input.notes} editable={!readonly && !busy && !pending} maxLength={5000} multiline onChangeText={v => update({ ...input, notes: v })} /></Card>}
    {part === "evidence" && <View style={{ gap: 14 }}>
      <ShiftInlineEvidence
        slots={SHIFT_PHOTOS.map(([k]) => k) as readonly ('vehicles' | 'batteries' | 'cash' | 'personal' | 'company' | 'door')[]}
        reportId={report.id}
        reportRevision={liveRevision}
        stage="audit"
        savedMedia={liveMedia}
        pendingItems={pendingMedia}
        readonly={readonly}
        disabled={busy || pending}
        onAddItem={item => setPendingMedia(prev => [...prev, item])}
        onRemovePending={id => {
          setInvalidVideoIds(prev => { if (!prev[id]) return prev; const next = { ...prev }; delete next[id]; return next; });
          setPendingMedia(prev => { const target = prev.find(r => r.id === id); target?.photo?.dispose(); target?.video?.dispose(); return prev.filter(r => r.id !== id); });
        }}
        onDeleteSaved={readonly ? undefined : (file) => setDeletingMedia(file)}
        onVideoInvalidChange={(itemId, invalid) => {
          setInvalidVideoIds(prev => {
            if (Boolean(prev[itemId]) === invalid) return prev;
            const next = { ...prev };
            if (invalid) next[itemId] = true;
            else delete next[itemId];
            return next;
          });
        }}
      />
    </View>}
    <Card style={{ gap: 6, padding: 13 }}>
      <KeyValueRow label="Thời điểm đọc số App" value={dateTime(snapshot.captured_at)} />
      {snapshot.revenue && <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 19 }}>Doanh thu thuê xe ngày trên App = Thuê ({format(snapshot.revenue.rental, true)}) + Gia hạn ({format(snapshot.revenue.renewal, true)}) + Phạt trễ ({format(snapshot.revenue.late, true)}) − Hoàn sớm ({format(snapshot.revenue.early, true)}) = {format(snapshot.revenue.revenue, true)}.</Text>}
      <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>{snapshot.inventory_note}</Text>
      <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>{snapshot.accounts_note}</Text>
      <KeyValueRow label="Phiếu chưa phân loại" value={String(snapshot.unclassified_count ?? "Chưa có nguồn")} />
    </Card>
    {!readonly && <><Button size="sm" secondary label="Lấy lại số liệu app cho KTNB" loading={refreshingSnapshot} disabled={busy || pending} onPress={onRefresh} /><View style={{ flexDirection: "row", gap: 8 }}><Button equalWidth secondary label="Lưu nháp KTNB" loading={busy} disabled={pending} onPress={() => { setError(""); void save(false, "draft"); }} /><Button equalWidth label="Xác nhận đối soát KTNB" loading={busy} disabled={pending} onPress={() => review("confirmed")} /></View></>}
    {!!error && <InlineError message={error} />}
    {pending && !busy && <View style={{ gap: 8 }}>
      <Button label="Thử lại lưu KTNB" onPress={() => { if (pendingPlanRef.current) void save(true); }} />
      <Button secondary label="Mở Tài khoản đối chiếu KTNB" onPress={() => { setLeaving(true); prevent(); router.push("/(tabs)/account"); }} />
    </View>}
    {deletingMedia && <ConfirmEdit title="Xóa minh chứng KTNB?" message={`Xóa tệp “${deletingMedia.filename}”?`} confirmLabel="Xóa minh chứng" onCancel={() => setDeletingMedia(null)} onConfirm={() => { void handleDeleteSavedMedia(deletingMedia); }} />}
    {confirm && <ConfirmEdit title={confirm === "confirmed" ? "Xác nhận đối soát KTNB?" : "Lưu nháp KTNB?"} message="Số liệu PGD đã chốt giữ nguyên. Máy chủ kiểm lại phiên bản báo cáo, bản đối soát và dấu vân tay số liệu app trước khi ghi. Sau xác nhận, đối soát và minh chứng KTNB được khóa." confirmLabel={confirm === "confirmed" ? "Xác nhận đối soát KTNB" : "Xác nhận lưu nháp KTNB"} onCancel={() => setConfirm(null)} onConfirm={() => { void save(); }} />}
    {exit && <ConfirmEdit title="Rời biểu mẫu KTNB?" message="Giữ các mã chưa rõ kết quả trong Tài khoản; thay đổi biểu mẫu chưa lưu sẽ bị bỏ." confirmLabel="Rời đối soát KTNB" onCancel={() => setExit(null)} onConfirm={() => { const repeat = exit; setExit(null); setLeaving(true); prevent(); repeat(); }} />}
  </KeyboardFormScrollView></SafeAreaView>;
}
