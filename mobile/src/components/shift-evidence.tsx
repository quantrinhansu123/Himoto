import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { uuid } from "expo";
import { OWNERSHIP_BALANCE_LABELS } from "../../../shared/ownership-report";
import { SHIFT_PHOTOS, type ShiftMedia, type ShiftReport } from "../../../shared/mobile-shift-reports";
import { MOBILE_SHIFT_VIDEO_SECONDS } from "../../../shared/mobile-video";
import { useSession } from "@/providers/session";
import { haptics } from "@/lib/haptics";
import { useTheme } from "@/theme";
import { Button, Chip, InfoBanner, InlineError, SegmentedBar } from "./ui";
import { ConfirmEdit } from "./editor-sheet";
import {
  ShiftInlineEvidence,
  disposePendingShiftMedia,
  uploadPendingShiftMediaItem,
  type PendingShiftMediaItem,
  type ShiftEvidenceSlot,
} from "./shift-inline-evidence";
import { ShiftTelegramStatus } from "./shift-telegram-status";
import { toast } from "./toast";

export function ShiftEvidence({
  report,
  initialCategory,
  initialStage = "pgd",
  onChanged,
}: {
  report: ShiftReport;
  initialCategory?: ShiftEvidenceSlot;
  initialStage?: "pgd" | "audit";
  onChanged: () => void;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const [stage, setStage] = useState<"pgd" | "audit">(initialStage);
  const ownership = report.payload.ownership_compact === true;
  const [category, setCategory] = useState<ShiftEvidenceSlot>(() => {
    if (initialCategory) return initialCategory;
    if (!ownership) return "vehicles";
    const hasImage = (slot: ShiftEvidenceSlot) => report.legacy_photos?.includes(slot) ||
      report.media?.some(m => m.stage === "pgd" && m.category === slot);
    return !hasImage("personal") && hasImage("company") ? "company" : "personal";
  });
  const [working, setWorking] = useState(false);
  const [pickingPhoto, setPickingPhoto] = useState(false);
  const busy = working || pickingPhoto;
  const [statusText, setStatusText] = useState("");
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState<ShiftMedia | null>(null);
  const [pendingItems, setPendingItems] = useState<PendingShiftMediaItem[]>([]);
  const [invalidVideoIds, setInvalidVideoIds] = useState<Record<string, boolean>>({});
  const [liveState, setLiveState] = useState<{ revision: number; media: ShiftMedia[] } | null>(null);

  const alive = useRef(true);
  const running = useRef(false);
  const pendingRef = useRef<PendingShiftMediaItem[]>([]);
  const onChangedRef = useRef(onChanged);

  useEffect(() => {
    pendingRef.current = pendingItems;
  }, [pendingItems]);

  useEffect(() => {
    onChangedRef.current = onChanged;
  }, [onChanged]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      disposePendingShiftMedia(pendingRef.current);
    };
  }, []);

  const currentMedia =
    liveState && liveState.revision >= report.revision
      ? liveState
      : { revision: report.revision, media: report.media || [] };

  const writable =
    stage === "pgd"
      ? report.status === "draft" &&
        (session!.user.allStores || session!.user.storeId === report.payload.store_id) &&
        session!.user.permissions.some((p) => p === "contracts.draft" || p === "finance.write")
      : report.status === "submitted" &&
        report.audit?.status !== "confirmed" &&
        session!.user.permissions.includes("shift.review");

  async function uploadItems(itemsToUpload: PendingShiftMediaItem[], targetStage: "pgd" | "audit") {
    if (!api || !session || running.current || itemsToUpload.length === 0) return;
    const badVideo = itemsToUpload.find(
      (item) =>
        item.kind === "video" &&
        (invalidVideoIds[item.id] ||
          (typeof item.video?.duration === "number" && item.video.duration > MOBILE_SHIFT_VIDEO_SECONDS)),
    );
    if (badVideo) {
      setError(
        `Video minh chứng “${badVideo.filename}” vượt quá ${MOBILE_SHIFT_VIDEO_SECONDS} giây hoặc không hợp lệ. Vui lòng bỏ video đó và quay lại.`,
      );
      return;
    }

    running.current = true;
    setWorking(true);
    setError("");
    let uploadedCount = 0;
    try {
      const latest = await api.shift(String(report.id));
      if (!alive.current) return;
      let rev = latest.revision;
      let mediaList = latest.media || [];
      setLiveState({ revision: rev, media: mediaList });

      for (let idx = 0; idx < itemsToUpload.length; idx++) {
        const item = itemsToUpload[idx];
        const prefix = itemsToUpload.length > 1 ? `Tệp ${idx + 1}/${itemsToUpload.length}: ` : "";
        setStatusText(`${prefix}Đang tải minh chứng…`);
        const uploaded = await uploadPendingShiftMediaItem({
          api,
          actorId: session.user.id,
          reportId: report.id,
          revision: rev,
          stage: targetStage,
          item,
          onProgress: (msg) => {
            if (alive.current) setStatusText(`${prefix}${msg}`);
          },
        });
        rev = uploaded.revision;
        uploadedCount += 1;
        item.photo?.dispose();
        item.video?.dispose();
        if (!alive.current) return;
        mediaList = [...mediaList.filter((m) => m.id !== uploaded.media.id), uploaded.media];
        setLiveState({ revision: rev, media: mediaList });
        setPendingItems((prev) => prev.filter((row) => row.id !== item.id));
      }
      if (alive.current && uploadedCount > 0) {
        haptics.success();
        toast.success(
          uploadedCount === 1 ? "Đã lưu minh chứng vào báo cáo ca." : `Đã lưu ${uploadedCount} minh chứng vào báo cáo ca.`,
        );
        onChangedRef.current();
      }
    } catch (cause) {
      if (alive.current) {
        haptics.error();
        setError((cause as Error).message || "Chưa tải được minh chứng. Bấm thử lại bên dưới.");
        if (uploadedCount > 0) onChangedRef.current();
      }
    } finally {
      running.current = false;
      if (alive.current) {
        setWorking(false);
        setStatusText("");
      }
    }
  }

  async function removeSaved(file: ShiftMedia) {
    if (!api || !session || running.current) return;
    running.current = true;
    setWorking(true);
    setDeleting(null);
    setError("");
    try {
      const saved = await api.deleteShiftMedia(
        report.id,
        file.id,
        file.stage,
        file.category,
        currentMedia.revision,
        uuid.v4().toLowerCase(),
      );
      if (!alive.current) return;
      setLiveState({
        revision: saved.revision,
        media: currentMedia.media.filter((m) => m.id !== file.id),
      });
      haptics.success();
      toast.success("Đã xóa minh chứng.");
      onChangedRef.current();
    } catch (cause) {
      if (alive.current) {
        haptics.error();
        setError((cause as Error).message || "Chưa xóa được minh chứng.");
      }
    } finally {
      running.current = false;
      if (alive.current) setWorking(false);
    }
  }

  return (
    <View style={{ gap: 12 }}>
      <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: "800" }}>
        Minh chứng PGD / KTNB
      </Text>
      <SegmentedBar
        value={stage}
        options={[
          { value: "pgd", label: "PGD kiểm kê" },
          { value: "audit", label: "KTNB đối soát" },
        ]}
        disabled={busy || pendingItems.length > 0}
        onChange={(v) => setStage(v)}
      />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {SHIFT_PHOTOS.map(([value, label]) => {
          const slot = value as ShiftEvidenceSlot;
          const count =
            (report.legacy_photos || []).filter((s) => stage === "pgd" && s === slot).length +
            currentMedia.media.filter((m) => m.stage === stage && m.category === slot).length +
            pendingItems.filter((i) => i.category === slot).length;
          const balance = ownership && stage === "pgd" && (slot === "personal" || slot === "company");
          if (ownership && stage === "pgd" && !balance && !count && slot !== category) return null;
          const short = balance ? OWNERSHIP_BALANCE_LABELS[slot] : slot === "door" ? "An toàn cuối ca" : label;
          return (
            <Chip
              key={slot}
              label={count ? `${short} (${count})` : short}
              selected={category === slot}
              disabled={busy}
              onPress={() => setCategory(slot)}
            />
          );
        })}
      </View>

      {!writable && (
        <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
          {stage === "pgd" && report.status === "submitted"
            ? (report.payload.report_type ?? "end_shift") === "end_shift"
              ? "Báo cáo đã chốt. Mở lại báo cáo để bổ sung ảnh PGD."
              : "Báo cáo đã chốt. Ảnh PGD đang ở chế độ xem."
            : stage === "audit" && report.status === "draft"
              ? "Chốt báo cáo trước khi thêm minh chứng KTNB."
              : "Tài khoản hoặc trạng thái hiện tại chỉ cho phép xem minh chứng."}
        </Text>
      )}

      {busy && !!statusText && <InfoBanner tone="info" message={statusText} />}
      {!!error && <InlineError message={error} />}

      {ownership && stage === "pgd" && writable && (
        <Text style={{ color: theme.muted, fontSize: 13 }}>
          Ảnh được lưu ngay vào bản nháp. Khi chốt, báo cáo và ảnh sẽ gửi vào nhóm Telegram thuê sở hữu.
        </Text>
      )}
      <ShiftInlineEvidence
        slots={[category]}
        onPickingChange={ownership ? setPickingPhoto : undefined}
        balancePhoto={ownership && stage === "pgd" && (category === "personal" || category === "company")}
        reportId={report.id}
        reportRevision={currentMedia.revision}
        stage={stage}
        savedMedia={currentMedia.media}
        legacyPhotos={report.legacy_photos ?? []}
        pendingItems={pendingItems}
        readonly={!writable}
        disabled={busy}
        onAddItem={(item) => {
          setPendingItems((prev) => [...prev, item]);
          // Auto-upload immediately on detail view (1 tap = captured & saved, matching Web).
          void uploadItems([item], stage);
        }}
        onRemovePending={(id) => {
          setInvalidVideoIds((prev) => {
            if (!prev[id]) return prev;
            const next = { ...prev };
            delete next[id];
            return next;
          });
          setPendingItems((prev) => {
            const target = prev.find((row) => row.id === id);
            target?.photo?.dispose();
            target?.video?.dispose();
            return prev.filter((row) => row.id !== id);
          });
        }}
        onDeleteSaved={writable ? (file) => setDeleting(file) : undefined}
        onVideoInvalidChange={(itemId, invalid) => {
          setInvalidVideoIds((prev) => {
            if (Boolean(prev[itemId]) === invalid) return prev;
            const next = { ...prev };
            if (invalid) next[itemId] = true;
            else delete next[itemId];
            return next;
          });
        }}
      />

      {!busy && pendingItems.length > 0 && (
        <Button
          size="sm"
          label={`Thử tải lại ${pendingItems.length} tệp chưa lưu`}
          onPress={() => {
            void uploadItems([...pendingItems], stage);
          }}
        />
      )}

      {report.status === "submitted" && (stage === "pgd" || report.audit?.status === "confirmed") && (
        <ShiftTelegramStatus id={String(report.id)} stage={stage} />
      )}

      {deleting && (
        <ConfirmEdit
          title="Xóa minh chứng ca?"
          message={`Xóa tệp “${deleting.filename}” khỏi báo cáo ${report.store_name}?`}
          confirmLabel="Xóa minh chứng"
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            void removeSaved(deleting);
          }}
        />
      )}
    </View>
  );
}
