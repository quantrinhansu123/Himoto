import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { uuid } from "expo";
import { Camera, ImagePlus, Trash2, Video } from "lucide-react-native";
import { mediaOperation } from '../../../shared/mobile-record-media';
import { pendingWrites } from '@/lib/pending-writes';
import { releasePendingOnRejection } from '@/lib/write-error';
import type {
  MobileMediaIdentity,
  MobileMediaPhoto,
  MobileMediaSlot,
  MobileMediaTarget,
} from "../../../shared/mobile-record-media";
import { videoOperation, type MobileVideoCloudReceipt } from "../../../shared/mobile-video";
import type { MobileVideoBrowserReceipt } from "../../../shared/mobile-video-upload";
import { photoBaseSlot } from "../../../shared/photo-slot-groups";
import { useSession } from "@/providers/session";
import { ApiError } from "@/lib/api";
import { selectRecordMediaPhotos } from "@/lib/record-media-photo";
import {
  selectRecordVideo,
  uploadSignedRecordVideo,
} from "@/lib/record-video";
import {
  isDirectVideoCandidate,
  putDirectRecordVideo,
} from "@/lib/direct-record-video";
import { preparePhoto } from "@/lib/prepare-photo";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { useTheme } from "@/theme";
import { Button, Card, InlineError } from "./ui";
import { BillPhoto } from "./bill-photo";
import { RecordVideoPlayer } from "./record-video-player";
import { ConfirmEdit } from "./editor-sheet";

async function loadAllRecordMedia(
  api: NonNullable<ReturnType<typeof useSession>["api"]>,
  target: MobileMediaIdentity,
  signal?: AbortSignal,
) {
  const first = await api.recordMedia(target, 1, signal);
  const rows: MobileMediaPhoto[] = [...first.rows];
  let page = first.page;
  let hasMore = first.hasMore;
  while (hasMore && page < 10) {
    if (signal?.aborted) break;
    page += 1;
    const next = await api.recordMedia(target, page, signal);
    rows.push(...next.rows);
    hasMore = next.hasMore;
  }
  return {
    target: first.target,
    slots: first.slots,
    rows,
  };
}

