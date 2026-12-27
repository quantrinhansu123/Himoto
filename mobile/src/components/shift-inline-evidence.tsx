import { useEffect, useRef, useState } from "react";
import * as ImagePicker from "expo-image-picker";
import { uuid } from "expo";
import { Linking, Platform, Text, View } from "react-native";
import { Camera, Images, Trash2, Video } from "lucide-react-native";
import { OWNERSHIP_BALANCE_LABELS } from "../../../shared/ownership-report";
import { SHIFT_PHOTOS, type ShiftMedia } from "../../../shared/mobile-shift-reports";
import { MOBILE_SHIFT_VIDEO_SECONDS, type MobileVideoCloudReceipt } from "../../../shared/mobile-video";
import type { MobileVideoBrowserReceipt } from "../../../shared/mobile-video-upload";
import type { AttendanceLocation } from "../../../shared/mobile-support";
import { useTextLayout } from "@/hooks/use-text-layout";
import { useSession } from "@/providers/session";
import { ApiError, type createApi } from "@/lib/api";
import { locateAttendanceSilent } from "@/lib/attendance-capture";
import { prepareRecordMediaAsset, selectRecordMediaPhoto, type RecordMediaPhoto } from "@/lib/record-media-photo";
import { slowUplink } from "../../../shared/photo-transfer";
import { selectRecordVideo, uploadSignedRecordVideo, type RecordVideo } from "@/lib/record-video";
import { isDirectVideoCandidate, putDirectRecordVideo } from "@/lib/direct-record-video";
import { useTheme } from "@/theme";
import { BillPhoto, PhotoGrid, PhotoGridCell } from "./bill-photo";
import { RecordVideoPlayer } from "./record-video-player";
import { Button, Card, InlineError, StatusBadge } from "./ui";

export type ShiftEvidenceSlot = "vehicles" | "batteries" | "cash" | "personal" | "company" | "door";

export type PendingShiftMediaItem = {
  id: string;
  key: string;
  category: ShiftEvidenceSlot;
  kind: "photo" | "video";
  filename: string;
  gps?: AttendanceLocation | null;
  photo?: RecordMediaPhoto;
  video?: RecordVideo;
  cloud?: MobileVideoCloudReceipt | MobileVideoBrowserReceipt;
};

export function disposePendingShiftMedia(items: readonly PendingShiftMediaItem[]) {
  for (const item of items) {
    item.photo?.dispose();
    item.video?.dispose();
  }
}

