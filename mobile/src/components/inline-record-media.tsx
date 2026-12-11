import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { uuid } from "expo";
import { Camera, ChevronDown, ChevronUp, ImagePlus, Trash2, Video } from "lucide-react-native";
import {
  mediaOperation,
  type MobileMediaIdentity,
  type MobileMediaPhoto,
  type MobileMediaSlot,
  type MobileMediaSlotInfo,
  type MobileMediaTarget,
} from "../../../shared/mobile-record-media";
import { videoOperation, type MobileVideoCloudReceipt } from "../../../shared/mobile-video";
import type { MobileVideoBrowserReceipt } from "../../../shared/mobile-video-upload";
import { nextPhotoInGroup, photoBaseSlot } from "../../../shared/photo-slot-groups";
import { isRentalTransactionSlot, isSignedContractPhoto, nextSignedContractPhotoSlot } from "../../../shared/contract-photos";
import { contractReturnGuide } from "../../../shared/contract-return-guide";
import { useSession } from "@/providers/session";
import { ApiError } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import { selectRecordMediaPhotos, type RecordMediaPhoto } from "@/lib/record-media-photo";
import {
  selectContractVideos,
  selectRecordVideo,
  uploadSignedRecordVideo,
  type RecordVideo,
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
import { BillPhoto, PhotoGrid, PhotoGridCell } from "./bill-photo";
import { RecordVideoPlayer } from "./record-video-player";
import { ConfirmEdit } from "./editor-sheet";
import { toast } from "./toast";
import { CollapsibleList } from "./collapsible-list";

type QueuedMedia = {
  slot: string;
  key: string;
  bound?: MobileMediaTarget;
  info?: MobileMediaSlotInfo;
  attempted?: boolean;
} & ({ kind: "image"; file: RecordMediaPhoto } | {
  kind: "video";
  file: RecordVideo;
  cloud?: MobileVideoCloudReceipt | MobileVideoBrowserReceipt;
});

async function loadAllRecordMedia(
  api: NonNullable<ReturnType<typeof useSession>["api"]>,
  target: MobileMediaIdentity,
  signal?: AbortSignal,
) {
  const first = await api.recordMedia(target, 1, signal);
  const rows: MobileMediaPhoto[] = [...first.rows];
  let page = first.page;
  let hasMore = first.hasMore;
  while (hasMore) {
    if (signal?.aborted) throw Error("Đã hủy đọc hồ sơ ảnh.");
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
  defaultCollapsed = false,
  rentalTransaction = false,
  returnDocuments = false,
  onBusyChange,
  onPendingChange,
  onChanged,
}: {
  target: MobileMediaIdentity;
  title?: string;
  description?: string;
  slotFilter?: (slot: MobileMediaSlot) => boolean;
  readOnly?: boolean;
  allowVideo?: boolean;
  disabled?: boolean;
  defaultCollapsed?: boolean;
  rentalTransaction?: boolean;
  returnDocuments?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onPendingChange?: (pending: boolean) => void;
  onChanged?: () => void;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const cache = useQueryClient();
  const [expanded, setExpanded] = useState(!defaultCollapsed);
  const [uploadTab, setUploadTab] = useState<"quick" | "detail">("quick");
  const [savedExpanded, setSavedExpanded] = useState(false);
  const [pending, setPending] = useState<QueuedMedia[]>([]);
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [statusText, setStatusText] = useState("");
  const [error, setError] = useState("");
  const [expandedVideo, setExpandedVideo] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MobileMediaPhoto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const alive = useRef(true);
  const running = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const queueRef = useRef<QueuedMedia[]>([]);

  function updateQueue(next: QueuedMedia[]) {
    queueRef.current = next;
    setPending(next);
  }

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abortRef.current?.abort();
      queueRef.current.forEach(item => item.file.dispose());
      queueRef.current = [];
    };
  }, []);

  const isBusy = Boolean(busySlot) || deleting;
  const returnMedia = target.kind === "return" && !slotFilter;
  const deferred = target.kind === "return" || rentalTransaction;
  useEffect(() => {
    onBusyChange?.(isBusy || !onPendingChange && pending.length > 0);
    onPendingChange?.(pending.length > 0);
  }, [isBusy, pending.length, onBusyChange, onPendingChange]);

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

  const canWrite = Boolean(query.data) && !readOnly && query.data?.target.canWrite !== false;

  const groupedSlots = useMemo(() => {
    const allSlots = (query.data?.slots || []).filter((s) =>
      rentalTransaction ? isRentalTransactionSlot(s.slot) : slotFilter ? slotFilter(s) : true,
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
  }, [query.data?.slots, slotFilter, allowVideo, rentalTransaction]);

  const savedRows = useMemo(() => query.data?.rows ?? [], [query.data?.rows]);
  const savedTarget: MobileMediaTarget | undefined = query.data?.target;

  function invalidateAll() {
    void query.refetch();
    void cache.invalidateQueries({ queryKey: ["record-media"] });
    void cache.invalidateQueries({ queryKey: ["telegram"] });
    if (target.kind === "return") void cache.invalidateQueries({ queryKey: ["contract-photos-tab"] });
    onChanged?.();
  }

  function addPending(item: QueuedMedia) {
    updateQueue([...queueRef.current, item]);
  }

  function clearPending(item: QueuedMedia) {
    item.file.dispose();
    updateQueue(queueRef.current.filter(row => row !== item));
  }

  async function discardReturnFiles(items: QueuedMedia[]) {
    if (!api || running.current) return;
    running.current = true;
    setBusySlot("discard");
    setError("");
    let committed = 0;
    try {
      for (const item of items) {
        if (item.attempted) {
          const operation = item.kind === "video" ? videoOperation(target.id) : mediaOperation(target.entity, target.id);
          const result = await api.resolveWrite(item.key, operation);
          if (result.status === "committed") committed++;
        }
        if (!alive.current) return;
        clearPending(item);
      }
      if (committed) toast.success(`${committed} tệp đã được máy chủ lưu trước đó.`);
    } catch (cause) {
      if (alive.current) setError((cause as Error).message || "Chưa đối chiếu được tệp đã gửi. Kiểm tra mạng rồi thử lại.");
    } finally {
      running.current = false;
      if (alive.current) {
        setBusySlot(null);
        if (committed) invalidateAll();
      }
    }
  }

  async function pickAndUploadPhotos(baseSlot: MobileMediaSlot | null, camera: boolean, documents = false) {
    if (!api || !session || running.current || disabled || !canWrite) return;
    running.current = true;
    setBusySlot(baseSlot?.slot ?? "quick");
    setStatusText("Đang chuẩn bị ảnh…");
    setError("");
    const controller = new AbortController();
    abortRef.current = controller;
    let uploadedCount = 0;
    const occupied = new Set([...savedRows.map(row => row.slot), ...queueRef.current.map(row => row.slot)]);
    const prefix = rentalTransaction ? "rental" : `return-${target.referenceId}${documents ? "-document" : ""}`;
    let nextIndex = 1;
    const nextQuickSlot = () => {
      while (occupied.has(`${prefix}-${nextIndex}`)) nextIndex++;
      return `${prefix}-${nextIndex++}`;
    };
    try {
      await selectRecordMediaPhotos(camera, controller.signal, async (photo, index, total) => {
        if (deferred && alive.current && !controller.signal.aborted) {
          setStatusText(`Đang chuẩn bị ảnh ${index + 1}/${total}…`);
          const slot = !baseSlot ? nextQuickSlot() : isSignedContractPhoto(baseSlot.slot)
            ? nextSignedContractPhotoSlot([...occupied]) : nextPhotoInGroup(baseSlot.slot, [...occupied]);
          occupied.add(slot);
          addPending({slot, key: uuid.v4().toLowerCase(), kind: "image", file: photo, ...(target.kind === "return" ? {bound:savedTarget} : {})});
          return;
        }
        try {
          if (!alive.current || controller.signal.aborted) return;
          setStatusText(`Đang tải ảnh ${index + 1}/${total}…`);
          if (!baseSlot && savedTarget) {
            const slot = nextQuickSlot();
            const bytes = await photo.bytes();
            if (!alive.current || controller.signal.aborted) return;
            await api.uploadRecordMedia(savedTarget, slot, null, bytes, uuid.v4().toLowerCase());
            uploadedCount += 1;
            return;
          }
          let info = await api.mediaSlotInfo(target, baseSlot?.slot ?? nextQuickSlot(), controller.signal);
          while (info.photo) {
            occupied.add(info.slot);
            if (baseSlot && !info.nextSlot) throw Error(`Nhóm "${baseSlot.label}" đã đầy số lượng ảnh tối đa.`);
            info = await api.mediaSlotInfo(target, baseSlot ? info.nextSlot! : nextQuickSlot(), controller.signal);
          }
          const bytes = await photo.bytes();
          if (!alive.current || controller.signal.aborted) return;
          await api.uploadRecordMedia(info.target, info.slot, null, bytes, uuid.v4().toLowerCase());
          occupied.add(info.slot);
          uploadedCount += 1;
        } finally {
          photo.dispose();
        }
      });
      if (alive.current && uploadedCount > 0) {
        haptics.success();
        toast.success(`Đã lưu ${uploadedCount} ảnh.`);
      }
    } catch (cause) {
      if (alive.current && !controller.signal.aborted) {
        setError((cause as Error).message || "Chưa tải được ảnh.");
      }
    } finally {
      running.current = false;
      if (alive.current) {
        if (uploadedCount > 0) invalidateAll();
        else if (!baseSlot) void query.refetch();
        setBusySlot(null);
        setStatusText("");
      }
    }
  }

  async function prepareVideoUpload(info: MobileMediaSlotInfo, video: RecordVideo, key: string, signal: AbortSignal) {
    if (!api || !session) throw Error("Phiên đăng nhập đã thay đổi.");
    const config = await api.videoUploadConfig(info, key, signal);
    if (signal.aborted) throw Error("Đã hủy tải video.");
    let cloud: MobileVideoCloudReceipt | MobileVideoBrowserReceipt | undefined;
    if (config.direct && (await isDirectVideoCandidate(video))) {
      setStatusText("Đang kiểm tra tệp video…");
      const sha256 = await video.sha256();
      if (signal.aborted) throw Error("Đã hủy tải video.");
      const direct = await api.signDirectVideo(
        info,
        key,
        session.user.id,
        video.size,
        sha256,
        signal,
      );
      if (signal.aborted) throw Error("Đã hủy tải video.");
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
          signal,
        );
        if (signal.aborted) throw Error("Đã hủy tải video.");
        setStatusText("Đang xác minh video…");
        try {
          cloud = (
            await api.verifyDirectVideo(info, key, direct.ticket, signal)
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
      if (signal.aborted) throw Error("Đã hủy tải video.");
      setStatusText("Đang chuẩn hóa video…");
      const signed = await api.signRecordVideo(info, key);
      if (signal.aborted) throw Error("Đã hủy tải video.");
      cloud = await uploadSignedRecordVideo(
        video,
        signed,
        session.user.id,
        key,
        signal,
      );
    }
    return cloud;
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
    try {
      video = await selectRecordVideo(camera, controller.signal, 60, (percent) => {
        if (alive.current) setStatusText(`Đang xử lý video (${percent}%)…`);
      });
      if (!video || !alive.current) return;
      const key = uuid.v4().toLowerCase();
      if (deferred) {
        addPending({ slot: videoSlot.slot, key, kind: "video", file: video, bound: savedTarget });
        video = null;
        return;
      }
      setStatusText("Đang kiểm tra ô video…");
      const info = await api.mediaSlotInfo(target, videoSlot.slot, controller.signal);
      if (!alive.current) return;
      const cloud = await prepareVideoUpload(info, video, key, controller.signal);
      if (!alive.current) return;
      setStatusText("Đang lưu video vào hồ sơ…");
      await api.saveRecordVideo(info, cloud, key);
      if (alive.current) {
        haptics.success();
        toast.success("Đã lưu video vào hồ sơ.");
        invalidateAll();
      }
    } catch (cause) {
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

  async function chooseTransactionVideos() {
    if (!api || !session || running.current || disabled || !canWrite) return;
    const occupied = new Set([...savedRows.map(row => row.slot), ...queueRef.current.map(row => row.slot)]);
    const available = groupedSlots.videoSlots.filter(slot => !occupied.has(slot.slot));
    if (!available.length) return;
    running.current = true;
    setBusySlot("videos");
    setError("");
    setStatusText("Đang chuẩn bị video…");
    const controller = new AbortController();
    abortRef.current = controller;
    let index = 0;
    try {
      await selectContractVideos(available.length, controller.signal, file => {
        if (!alive.current) {
          file.dispose();
          return;
        }
        addPending({ slot: available[index++].slot, key: uuid.v4().toLowerCase(), kind: "video", file, ...(target.kind === "return" ? {bound:savedTarget} : {}) });
      }, percent => { if (alive.current) setStatusText(`Đang xử lý video (${percent}%)…`); });
    } catch (cause) {
      if (alive.current) setError((cause as Error).message || "Chưa chọn được video.");
    } finally {
      running.current = false;
      if (alive.current) {
        setStatusText("");
        setBusySlot(null);
      }
    }
  }

  async function saveTransaction() {
    if (!api || !canWrite || !savedTarget || disabled || running.current || !queueRef.current.length) return;
    running.current = true;
    setBusySlot("save");
    setError("");
    const controller = new AbortController();
    abortRef.current = controller;
    const items = [...queueRef.current];
    let saved = 0;
    try {
      for (const [index,item] of items.entries()) {
        if (!alive.current || controller.signal.aborted) break;
        setStatusText(`Đang lưu tệp ${index + 1}/${items.length}…`);
        if (item.kind === "image") {
          const bytes = await item.file.bytes();
          if (!alive.current || controller.signal.aborted) break;
          item.bound ??= savedTarget;
          item.attempted = true;
          await api.uploadRecordMedia(item.bound, item.slot, null, bytes, item.key);
        } else {
          const info = item.info ?? await api.mediaSlotInfo(target,item.slot,controller.signal);
          if (!alive.current || controller.signal.aborted) break;
          if (item.bound && info.target.snapshot !== item.bound.snapshot) throw Error("Hồ sơ lượt trả đã thay đổi. Kiểm tra xe và chọn lại tệp.");
          if (!item.info && info.photo) throw Error("Ô video này vừa được lưu trên thiết bị khác. Làm mới rồi chọn ô còn trống.");
          item.info = info;
          if (!item.cloud) {
            const timeout = setTimeout(() => controller.abort(), 240_000);
            try { item.cloud = await prepareVideoUpload(info, item.file, item.key, controller.signal); }
            finally { clearTimeout(timeout); }
          }
          if (!alive.current || controller.signal.aborted) break;
          item.attempted = true;
          await api.saveRecordVideo(info,item.cloud,item.key);
        }
        if (!alive.current) break;
        saved++;
        clearPending(item);
      }
      if (alive.current && saved === items.length) {
        haptics.success();
        toast.success(`Đã lưu ${saved} ảnh / video.`);
      }
      if (alive.current && controller.signal.aborted) setError("Quá thời gian tải. Các tệp chưa xác nhận vẫn được giữ để thử lại.");
    } catch (cause) {
      if (alive.current) setError((cause as Error).message || "Chưa lưu đủ tệp. Các tệp còn lại được giữ để thử lại.");
    } finally {
      running.current = false;
      if (alive.current) {
        invalidateAll();
        setStatusText("");
        setBusySlot(null);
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
      if (alive.current) {
        haptics.success();
        toast.success("Đã xóa tệp.");
        invalidateAll();
      }
    } catch (cause) {
      if (alive.current) {
        setError((cause as Error).message || "Chưa xóa được tệp.");
      }
    } finally {
      if (alive.current) setDeleting(false);
    }
  }

  const nextAvailableVideoSlot = useMemo(() => {
    const taken = new Set([...savedRows.map((r) => r.slot), ...pending.map(r=>r.slot)]);
    return groupedSlots.videoSlots.find((s) => !taken.has(s.slot)) || null;
  }, [groupedSlots.videoSlots, savedRows, pending]);

  const savedVideos = useMemo(
    () =>
      savedRows.filter(
        (r) =>
          r.kind === "video" &&
          groupedSlots.videoSlots.some((s) => s.slot === r.slot),
      ),
    [savedRows, groupedSlots.videoSlots],
  );

  const visibleImages = useMemo(() => {
    const allowedBases = new Set(groupedSlots.imageSlots.map((s) => photoBaseSlot(s.slot)));
    return savedRows.filter((r) => (rentalTransaction ? !/-video-[1-3]$/.test(r.slot) && isRentalTransactionSlot(r.slot) : r.kind === "image" && allowedBases.has(photoBaseSlot(r.slot))));
  }, [savedRows, groupedSlots.imageSlots, rentalTransaction]);
  const visibleImagesCount = new Set([...visibleImages.map(item=>item.slot), ...pending.filter(item=>item.kind==="image").map(item=>item.slot)]).size;
  const videoCount = new Set([...savedVideos.map(item=>item.slot), ...pending.filter(item=>item.kind==="video").map(item=>item.slot)]).size;
  const totalVisibleCount = visibleImagesCount + videoCount;
  const collapsedDescription = pending.length > 0
    ? `${pending.length} tệp chưa lưu. Chạm để xem.`
    : totalVisibleCount > 0
      ? `Đã lưu ${visibleImages.length} ảnh${savedVideos.length ? ` · ${savedVideos.length} video` : ""}. Chạm để xem / bổ sung.`
      : "Chưa có tệp. Chạm để chụp hoặc chọn thêm.";
  const transactionTabs = returnMedia || rentalTransaction;
  const quickReturn = transactionTabs && uploadTab === "quick";
  const renderImage = (photo: MobileMediaPhoto, caption: string) =>
    savedTarget && <PhotoGridCell key={photo.slot}>
      {photo.readable ? (
        <BillPhoto compact context="hồ sơ"
          previewSource={api!.recordMediaImageSource(savedTarget, photo, true)}
          source={api!.recordMediaImageSource(savedTarget, photo)}
          label={photo.label} caption={caption}
          onDelete={canWrite ? () => setDeleteTarget(photo) : undefined}
          deleteDisabled={disabled || isBusy} />
      ) : (
        <View style={{ padding: 8, borderRadius: 10, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.background, aspectRatio: 1, justifyContent: "center" }}>
          <Text style={{ color: theme.muted, fontSize: 11, textAlign: "center" }} numberOfLines={3}>{photo.blockedReason || photo.label}</Text>
        </View>
      )}
    </PhotoGridCell>;

  return (
    <Card style={{ gap: 12 }}>
      <Pressable
        accessibilityRole="button"
        onPress={() => setExpanded((v) => !v)}
        style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <Text
            accessibilityRole="header"
            style={{ color: theme.text, fontSize: 15.5, fontWeight: "800" }}
          >
            {title || savedTarget?.label || "Ảnh & video minh chứng"}
            {!rentalTransaction && totalVisibleCount > 0 ? ` (${totalVisibleCount} tệp)` : ""}
          </Text>
          {!!description && (
            <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
              {expanded ? description : collapsedDescription}
            </Text>
          )}
        </View>
        {expanded ? <ChevronUp size={18} color={theme.muted} /> : <ChevronDown size={18} color={theme.muted} />}
      </Pressable>

      {expanded && (
        <>
          {returnDocuments && <Text accessibilityRole="header" style={{ color: theme.text, fontWeight: "700" }}>Ảnh và video của lượt này</Text>}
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

          {transactionTabs && (
            <View style={{ flexDirection: "row", borderBottomWidth: 1, borderBottomColor: theme.border }}>
              {(["quick", "detail"] as const).map(tab => (
                <Pressable key={tab} accessibilityRole="tab" accessibilityState={{ selected: uploadTab === tab }} onPress={() => setUploadTab(tab)}
                  style={{ flex: 1, minHeight: 44, justifyContent: "center", padding: 8, borderBottomWidth: 3, borderBottomColor: uploadTab === tab ? theme.primary : "transparent" }}>
                  <Text style={{ textAlign: "center", color: uploadTab === tab ? theme.primary : theme.text, fontWeight: uploadTab === tab ? "700" : "400" }}>
                    {tab === "quick" ? "Tải nhanh / Hàng loạt" : "Tải ảnh chi tiết"}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}
          {quickReturn && query.data && (
            <View style={{ gap: 8 }}>
              {canWrite && (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  <Button size="sm" secondary icon={<ImagePlus size={14} color={theme.text} />} label="Chọn nhiều ảnh" disabled={disabled || isBusy} onPress={() => void pickAndUploadPhotos(null, false)} />
                  {Platform.OS !== "web" && <Button size="sm" secondary icon={<Camera size={14} color={theme.text} />} label="Chụp ảnh" disabled={disabled || isBusy} onPress={() => void pickAndUploadPhotos(null, true)} />}
                  {groupedSlots.videoSlots.length > 0 && <Button size="sm" secondary label="Chọn video" disabled={disabled || isBusy || !nextAvailableVideoSlot} onPress={() => {
                    if (deferred) void chooseTransactionVideos();
                    else if (nextAvailableVideoSlot) void pickAndUploadVideo(nextAvailableVideoSlot, false);
                  }} />}
                </View>
              )}
              <Text style={{ color: theme.muted, fontSize: 13 }}>{visibleImagesCount} ảnh · {videoCount} / {groupedSlots.videoSlots.length} video</Text>
              <Text style={{ color: theme.muted, fontSize: 13 }}>Chọn nhiều ảnh cùng lúc, không cần phân loại. Có thể lưu thiếu ảnh và bổ sung sau.</Text>
              {totalVisibleCount > 0 && <CollapsibleList collapse count={totalVisibleCount} title={`Xem ${totalVisibleCount} ảnh / video đã chọn và đã lưu`} summary="" expanded={savedExpanded} onExpandedChange={setSavedExpanded}>
                {visibleImagesCount > 0 && <PhotoGrid>
                  {visibleImages.map((photo, index) => renderImage(photo, `Ảnh ${index + 1}`))}
                  {pending.filter(item=>item.kind==="image").map(item=><PhotoGridCell key={item.key}>
                    <BillPhoto compact context="hồ sơ" source={{uri:item.file.uri}} label="Ảnh đã chọn" caption="Chưa lưu" />
                  </PhotoGridCell>)}
                </PhotoGrid>}
              </CollapsibleList>}
            </View>
          )}

          {pending.length > 0 && <View style={{ gap: 8 }}>
            <Text accessibilityLiveRegion="polite" style={{ color: theme.muted }}>Còn {pending.length} tệp mới chưa lưu — bấm «Lưu ảnh / video» để gắn vào hồ sơ.</Text>
            <Button size="sm" label="Lưu ảnh / video" loading={busySlot === "save"} disabled={disabled || isBusy || !canWrite} onPress={() => void saveTransaction()} />
            {target.kind === "return" && <Button size="sm" secondary label="Bỏ các tệp đang chờ" disabled={isBusy}
              onPress={() => void discardReturnFiles([...queueRef.current])} />}
            <CollapsibleList collapse count={pending.length} title="Tệp đã chọn" summary="Chưa lưu">
              {pending.map(item => <View key={item.key} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text style={{ flex: 1, color: theme.text }}>{groupedSlots.imageSlots.find(slot => photoBaseSlot(item.slot) === slot.slot)?.label || groupedSlots.videoSlots.find(slot => slot.slot === item.slot)?.label || (isSignedContractPhoto(item.slot) ? "Hợp đồng đã ký" : "Ảnh bổ sung")}</Text>
                <Button size="sm" secondary label="Bỏ tệp đã chọn" disabled={isBusy} onPress={() => {
                  if (target.kind === "return") void discardReturnFiles([item]);
                  else clearPending(item);
                }} />
              </View>)}
            </CollapsibleList>
          </View>}

          {!quickReturn && groupedSlots.imageSlots.filter(slot => !rentalTransaction || !/^rental-signed-/.test(slot.slot) && (!/^rental-document-/.test(slot.slot) || /^rental-document-[12]$/.test(slot.slot))).map((slot) => {
            const base = photoBaseSlot(slot.slot);
            const photos = savedRows.filter(
              (r) => r.kind === "image" && (photoBaseSlot(r.slot) === base || rentalTransaction && base === "rental-document-1" && isSignedContractPhoto(photoBaseSlot(r.slot))),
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
                <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "700" }}>
                  {slot.label}
                  {photos.length > 0 ? ` (${photos.length})` : ""}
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
                {savedTarget && photos.length > 0 && (
                  <PhotoGrid>
                    {photos.map((photo, idx) => renderImage(photo, `Ảnh ${idx + 1}`))}
                  </PhotoGrid>
                )}
              </View>
            );
          })}

          {allowVideo && groupedSlots.videoSlots.length > 0 && (!quickReturn || savedExpanded && savedVideos.length > 0) && (
            <View
              style={{
                gap: 8,
                paddingTop: 10,
                borderTopWidth: 1,
                borderTopColor: theme.border,
              }}
            >
              <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "700" }}>
                Video minh chứng ({savedVideos.length}/{groupedSlots.videoSlots.length} · tối đa 60s / 45 MB)
              </Text>
              {!quickReturn && canWrite && nextAvailableVideoSlot && (
                <View style={{ flexDirection: "row", gap: 8 }}>
                  {!rentalTransaction && !returnDocuments && Platform.OS !== "web" && (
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
                      if (deferred) void chooseTransactionVideos();
                      else void pickAndUploadVideo(nextAvailableVideoSlot, false);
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
          {returnDocuments && <CollapsibleList collapse count={1} title="Giấy tờ và hướng dẫn bổ sung (tuỳ chọn)" summary="">
            <Text accessibilityRole="header" style={{ color: theme.text, fontWeight: "700" }}>Hồ sơ hợp đồng & giấy tờ khách hàng</Text>
            <Text style={{ color: theme.muted }}>Có thể bỏ qua giấy tờ không áp dụng. CCCD, GPLX và ảnh xe đã có không cần tải lại.</Text>
            <CollapsibleList collapse count={1} title="Hồ sơ cần kiểm tra khi trả xe" summary="">
              {contractReturnGuide().map(item => <Text key={item} style={{ color: theme.muted }}>• {item}</Text>)}
            </CollapsibleList>
            <Text style={{ color: theme.text, fontWeight: "700" }}>Ảnh hồ sơ bổ sung · riêng với ảnh xe</Text>
            {savedTarget && <PhotoGrid>
              {savedRows.filter(photo => photo.kind === "image" && /-document-/.test(photo.slot)).map(photo => renderImage(photo, photo.label))}
            </PhotoGrid>}
            {canWrite && <Button size="sm" secondary label="Tải thêm loạt ảnh hồ sơ hợp đồng" disabled={disabled || isBusy}
              onPress={() => { void pickAndUploadPhotos(null, false, true); }} />}
          </CollapsibleList>}
        </>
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