export function InlineRecordMedia({
  target,
  title,
  description,
  slotFilter,
  readOnly = false,
  allowVideo = true,
  disabled = false,
  onBusyChange,
  onChanged,
}: {
  target: MobileMediaIdentity;
  title?: string;
  description?: string;
  slotFilter?: (slot: MobileMediaSlot) => boolean;
  readOnly?: boolean;
  allowVideo?: boolean;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onChanged?: () => void;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const cache = useQueryClient();
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [statusText, setStatusText] = useState("");
  const [error, setError] = useState("");
  const [expandedVideo, setExpandedVideo] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MobileMediaPhoto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const alive = useRef(true);
  const running = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const isBusy = Boolean(busySlot) || deleting;
  useEffect(() => {
    onBusyChange?.(isBusy);
  }, [isBusy, onBusyChange]);

  const query = useQuery({
    queryKey: [
      "inline-record-media",
      api?.origin,
      session?.user.id,
      target.entity,
      target.id,
      target.kind,
      target.referenceId,
    ],
    queryFn: ({ signal }) => loadAllRecordMedia(api!, target, signal),
    enabled: Boolean(api && session),
    staleTime: 0,
    gcTime: 0,
  });

  const canWrite = !readOnly && query.data?.target.canWrite !== false;

  const groupedSlots = useMemo(() => {
    const allSlots = (query.data?.slots || []).filter((s) =>
      slotFilter ? slotFilter(s) : true,
    );
    const imageSlots: MobileMediaSlot[] = [];
    const videoSlots: MobileMediaSlot[] = [];
    const seenImageBases = new Set<string>();
    for (const s of allSlots) {
      if (s.kind === "video" || /-video-[1-3]$/.test(s.slot)) {
        if (allowVideo) videoSlots.push(s);
      } else {
        const base = photoBaseSlot(s.slot);
        if (!seenImageBases.has(base)) {
          seenImageBases.add(base);
          imageSlots.push(s);
        }
      }
    }
    return { imageSlots, videoSlots };
  }, [query.data?.slots, slotFilter, allowVideo]);

  const savedRows = useMemo(() => query.data?.rows ?? [], [query.data?.rows]);
  const savedTarget: MobileMediaTarget | undefined = query.data?.target;

  function invalidateAll() {
    void query.refetch();
    void cache.invalidateQueries({ queryKey: ["record-media"] });
    void cache.invalidateQueries({ queryKey: ["telegram"] });
    onChanged?.();
  }

  async function pickAndUploadPhotos(baseSlot: MobileMediaSlot, camera: boolean) {
    if (!api || !session || running.current || disabled || !canWrite) return;
    running.current = true;
    setBusySlot(baseSlot.slot);
    setStatusText("Đang chuẩn bị ảnh…");
    setError("");
    const controller = new AbortController();
    abortRef.current = controller;
    const scope = {origin: api.origin, userId: session.user.id, storeId: session.user.allStores ? null : session.user.storeId, allStores: session.user.allStores};
    const operation = mediaOperation(target.entity, target.id);
    let changed = false;
    try {
      await selectRecordMediaPhotos(camera, controller.signal, async (photo, index, total) => {
        let key: string | undefined;
        try {
          if (!alive.current || controller.signal.aborted) return;
          setStatusText(`Đang tải ảnh ${index + 1}/${total}…`);
          let info = await api.mediaSlotInfo(target, baseSlot.slot, controller.signal);
          while (info.photo) {
            if (!info.nextSlot) throw Error(`Nhóm "${baseSlot.label}" đã đầy số lượng ảnh tối đa.`);
            info = await api.mediaSlotInfo(target, info.nextSlot, controller.signal);
          }
          const bytes = await photo.bytes();
          if (!alive.current || controller.signal.aborted) return;
          const intent = await pendingWrites.reserveExclusive(scope, operation, [operation], () => uuid.v4().toLowerCase());
          if (!intent.created) throw Error('Còn lần lưu ảnh cần đối chiếu trong Tài khoản.');
          key = intent.key;
          await api.uploadRecordMedia(info.target, info.slot, null, bytes, key);
          changed = true;
          await pendingWrites.complete(scope, operation, key);
        } catch (cause) {
          if (key) await releasePendingOnRejection(scope, operation, key, cause);
          throw cause;
        } finally {
          photo.dispose();
        }
      });
    } catch (cause) {
      if (alive.current && !controller.signal.aborted) {
        setError((cause as Error).message || "Chưa tải được ảnh.");
      }
    } finally {
      running.current = false;
      if (alive.current) {
        if (changed) invalidateAll();
        setBusySlot(null);
        setStatusText("");
      }
    }
  }

  async function pickAndUploadVideo(videoSlot: MobileMediaSlot, camera: boolean) {
    if (!api || !session || running.current || disabled || !canWrite) return;
    running.current = true;
    setBusySlot(videoSlot.slot);
    setStatusText("Đang chuẩn bị video…");
    setError("");
    const controller = new AbortController();
    abortRef.current = controller;
    const timeout = setTimeout(() => controller.abort(), 240_000);
    let video = null as Awaited<ReturnType<typeof selectRecordVideo>>;
    const scope = {origin: api.origin, userId: session.user.id, storeId: session.user.allStores ? null : session.user.storeId, allStores: session.user.allStores};
    const operation = videoOperation(target.id);
    let reservedKey: string | undefined;
    try {
      video = await selectRecordVideo(camera, controller.signal, 60, (percent) => {
        if (alive.current) setStatusText(`Đang xử lý video (${percent}%)…`);
      });
      if (!video || !alive.current) return;
      const key = uuid.v4().toLowerCase();
      setStatusText("Đang kiểm tra ô video…");
      const info = await api.mediaSlotInfo(target, videoSlot.slot, controller.signal);
      if (!alive.current) return;
      const config = await api.videoUploadConfig(info, key, controller.signal);
      if (!alive.current) return;
      let cloud: MobileVideoCloudReceipt | MobileVideoBrowserReceipt | undefined;
      if (config.direct && (await isDirectVideoCandidate(video))) {
        setStatusText("Đang kiểm tra tệp video…");
        const sha256 = await video.sha256();
        if (!alive.current) return;
        const direct = await api.signDirectVideo(
          info,
          key,
          session.user.id,
          video.size,
          sha256,
          controller.signal,
        );
        if (!alive.current) return;
        if ("receipt" in direct) {
          cloud = direct.receipt;
        } else {
          setStatusText("Đang tải video lên máy chủ…");
          await putDirectRecordVideo(
            video,
            direct,
            session.user.id,
            key,
            sha256,
            controller.signal,
          );
          if (!alive.current) return;
          setStatusText("Đang xác minh video…");
          try {
            cloud = (
              await api.verifyDirectVideo(info, key, direct.ticket, controller.signal)
            ).receipt;
          } catch (cause) {
            if (
              !(cause instanceof ApiError && cause.code === "VIDEO_CONVERSION_REQUIRED")
            ) {
              throw cause;
            }
          }
        }
      }
      if (!cloud) {
        if (!alive.current) return;
        setStatusText("Đang chuẩn hóa video…");
        const signed = await api.signRecordVideo(info, key);
        if (!alive.current) return;
        cloud = await uploadSignedRecordVideo(
          video,
          signed,
          session.user.id,
          key,
          controller.signal,
        );
      }
      if (!alive.current) return;
      setStatusText("Đang lưu video vào hồ sơ…");
      const intent = await pendingWrites.reserveExclusive(scope, operation, [operation], () => key);
      if (!intent.created) throw Error('Còn lần lưu video cần đối chiếu trong Tài khoản.');
      reservedKey = intent.key;
      await api.saveRecordVideo(info, cloud, key);
      await pendingWrites.complete(scope, operation, key).catch(() => {});
      if (alive.current) {
        invalidateAll();
      }
    } catch (cause) {
      if (reservedKey) await releasePendingOnRejection(scope, operation, reservedKey, cause);
      if (alive.current) {
        setError(
          controller.signal.aborted
            ? "Quá thời gian tải video. Kiểm tra mạng rồi thử lại."
            : (cause as Error).message || "Chưa tải được video.",
        );
      }
    } finally {
      clearTimeout(timeout);
      video?.dispose();
      running.current = false;
      if (alive.current) {
        setBusySlot(null);
        setStatusText("");
      }
    }
  }

  async function confirmDeleteSaved() {
    if (!api || !deleteTarget || deleting) return;
    const item = deleteTarget;
    setDeleteTarget(null);
    setDeleting(true);
    setError("");
    try {
      const info = await api.mediaSlotInfo(target, item.slot);
      if (!info.photo) {
        invalidateAll();
        return;
      }
      await api.deleteRecordMedia(info, uuid.v4().toLowerCase());
      if (alive.current) invalidateAll();
    } catch (cause) {
      if (alive.current) {
        setError((cause as Error).message || "Chưa xóa được tệp.");
      }
    } finally {
      if (alive.current) setDeleting(false);
    }
  }

  const nextAvailableVideoSlot = useMemo(() => {
    const taken = new Set(savedRows.map((r) => r.slot));
    return groupedSlots.videoSlots.find((s) => !taken.has(s.slot)) || null;
  }, [groupedSlots.videoSlots, savedRows]);

  const savedVideos = useMemo(
    () =>
      savedRows.filter(
        (r) =>
          r.kind === "video" &&
          groupedSlots.videoSlots.some((s) => s.slot === r.slot),
      ),
    [savedRows, groupedSlots.videoSlots],
  );

  return (
    <Card style={{ gap: 12 }}>
      <View style={{ gap: 3 }}>
        <Text
          accessibilityRole="header"
          style={{ color: theme.text, fontSize: 16, fontWeight: "800" }}
        >
          {title || savedTarget?.label || "Ảnh & video minh chứng"}
        </Text>
        {!!description && (
          <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
            {description}
          </Text>
        )}
      </View>

      {query.isPending && (
        <Text style={{ color: theme.muted, fontSize: 13 }}>
          Đang tải ảnh/video đã lưu…
        </Text>
      )}
      {query.isError && (
        <View style={{ gap: 8 }}>
          <InlineError message={(query.error as Error).message} />
          <Button
            size="sm"
            secondary
            label="Tải lại ảnh/video"
            onPress={() => {
              void query.refetch();
            }}
          />
        </View>
      )}
      {!!statusText && (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: theme.primary, fontSize: 13, fontWeight: "600" }}
        >
          {statusText}
        </Text>
      )}
      {!!error && <InlineError message={error} />}

      {groupedSlots.imageSlots.map((slot) => {
        const base = photoBaseSlot(slot.slot);
        const photos = savedRows.filter(
          (r) => r.kind === "image" && photoBaseSlot(r.slot) === base,
        );
        const slotBusy = busySlot === slot.slot;
        return (
          <View
            key={base}
            style={{
              gap: 8,
              paddingTop: 10,
              borderTopWidth: 1,
              borderTopColor: theme.border,
            }}
          >
            <Text style={{ color: theme.text, fontSize: 14, fontWeight: "700" }}>
              {slot.label}
              {photos.length > 0 ? ` (${photos.length} ảnh)` : ""}
            </Text>
            {canWrite && (
              <View style={{ flexDirection: "row", gap: 8 }}>
                {Platform.OS !== "web" && (
                  <Button
                    size="sm"
                    equalWidth
                    secondary
                    icon={<Camera size={14} color={theme.text} />}
                    label="Chụp ảnh"
                    disabled={disabled || isBusy}
                    loading={slotBusy}
                    onPress={() => {
                      void pickAndUploadPhotos(slot, true);
                    }}
                  />
                )}
                <Button
                  size="sm"
                  equalWidth
                  secondary
                  icon={<ImagePlus size={14} color={theme.text} />}
                  label="Chọn nhiều ảnh"
                  disabled={disabled || isBusy}
                  loading={slotBusy && Platform.OS === "web"}
                  onPress={() => {
                    void pickAndUploadPhotos(slot, false);
                  }}
                />
              </View>
            )}
            {savedTarget &&
              photos.map((photo) => (
                <View
                  key={photo.slot}
                  style={{
                    gap: 6,
                    padding: 10,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: theme.border,
                    backgroundColor: theme.background,
                  }}
                >
                  {photo.readable ? (
                    <BillPhoto
                      context="hồ sơ"
                      previewSource={api!.recordMediaImageSource(savedTarget, photo, true)}
                      source={api!.recordMediaImageSource(savedTarget, photo)}
                      label={photo.label || slot.label}
                    />
                  ) : (
                    <Text style={{ color: theme.muted, fontSize: 13 }}>
                      {photo.blockedReason || photo.label}
                    </Text>
                  )}
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <Text style={{ color: theme.success, fontSize: 12.5, fontWeight: "600", flex: 1 }}>
                      Đã lưu{photo.bytes ? ` · ${Math.ceil(photo.bytes / 1024)} KB` : ""}
                    </Text>
                    {canWrite && (
                      <Button
                        size="sm"
                        secondary
                        danger
                        icon={<Trash2 size={13} color={theme.danger} />}
                        label="Xóa"
                        disabled={disabled || isBusy}
                        onPress={() => setDeleteTarget(photo)}
                      />
                    )}
                  </View>
                </View>
              ))}
          </View>
        );
      })}

      {allowVideo && groupedSlots.videoSlots.length > 0 && (
        <View
          style={{
            gap: 8,
            paddingTop: 10,
            borderTopWidth: 1,
            borderTopColor: theme.border,
          }}
        >
          <Text style={{ color: theme.text, fontSize: 14, fontWeight: "700" }}>
            Video minh chứng ({savedVideos.length}/{groupedSlots.videoSlots.length} · tối đa 60s / 45 MB)
          </Text>
          {canWrite && nextAvailableVideoSlot && (
            <View style={{ flexDirection: "row", gap: 8 }}>
              {Platform.OS !== "web" && (
                <Button
                  size="sm"
                  equalWidth
                  secondary
                  icon={<Video size={14} color={theme.text} />}
                  label="Quay video"
                  disabled={disabled || isBusy}
                  loading={busySlot === nextAvailableVideoSlot.slot}
                  onPress={() => {
                    void pickAndUploadVideo(nextAvailableVideoSlot, true);
                  }}
                />
              )}
              <Button
                size="sm"
                equalWidth
                secondary
                icon={<Video size={14} color={theme.text} />}
                label="Chọn video"
                disabled={disabled || isBusy}
                loading={busySlot === nextAvailableVideoSlot.slot && Platform.OS === "web"}
                onPress={() => {
                  void pickAndUploadVideo(nextAvailableVideoSlot, false);
                }}
              />
            </View>
          )}
          {savedTarget &&
            savedVideos.map((vid, idx) => {
              const isOpen = expandedVideo === vid.slot;
              return (
                <View
                  key={vid.slot}
                  style={{
                    gap: 8,
                    padding: 10,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: theme.border,
                    backgroundColor: theme.background,
                  }}
                >
                  <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "700" }}>
                    {vid.label || `Video ${idx + 1}`}
                    {vid.bytes ? ` · ${(vid.bytes / (1024 * 1024)).toFixed(1)} MB` : ""}
                  </Text>
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    {vid.readable && (
                      <Button
                        size="sm"
                        equalWidth
                        secondary
                        label={isOpen ? "Ẩn video" : "Xem video"}
                        onPress={() => setExpandedVideo(isOpen ? null : vid.slot)}
                      />
                    )}
                    {canWrite && (
                      <Button
                        size="sm"
                        equalWidth
                        secondary
                        danger
                        icon={<Trash2 size={13} color={theme.danger} />}
                        label="Xóa video"
                        disabled={disabled || isBusy}
                        onPress={() => setDeleteTarget(vid)}
                      />
                    )}
                  </View>
                  {isOpen && vid.readable && (
                    <RecordVideoPlayer
                      source={api!.recordVideoSource(savedTarget, vid)}
                      label={vid.label || `Video ${idx + 1}`}
                    />
                  )}
                </View>
              );
            })}
        </View>
      )}

      {deleteTarget && (
        <ConfirmEdit
          title="Xóa tệp đã lưu?"
          message={`Xóa "${deleteTarget.label}" khỏi hồ sơ? Hành động này không hoàn tác được.`}
          confirmLabel="Xóa tệp"
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => {
            void confirmDeleteSaved();
          }}
        />
      )}
    </Card>
  );
}