export async function uploadPendingShiftMediaItem({
  api,
  actorId,
  reportId,
  revision,
  stage,
  item,
  onProgress,
  signal,
}: {
  api: ReturnType<typeof createApi>;
  actorId: number;
  reportId: number;
  revision: number;
  stage: "pgd" | "audit";
  item: PendingShiftMediaItem;
  onProgress?: (status: string) => void;
  signal?: AbortSignal;
}): Promise<{ revision: number; media: ShiftMedia }> {
  const mediaId = item.id;
  if (item.kind === "photo" && item.photo) {
    onProgress?.("Đang gửi ảnh lên máy chủ…");
    const bytes = await item.photo.bytes();
    const saved = await api.saveShiftMedia(
      reportId,
      mediaId,
      stage,
      item.category,
      revision,
      bytes,
      item.key,
      item.gps,
    );
    return {
      revision: saved.revision,
      media: {
        id: mediaId,
        category: item.category,
        stage,
        mime_type: "image/jpeg",
        filename: item.filename,
        url: api.shiftMediaSource(reportId, mediaId).uri,
      },
    };
  }

  if (item.kind === "video" && item.video) {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), 240_000);
    const review = { revision, stage, category: item.category };
    const findAlreadySaved = async (): Promise<{ revision: number; media: ShiftMedia } | null> => {
      try {
        const latest = await api.shift(String(reportId), controller.signal);
        const existing = (latest.media || []).find((m) => m.id === mediaId);
        if (existing) return { revision: latest.revision, media: existing };
      } catch {}
      return null;
    };
    try {
      let cloud: MobileVideoCloudReceipt | MobileVideoBrowserReceipt | undefined = item.cloud;
      if (!cloud) {
        onProgress?.("Đang kiểm tra cấu hình tải video…");
        let config;
        try {
          config = await api.shiftVideoConfig(String(reportId), review, item.key, controller.signal);
        } catch (cause) {
          if (cause instanceof ApiError && cause.status === 409) {
            const existing = await findAlreadySaved();
            if (existing) return existing;
          }
          throw cause;
        }
        if (config.direct && (await isDirectVideoCandidate(item.video))) {
          const hash = await item.video.sha256();
          const signed = await api.signShiftDirectVideo(
            String(reportId),
            review,
            item.key,
            actorId,
            item.video.size,
            hash,
            controller.signal,
          );
          if ("receipt" in signed) {
            cloud = signed.receipt;
          } else {
            onProgress?.("Đang tải video lên bộ nhớ đám mây…");
            await putDirectRecordVideo(item.video, signed, actorId, item.key, hash, controller.signal);
            onProgress?.("Đang xác minh video…");
            try {
              cloud = (
                await api.verifyShiftDirectVideo(String(reportId), review, item.key, signed.ticket, controller.signal)
              ).receipt;
            } catch (cause) {
              if (!(cause instanceof ApiError && cause.code === "VIDEO_CONVERSION_REQUIRED")) throw cause;
            }
          }
        }
        if (!cloud) {
          onProgress?.("Đang chuẩn hóa và tải video…");
          const signed = await api.signShiftVideo(String(reportId), review, item.key, controller.signal);
          cloud = await uploadSignedRecordVideo(item.video, signed, actorId, item.key, controller.signal);
        }
        item.cloud = cloud;
      }
      onProgress?.("Đang gắn video vào báo cáo…");
      try {
        const saved = await api.saveShiftVideo(
          String(reportId),
          mediaId,
          review,
          cloud,
          item.key,
          item.gps,
        );
        return {
          revision: saved.revision,
          media: {
            id: mediaId,
            category: item.category,
            stage,
            mime_type: "video/mp4",
            filename: item.filename,
            url: api.shiftMediaSource(reportId, mediaId).uri,
          },
        };
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 409) {
          const existing = await findAlreadySaved();
          if (existing) return existing;
        }
        throw cause;
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  throw new Error("Tệp minh chứng không còn hợp lệ. Vui lòng chụp lại.");
}

function slotDisplayLabel(slot: ShiftEvidenceSlot): string {
  if (slot === "door") return "Ảnh an toàn cuối ca (thiết bị điện, khóa cửa)";
  return SHIFT_PHOTOS.find(([key]) => key === slot)?.[1] ?? slot;
}

export function ShiftInlineEvidence({
  slots,
  balancePhoto = false,
  onPickingChange,
  reportId,
  reportRevision,
  stage = "pgd",
  savedMedia,
  legacyPhotos = [],
  pendingItems,
  readonly = false,
  disabled = false,
  onAddItem,
  onRemovePending,
  onDeleteSaved,
  onInvalidVideoChange,
  onVideoInvalidChange,
}: {
  slots: readonly ShiftEvidenceSlot[];
  balancePhoto?: boolean;
  onPickingChange?: (busy: boolean) => void;
  reportId: number | null;
  reportRevision: number | null;
  stage?: "pgd" | "audit";
  savedMedia: readonly ShiftMedia[];
  legacyPhotos?: readonly string[];
  pendingItems: readonly PendingShiftMediaItem[];
  readonly?: boolean;
  disabled?: boolean;
  onAddItem: (item: PendingShiftMediaItem) => void;
  onRemovePending: (id: string) => void;
  onDeleteSaved?: (media: ShiftMedia) => void;
  onInvalidVideoChange?: (hasInvalid: boolean) => void;
  onVideoInvalidChange?: (itemId: string, invalid: boolean) => void;
}) {
  const { api } = useSession();
  const theme = useTheme();
  const { textWidth } = useTextLayout();
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [prepProgress, setPrepProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const lock = useRef(false);

  const stageSaved = savedMedia.filter((m) => m.stage === stage);
  const totalImages =
    (stage === "pgd" ? legacyPhotos.length : 0) +
    stageSaved.filter((m) => m.mime_type.startsWith("image/")).length +
    pendingItems.filter((item) => item.kind === "photo").length;
  const totalVideos =
    stageSaved.filter((m) => m.mime_type.startsWith("video/")).length +
    pendingItems.filter((item) => item.kind === "video").length;

  async function capturePhoto(slot: ShiftEvidenceSlot, library = false) {
    if (lock.current || disabled || readonly) return;
    if (totalImages >= 60) {
      setError("Mỗi phần PGD / KTNB tối đa 60 ảnh minh chứng.");
      return;
    }
    lock.current = true;
    setBusySlot(library ? `library:${slot}` : `photo:${slot}`);
    onPickingChange?.(true);
    setError("");
    const controller = new AbortController();
    try {
      let photo: RecordMediaPhoto | null;
      let gps: AttendanceLocation | null | undefined;
      const sceneBudget = (slot === "vehicles" || slot === "door")
        ? (slowUplink() ? 280 : 400) * 1024
        : undefined;
      if (library) {
        // Screenshots have no camera capture location.
        photo = await selectRecordMediaPhoto(false, controller.signal, sceneBudget);
        if (!photo) return;
      } else {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) {
          throw new Error("Cần cấp quyền Camera để chụp ảnh minh chứng. Mở Cài đặt nếu đã từ chối quyền.");
        }
        const result = await ImagePicker.launchCameraAsync({
          mediaTypes: ["images"],
          cameraType: ImagePicker.CameraType.back,
          allowsEditing: false,
          quality: 1,
          exif: false,
        });
        if (result.canceled || !result.assets?.[0]) return;
        [gps, photo] = await Promise.all([
          locateAttendanceSilent(),
          prepareRecordMediaAsset(result.assets[0], controller.signal, sceneBudget),
        ]);
      }
      const itemId = uuid.v4().toLowerCase();
      onAddItem({
        id: itemId,
        key: uuid.v4().toLowerCase(),
        category: slot,
        kind: "photo",
        filename: `${slot}-${itemId.slice(0, 8)}.jpg`,
        gps,
        photo,
      });
    } catch (cause) {
      setError((cause as Error).message || "Chưa thêm được ảnh minh chứng.");
    } finally {
      lock.current = false;
      setBusySlot(null);
      onPickingChange?.(false);
    }
  }

  const videoControllerRef = useRef<AbortController | null>(null);
  const [invalidVideoIds, setInvalidVideoIds] = useState<Record<string, string>>({});
  useEffect(() => {
    const activeIds = new Set(pendingItems.map((i) => i.id));
    const hasInvalid = Object.keys(invalidVideoIds).some((key) => activeIds.has(key));
    onInvalidVideoChange?.(hasInvalid);
  }, [invalidVideoIds, pendingItems, onInvalidVideoChange]);

  async function captureVideo(slot: ShiftEvidenceSlot) {
    if (lock.current || disabled || readonly) return;
    if (totalVideos >= 3) {
      setError("Mỗi phần PGD / KTNB tối đa 3 video minh chứng.");
      return;
    }
    lock.current = true;
    setBusySlot(`video:${slot}`);
    setPrepProgress(null);
    setError("");
    const controller = new AbortController();
    videoControllerRef.current = controller;
    try {
      const gpsPromise = locateAttendanceSilent();
      const video = await selectRecordVideo(
        true,
        controller.signal,
        MOBILE_SHIFT_VIDEO_SECONDS,
        (percent) => setPrepProgress(percent),
      );
      if (!video) return;
      const gps = await gpsPromise;
      if (controller.signal.aborted) { video.dispose(); return; }
      onAddItem({
        id: uuid.v4().toLowerCase(),
        key: uuid.v4().toLowerCase(),
        category: slot,
        kind: "video",
        filename: video.name || `${slot}-${Date.now()}.mp4`,
        gps,
        video,
      });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError((cause as Error).message || "Chưa quay được video minh chứng.");
      }
    } finally {
      if (videoControllerRef.current === controller) videoControllerRef.current = null;
      lock.current = false;
      setBusySlot(null);
      setPrepProgress(null);
    }
  }

  return (
    <View style={{ gap: 12, paddingTop: 4 }}>
      {!balancePhoto && <View style={{ gap: 4 }}>
        <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: "800" }}>
          Minh chứng
        </Text>
        <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
          Dùng nút Chụp ảnh để lấy ảnh minh chứng trực tiếp từ camera. Mỗi phần PGD / KTNB tối đa 60 ảnh và 3 video (45 MB, 3 phút/video). Ảnh/video chọn ở đây sẽ tự tải lên khi bấm Lưu nháp hoặc Chốt báo cáo.
        </Text>
      </View>}

      {!!error && (
        <View style={{ gap: 8 }}>
          <InlineError message={error} />
          {/quyền Camera|quyền vị trí/i.test(error) && (
            <Button
              size="sm"
              secondary
              label="Mở cài đặt quyền Himoto"
              onPress={() => {
                void Linking.openSettings().catch(() => {});
              }}
            />
          )}
        </View>
      )}

      {slots.map((slot) => {
        const balance = balancePhoto && stage === "pgd" && (slot === "personal" || slot === "company");
        const stackButtons = balance && textWidth < 365;
        const label = balance ? OWNERSHIP_BALANCE_LABELS[slot] : slotDisplayLabel(slot);
        const slotLegacy = stage === "pgd" ? legacyPhotos.filter((s) => s === slot) : [];
        const slotSaved = stageSaved.filter((m) => m.category === slot);
        const slotPending = pendingItems.filter((item) => item.category === slot);
        const savedCount = slotLegacy.length + slotSaved.length;
        const pendingCount = slotPending.length;
        const photoBusy = busySlot === `photo:${slot}`;
        const videoBusy = busySlot === `video:${slot}`;
        const anyBusy = Boolean(busySlot);

        return (
          <Card key={slot} style={{ gap: 10, padding: 12 }}>
            <View style={balance ? { gap: 3 } : { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <Text style={{ color: theme.text, fontSize: 14.5, fontWeight: "700", flex: balance ? undefined : 1 }}>
                {label}
              </Text>
              <Text style={{ color: theme.muted, fontSize: 12.5, fontWeight: "600" }}>
                {balance && !savedCount && !pendingCount ? "Chưa có ảnh" : `${savedCount} tệp đã lưu · ${pendingCount} tệp chưa lưu`}
              </Text>
            </View>

            {!balance && savedCount === 0 && pendingCount === 0 && (
              <Text style={{ color: theme.muted, fontSize: 13 }}>Chưa có minh chứng</Text>
            )}

            {(() => {
              const savedImages = slotSaved.filter((f) => !f.mime_type.startsWith("video/"));
              const savedVideos = slotSaved.filter((f) => f.mime_type.startsWith("video/"));
              const pendingPhotos = slotPending.filter((i) => i.kind === "photo" && i.photo);
              const pendingVideos = slotPending.filter((i) => i.kind === "video" && i.video);
              const hasAnyThumb = (reportId !== null && api && (slotLegacy.length > 0 || savedImages.length > 0)) || pendingPhotos.length > 0;
              return (
                <>
                  {hasAnyThumb && (
                    <PhotoGrid>
                      {reportId !== null && api && slotLegacy.map((legacySlot, idx) => (
                        <PhotoGridCell key={`legacy:${legacySlot}`}>
                          <BillPhoto
                            compact
                            context="minh chứng ca"
                            label={`Ảnh đã lưu · ${label}`}
                            caption={`Đã lưu ${idx + 1}`}
                            source={api.shiftMediaSource(reportId, legacySlot, true)}
                          />
                        </PhotoGridCell>
                      ))}
                      {reportId !== null && api && savedImages.map((file, idx) => (
                        <PhotoGridCell key={file.id}>
                          <BillPhoto
                            compact
                            context="minh chứng ca"
                            label={file.filename || label}
                            caption={`Đã lưu ${idx + 1}`}
                            source={api.shiftMediaSource(reportId, file.id)}
                            onDelete={!readonly && onDeleteSaved ? () => onDeleteSaved(file) : undefined}
                            deleteDisabled={disabled || anyBusy}
                          />
                        </PhotoGridCell>
                      ))}
                      {pendingPhotos.map((item, idx) => (
                        <PhotoGridCell key={item.id}>
                          <BillPhoto
                            compact
                            source={{ uri: item.photo!.uri }}
                            label={item.filename}
                            caption={`Chờ lưu ${idx + 1}`}
                            context="minh chứng chưa lưu"
                            onDelete={!readonly ? () => onRemovePending(item.id) : undefined}
                            deleteDisabled={disabled || anyBusy}
                          />
                        </PhotoGridCell>
                      ))}
                    </PhotoGrid>
                  )}

                  {reportId !== null && api && savedVideos.map((file) => (
                    <View key={file.id} style={{ gap: 6, borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 8 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <Text style={{ color: theme.text, fontSize: 13, fontWeight: "600", flex: 1 }}>
                          {file.filename || label}
                        </Text>
                        <StatusBadge tone="success" label="Đã lưu" />
                      </View>
                      <RecordVideoPlayer
                        source={api.shiftVideoSource(reportId, file.id, reportRevision ?? 1)}
                        label={file.filename || label}
                      />
                      {!readonly && onDeleteSaved && (
                        <Button
                          size="sm"
                          secondary
                          danger
                          icon={<Trash2 size={14} color={theme.danger} />}
                          label="Xóa video"
                          disabled={disabled || anyBusy}
                          onPress={() => onDeleteSaved(file)}
                        />
                      )}
                    </View>
                  ))}

                  {pendingVideos.map((item) => (
                    <View key={item.id} style={{ gap: 6, borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 8 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <Text style={{ color: theme.text, fontSize: 13, fontWeight: "600", flex: 1 }}>
                          {item.filename}
                        </Text>
                        <StatusBadge tone="warning" label="Chưa lưu" />
                      </View>
                      <RecordVideoPlayer
                        key={item.video!.uri}
                        source={{ uri: item.video!.uri, useCaching: false }}
                        label={item.filename}
                        onReady={(ready, duration) => {
                          if (!ready) return;
                          if (!Number.isFinite(duration) || duration <= 0 || duration > MOBILE_SHIFT_VIDEO_SECONDS) {
                            onVideoInvalidChange?.(item.id, true);
                            setInvalidVideoIds((cur) => ({
                              ...cur,
                              [item.id]: `Video dài quá ${MOBILE_SHIFT_VIDEO_SECONDS} giây hoặc không đọc được thời lượng. Vui lòng bỏ và quay lại video ngắn hơn.`,
                            }));
                          } else {
                            onVideoInvalidChange?.(item.id, false);
                            setInvalidVideoIds((cur) => {
                              if (!cur[item.id]) return cur;
                              const next = { ...cur };
                              delete next[item.id];
                              return next;
                            });
                          }
                        }}
                      />
                      {!!invalidVideoIds[item.id] && <InlineError message={invalidVideoIds[item.id]} />}
                      <Text style={{ color: theme.muted, fontSize: 12.5 }}>
                        {(item.video!.size / 1024 / 1024).toFixed(1)} MB
                        {item.video!.duration ? ` · ${Math.ceil(item.video!.duration)} giây` : ""}
                      </Text>
                      {!readonly && (
                        <Button
                          size="sm"
                          secondary
                          danger
                          label="Bỏ video"
                          disabled={disabled || anyBusy}
                          onPress={() => onRemovePending(item.id)}
                        />
                      )}
                    </View>
                  ))}
                </>
              );
            })()}

            {videoBusy && prepProgress !== null && (
              <View style={{ gap: 6 }}>
                <Text style={{ color: theme.muted, fontSize: 12.5 }}>
                  Đang chuẩn bị video… {prepProgress}%
                </Text>
                <Button
                  size="sm"
                  secondary
                  danger
                  label="Hủy chuẩn bị video"
                  onPress={() => videoControllerRef.current?.abort()}
                />
              </View>
            )}

            {!readonly && Platform.OS !== "web" && (
              <View style={stackButtons ? { gap: 8 } : { flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <Button
                  size="sm"
                  equalWidth={!stackButtons}
                  secondary
                  icon={<Camera size={15} color={theme.text} />}
                  label="Chụp ảnh"
                  loading={photoBusy}
                  disabled={disabled || anyBusy || totalImages >= 60}
                  onPress={() => {
                    void capturePhoto(slot);
                  }}
                />
                {balance ? (
                  <Button
                    size="sm"
                    equalWidth={!stackButtons}
                    secondary
                    icon={<Images size={15} color={theme.text} />}
                    label="Chọn ảnh"
                    loading={busySlot === `library:${slot}`}
                    disabled={disabled || anyBusy || totalImages >= 60}
                    onPress={() => { void capturePhoto(slot, true); }}
                  />
                ) : <Button
                  size="sm"
                  equalWidth
                  secondary
                  icon={<Video size={15} color={theme.text} />}
                  label="Thêm video"
                  loading={videoBusy}
                  disabled={disabled || anyBusy || totalVideos >= 3}
                  onPress={() => {
                    void captureVideo(slot);
                  }}
                />}
              </View>
            )}
          </Card>
        );
      })}
    </View>
  );
}