/**
 * Inline Renewal / Renewal Collection bill photo uploader (matching Web's
 * direct bill photo box inside Renewal & Renewal Collection modals).
 */
export function InlineRenewalBill({
  contractId,
  version,
  orderRevision,
  collection = false,
  backfill = false,
  disabled = false,
  onUploaded,
  onBusyChange,
}: {
  contractId: string;
  version: number;
  orderRevision: string;
  collection?: boolean;
  backfill?: boolean;
  disabled?: boolean;
  onUploaded?: (photoRevision: string) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const query = useQuery({
    queryKey: [
      collection ? "renewal-collection-bill" : "renewal-bill",
      session?.user.id,
      session?.user.storeId,
      session?.user.allStores,
      contractId,
      version,
    ],
    queryFn: ({ signal }) =>
      collection
        ? api!.collectionBill(contractId, version, signal)
        : api!.renewalBill(contractId, version, signal),
    enabled: Boolean(api && session && version >= 2),
    staleTime: 0,
    gcTime: 0,
  });

  async function pickAndUpload(camera: boolean) {
    if (!api || !query.data || busy || disabled) return;
    setBusy(true);
    setError("");
    setNotice("");
    let prepared: Awaited<ReturnType<typeof preparePhoto>> | null = null;
    try {
      if (camera && !(await ImagePicker.requestCameraPermissionsAsync()).granted) {
        throw Error("Chưa cấp quyền Camera. Vui lòng chọn ảnh từ thư viện hoặc bật quyền Camera.");
      }
      const res = await (camera
        ? ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.9, exif: false })
        : ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.9, exif: false }));
      if (res.canceled || !res.assets?.[0]?.uri) return;
      prepared = await preparePhoto(res.assets[0].uri);
      if (!alive.current) return;
      const bytes = await new File(prepared.uri).arrayBuffer();
      if (!alive.current) return;
      const key = uuid.v4().toLowerCase();
      const receipt = collection
        ? await api.uploadCollectionBill(
            contractId,
            query.data.version,
            orderRevision,
            query.data.photoRevision,
            bytes,
            key,
          )
        : await api.uploadRenewalBill(
            contractId,
            query.data.version,
            orderRevision,
            query.data.photoRevision,
            bytes,
            key,
            backfill,
          );
      if (!alive.current) return;
      setNotice("Đã lưu ảnh bill gia hạn.");
      void query.refetch();
      void cache.invalidateQueries({ queryKey: ["renewal-preparation"] });
      void cache.invalidateQueries({ queryKey: ["renewal-collection"] });
      void cache.invalidateQueries({ queryKey: ["renewal-bill"] });
      void cache.invalidateQueries({ queryKey: ["renewal-collection-bill"] });
      void cache.invalidateQueries({ queryKey: ["telegram"] });
      onUploaded?.(receipt.photoRevision);
    } catch (cause) {
      if (alive.current) setError((cause as Error).message || "Chưa lưu được ảnh bill.");
    } finally {
      prepared?.dispose();
      if (alive.current) setBusy(false);
    }
  }

  const info = query.data;
  return (
    <View style={{ gap: 10 }}>
      <Text style={{ color: theme.text, fontSize: 15, fontWeight: "800" }}>
        Ảnh bill chuyển khoản (kỳ #{version})
      </Text>
      {query.isPending && (
        <Text style={{ color: theme.muted, fontSize: 13 }}>Đang kiểm tra ảnh bill…</Text>
      )}
      {query.isError && <InlineError message={(query.error as Error).message} />}
      {info?.photoRevision && (
        <BillPhoto
          context="gia hạn"
          source={api!.renewalBillImageSource(contractId, info.version, info.photoRevision, collection)}
          label={`Ảnh bill kỳ #${info.version}`}
        />
      )}
      {!!notice && (
        <Text style={{ color: theme.success, fontSize: 13, fontWeight: "600" }}>{notice}</Text>
      )}
      {!!error && <InlineError message={error} />}
      {info && (
        <View style={{ flexDirection: "row", gap: 8 }}>
          {Platform.OS !== "web" && (
            <Button
              size="sm"
              equalWidth
              secondary
              icon={<Camera size={14} color={theme.text} />}
              label={info.photoRevision ? "Chụp thay bill" : "Chụp ảnh bill"}
              disabled={disabled || busy}
              loading={busy}
              onPress={() => {
                void pickAndUpload(true);
              }}
            />
          )}
          <Button
            size="sm"
            equalWidth
            secondary
            icon={<ImagePlus size={14} color={theme.text} />}
            label={info.photoRevision ? "Chọn thay bill" : "Chọn ảnh bill"}
            disabled={disabled || busy}
            loading={busy && Platform.OS === "web"}
            onPress={() => {
              void pickAndUpload(false);
            }}
          />
        </View>
      )}
    </View>
  );
}
