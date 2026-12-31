import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
import { contractReturnGuide } from "../../../shared/contract-return-guide";
import { nextPhotoInGroup, photoBaseSlot } from "../../../shared/photo-slot-groups";
import { contractDocumentSlots, contractPhotoSlots, isRenewalPaymentEvidenceSlot, returnRefundQrSlot, isRentalTransactionSlot, isSignedContractPhoto, nextSignedContractPhotoSlot } from "../../../shared/contract-photos";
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

import { offlineScopeKey } from '@/lib/offline-policy';
import { offlineStatus } from '@/lib/offline-status';
import { activeWork } from '@/lib/active-work';
import { openTransactionPhotos, verifiedReturnPhoto, type ReturnPhotoStore } from '@/lib/return-photo-store';
import { PhotoProgress } from './photo-progress';
import { slowUplink, type TransferSample } from '../../../shared/photo-transfer';

type TransactionMediaGroup = "vehicle" | "evidence" | "documents";

type QueuedMedia = {
  group?: TransactionMediaGroup;
  expectedVideoRevision?: string | null;
  slot: string;
  key: string;
  bound?: MobileMediaTarget;
  info?: MobileMediaSlotInfo;
  attempted?: boolean;
  detectQr?: boolean;
  durable?: boolean;
} & ({ kind: "image"; file: RecordMediaPhoto } | {
  kind: "video";
  file: RecordVideo;
  cloud?: MobileVideoCloudReceipt | MobileVideoBrowserReceipt;
});

export async function loadAllRecordMedia(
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
    if (next.target.snapshot !== first.target.snapshot) throw Error('Hồ sơ ảnh vừa thay đổi. Làm mới để xem lại.');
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
  renewalTransaction = false,
  swapTransaction = false,
  onRenewalEvidence,
  detailPhotoSlots,
  rentalDocuments,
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
  renewalTransaction?: boolean;
  swapTransaction?: boolean;
  onRenewalEvidence?: (photo: MobileMediaPhoto | null) => void;
  detailPhotoSlots?: MobileMediaSlot[];
  rentalDocuments?: ReactNode;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const cache = useQueryClient();
  const [expanded, setExpanded] = useState(!defaultCollapsed);
  const [uploadTab, setUploadTab] = useState<"quick" | "detail">("quick");
  const [savedExpanded, setSavedExpanded] = useState(rentalTransaction);
  const [pending, setPending] = useState<QueuedMedia[]>([]);
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [meter,setMeter]=useState<{done:number;total:number;transfer?:TransferSample}|null>(null);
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

  const returnMedia = target.kind === "return" && !slotFilter;
  const contractTransaction = returnMedia && !defaultCollapsed || renewalTransaction || swapTransaction || rentalTransaction;
  const persistTransaction = contractTransaction && target.entity === "contracts" && (target.kind === "return" || target.kind === "rental" || target.kind === "swap" || target.kind === "renewal") && !readOnly && Platform.OS !== 'web';
  const photoScope = persistTransaction && api && session?.sessionId
    ? JSON.stringify([offlineScopeKey({origin:api.origin,user:session.user}),session.sessionId,target.kind,target.id,target.referenceId]) : '';
  const storeRef = useRef<ReturnPhotoStore | null>(null);
  const [restoredScope, setRestoredScope] = useState('');
  const [storeIssue, setStoreIssue] = useState('');
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [retryOpen, setRetryOpen] = useState(0);
  const restoringPhotos = restoredScope !== photoScope || restoreFailed;
  const isBusy = Boolean(busySlot) || deleting || restoringPhotos;
  const deferred = target.kind === "return" || rentalTransaction || renewalTransaction || swapTransaction || !!detailPhotoSlots;
  const phase = rentalTransaction ? "rental" : `${target.kind === "renewal" ? "renewal" : target.kind === "swap" ? "vehicle-swap" : "return"}-${target.referenceId}` as const;
  useEffect(() => {
    onBusyChange?.(Boolean(busySlot) || deleting || !onPendingChange && (pending.length > 0 || restoringPhotos));
    onPendingChange?.(restoringPhotos || pending.length > 0);
  }, [busySlot, deleting, restoringPhotos, pending.length, onBusyChange, onPendingChange]);
  useEffect(() => {
    if (!busySlot && !deleting) return;
    return activeWork.enterUpload();
  }, [busySlot, deleting]);

  const query = useQuery({
    queryKey: [
      "inline-record-media",
      api?.origin,
      session?.user.id,
      session?.user.storeId,
      session?.user.allStores,
      target.entity,
      target.id,
      target.kind,
      target.referenceId,
      detailPhotoSlots?.map(slot => slot.slot),
    ],
    queryFn: async ({ signal }) => {
      const targets = detailPhotoSlots && target.kind === 'plate'
        ? detailPhotoSlots.map(slot => ({ ...target, referenceId: Number(slot.slot.slice(6)) }))
        : [target];
      const loaded = await Promise.all(targets.map(identity => loadAllRecordMedia(api!, identity, signal)));
      return { target: loaded[0].target, targets: loaded.map(row => row.target),
        slots: detailPhotoSlots ?? loaded[0].slots, rows: loaded.flatMap(row => row.rows) };
    },
    enabled: Boolean(api && session && (!detailPhotoSlots || detailPhotoSlots.length)),
    staleTime: 30_000,
    gcTime: 300_000,
  });

  const canRestore = !!query.data?.target && query.data.target.canWrite !== false;
  const { id: orderId, referenceId: itemId, kind: mediaKind } = target;
  useEffect(() => {
    if (!photoScope || !canRestore || (restoredScope===photoScope && !restoreFailed)) return;
    let active = true;
    void (async () => {
      try {
        const store = await openTransactionPhotos(photoScope, {entity:'contracts',kind:mediaKind,id:orderId,referenceId:itemId});
        if (!active) return;
        storeRef.current = store;
        const rows = await store.restore();
        if (!active) { rows.forEach(row => row.file.dispose()); return; }
        updateQueue(rows.map(row => ({...row, durable:true})));
        setStoreIssue('');
        setRestoreFailed(false);
      } catch {
        if (!active) return;
        setRestoreFailed(!!storeRef.current);
        setStoreIssue(storeRef.current ? 'Chưa đọc được ảnh chờ lưu. Thử mở lại trước khi quyết toán.' :
          'Chưa mở được kho ảnh trên máy. Giữ màn hình đến khi lưu xong.');
      } finally {
        if (active) setRestoredScope(photoScope);
      }
    })();
    return () => { active = false; };
  }, [photoScope,canRestore,orderId,itemId,mediaKind,retryOpen,restoredScope,restoreFailed]);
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
  const evidence = detailPhotoSlots?.some(slot => isSignedContractPhoto(slot.slot));
  function matchesPhoto(slot: string, base: string) {
    return base === 'rental-document-1' && (isSignedContractPhoto(photoBaseSlot(slot))) || photoBaseSlot(slot) === base;
  }
  function photoTarget(slot: string) {
    if (detailPhotoSlots && target.kind === 'plate') {
      const ref = Number(photoBaseSlot(slot).slice(6));
      return query.data?.targets.find(row => row.referenceId === ref);
    }
    return savedTarget;
  }

  const renewalEvidence = renewalTransaction && !query.isError && query.data
    ? savedRows.find(row => row.kind === "image" && isRenewalPaymentEvidenceSlot(row.slot, target.referenceId)) ?? null
    : null;
  useEffect(() => {
    onRenewalEvidence?.(renewalEvidence);
  }, [onRenewalEvidence, renewalEvidence]);

  function invalidateAll() {
    void query.refetch();
    void cache.invalidateQueries({ queryKey: ["record-media"] });
    void cache.invalidateQueries({ queryKey: ["telegram"] });
    if (detailPhotoSlots) {
      void cache.invalidateQueries({ queryKey: ['inline-record-media'] });
      void cache.invalidateQueries({ queryKey: ['composer-media'] });
      void cache.invalidateQueries({ queryKey: ['contract-photos-tab'] });
    }
    if (contractTransaction || target.kind === "return") void cache.invalidateQueries({ queryKey: ["contract-photos-tab"] });
    onChanged?.();
  }

  function addPending(item: QueuedMedia) {
    updateQueue([...queueRef.current, item]);
  }

  function clearPending(item: QueuedMedia) {
    item.file.dispose();
    updateQueue(queueRef.current.filter(row => row !== item));
  }

  async function discardTransactionFiles(items: QueuedMedia[]) {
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
        if (item.durable) await storeRef.current!.remove(item.key);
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

  async function pickAndUploadPhotos(baseSlot: MobileMediaSlot | null, camera: boolean, group?: TransactionMediaGroup) {
    if (!api || !session || running.current || disabled || !canWrite) return;
    running.current = true;
    setBusySlot(baseSlot?.slot ?? "quick");
    setStatusText("Đang lấy ảnh từ thư viện hoặc máy ảnh…");
    setMeter({done:0,total:0});
    setError("");
    const controller = new AbortController();
    abortRef.current = controller;
    let uploadedCount = 0;
    const occupied = new Set([...savedRows.map(row => row.slot), ...queueRef.current.map(row => row.slot)]);
    const transactionPrefix = rentalTransaction ? "rental" : phase;
    const prefix = group === "evidence" || group === "documents" ? `${transactionPrefix}-document` : transactionPrefix;
    let nextIndex = 1;
    const nextQuickSlot = () => {
      while (occupied.has(`${prefix}-${nextIndex}`)) nextIndex++;
      return `${prefix}-${nextIndex++}`;
    };
    try {
      const available = detailPhotoSlots?.filter(slot => !occupied.has(slot.slot));
      await selectRecordMediaPhotos(camera, controller.signal, async (photo, index, total) => {
        if (deferred && alive.current && !controller.signal.aborted) {
          setStatusText(`Đang chuẩn bị ảnh ${index + 1}/${total}…`);
          let base = baseSlot?.slot;
          if (!base && detailPhotoSlots) {
            if (evidence) base = 'rental-document-1';
            else if (detailPhotoSlots.length === 1) base = detailPhotoSlots[0].slot;
            else if (!available || total > available.length) {
              photo.dispose();
              throw Error(`Còn ${available?.length ?? 0} ô ảnh. Chọn tối đa số tệp này.`);
            } else base = available[index].slot;
          }
          const slot = !base ? nextQuickSlot() : isSignedContractPhoto(base)
            ? nextSignedContractPhotoSlot([...occupied]) : nextPhotoInGroup(base, [...occupied]);
          occupied.add(slot);
          const item: QueuedMedia = { slot, group, key: uuid.v4().toLowerCase(), kind: "image", file: photo, bound: photoTarget(slot) };
          if (storeRef.current) {
            try { await storeRef.current.add(item); item.durable = true; }
            catch { if (alive.current) setStoreIssue('Máy chưa giữ được một số ảnh. Giữ màn hình đến khi lưu xong.'); }
          }
          if (!alive.current) { photo.dispose(); return; }
          addPending(item);
          return;
        }
        try {
          if (!alive.current || controller.signal.aborted) return;
          setStatusText(`Đang tải ảnh ${index + 1}/${total}…`);
          const report=(transfer:TransferSample)=>{if(alive.current)setMeter({done:index,total,transfer});};
          if (!baseSlot && savedTarget) {
            const slot = nextQuickSlot();
            const bytes = await photo.bytes();
            if (!alive.current || controller.signal.aborted) return;
            await api.uploadRecordMedia(savedTarget, slot, null, bytes, uuid.v4().toLowerCase(),report);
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
          await api.uploadRecordMedia(info.target, info.slot, null, bytes, uuid.v4().toLowerCase(),report);
          occupied.add(info.slot);
          uploadedCount += 1;
        } finally {
          photo.dispose();
        }
      },{limit:100,budget:group==='vehicle' && (!baseSlot || /^(?:rental|handover|return-\d+|vehicle-swap-\d+)-\d+$/.test(baseSlot.slot))
        ? (slowUplink()?280:400)*1024 : 2*1024*1024,preparing:(index,total)=>{
        if(alive.current && !controller.signal.aborted && (deferred || index===0)){
          setMeter({done:index,total});
          setStatusText(`Đang chuẩn bị ảnh ${index+1}/${total}…`);
        }
      }});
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
        setMeter(null);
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

  async function pickAndUploadVideo(videoSlot: MobileMediaSlot, camera: boolean, group?: TransactionMediaGroup) {
    if (!api || !session || running.current || disabled || !canWrite) return;
    running.current = true;
    setBusySlot(videoSlot.slot);
    setStatusText("Đang chuẩn bị video…");
    setError("");
    const controller = new AbortController();
    abortRef.current = controller;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let video = null as Awaited<ReturnType<typeof selectRecordVideo>>;
    try {
      video = await selectRecordVideo(camera, controller.signal, 60, (percent) => {
        if (alive.current) setStatusText(`Đang xử lý video (${percent}%)…`);
      });
      if (!video || !alive.current) return;
      // Start the 240s upload timeout only AFTER picking/recording/encoding completes.
      timeout = setTimeout(() => controller.abort(), 240_000);
      const key = uuid.v4().toLowerCase();
      if (deferred) {
        const previous = queueRef.current.find(item => item.slot === videoSlot.slot);
        if (previous?.attempted) throw Error("Đối chiếu lượt lưu trước khi thay video này.");
        if (previous) clearPending(previous);
        addPending({ slot: videoSlot.slot, group, key, kind: "video", file: video, bound: savedTarget,
          expectedVideoRevision: savedRows.find(row => row.slot === videoSlot.slot)?.revision ?? null });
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
        setMeter(null);
        setStatusText("");
      }
    }
  }

  async function chooseTransactionVideos(group?: TransactionMediaGroup) {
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
        addPending({ slot: available[index++].slot, group, key: uuid.v4().toLowerCase(), kind: "video", file,
          ...(deferred ? { bound: savedTarget } : {}) });
      }, percent => { if (alive.current) setStatusText(`Đang xử lý video (${percent}%)…`); });
    } catch (cause) {
      if (alive.current) setError((cause as Error).message || "Chưa chọn được video.");
    } finally {
      running.current = false;
      if (alive.current) {
        setMeter(null);
        setStatusText("");
        setBusySlot(null);
      }
    }
  }

  async function saveTransaction(group?: TransactionMediaGroup) {
    const items = queueRef.current.filter(item => !group || item.group === group);
    if (!api || !canWrite || !savedTarget || disabled || running.current || !items.length) return;
    running.current = true;
    setBusySlot("save");
    setError("");
    const controller = new AbortController();
    abortRef.current = controller;
    let saved = 0;
    const refundSlot = returnRefundQrSlot(target.referenceId);
    let hasRefundQr = savedRows.some(row => row.slot === refundSlot) || queueRef.current.some(row => row.slot === refundSlot);
    try {
      let cursor = 0;
      let failed: Error | undefined;
      const saveOne = async (item: QueuedMedia,index: number) => {
        setMeter({done:saved,total:items.length});
        setStatusText('Đang lưu tệp ' + (index+1) + '/' + items.length + '…');
        if (item.kind === "image") {
          item.bound ??= photoTarget(item.slot);
          if (!item.bound) throw Error('Chưa đối chiếu được ô ảnh. Làm mới trước khi lưu lại.');
          // Lost acknowledgements are resolved by the original request, never by slot alone.
          let proof = item.attempted ? (await api.mediaReceipt(item.key)).receipt : null;
          if (!proof) {
            if ((returnMedia || item.durable) && (item.bound.snapshot!==savedTarget.snapshot || item.bound.revision!==savedTarget.revision ||
                item.bound.referenceRevision!==savedTarget.referenceRevision)) throw Error('Hồ sơ đã thay đổi. Kiểm tra lại ảnh đang chờ trước khi tiếp tục.');
            const bytes = await item.file.bytes();
            if (!alive.current || controller.signal.aborted) return;
            if (!item.attempted) {
              item.detectQr = returnMedia && item.group === "vehicle" && /^return-\d+-\d+$/.test(item.slot) && !hasRefundQr;
              if (item.durable) await storeRef.current!.markSending(item);
              item.attempted = true;
            }
            if (!alive.current || controller.signal.aborted) return;
            proof = await api.uploadRecordMedia(item.bound, item.slot, null, bytes, item.key, transfer=>{
              if(alive.current) {
                setStatusText('Tệp ' + (index+1) + '/' + items.length + ' · Đã gắn ' + saved);
                setMeter({done:saved,total:items.length,transfer});
              }
            }, item.detectQr);
          }
          if ((returnMedia || item.durable) && (!session || !verifiedReturnPhoto(item,proof,session.user.id))) {
            throw Error('Ảnh hoặc hồ sơ đã thay đổi. Đối chiếu lại hồ sơ trước khi bỏ tệp đang chờ.');
          }
          if(proof.slot===refundSlot) hasRefundQr=true;
          if(item.durable) await storeRef.current!.remove(item.key);
        } else {
          const info = item.info ?? await api.mediaSlotInfo(target,item.slot,controller.signal);
          if (!alive.current || controller.signal.aborted) return;
          if (item.bound && info.target.snapshot !== item.bound.snapshot) throw Error("Hồ sơ của lượt này đã thay đổi. Kiểm tra và chọn lại tệp.");
          if (!item.info && (info.photo?.revision ?? null) !== (item.expectedVideoRevision ?? null)) throw Error("Video trong ô này đã thay đổi. Kiểm tra và chọn lại tệp.");
          item.info = info;
          if (!item.cloud) {
            const timeout = setTimeout(() => controller.abort(), 240_000);
            try { item.cloud = await prepareVideoUpload(info, item.file, item.key, controller.signal); }
            finally { clearTimeout(timeout); }
          }
          if (!alive.current || controller.signal.aborted) return;
          item.attempted = true;
          await api.saveRecordVideo(info,item.cloud,item.key);
        }
        if (!alive.current) return;
        saved++;
        clearPending(item);
      };
      const worker = async (secondary: boolean) => {
        while (!failed && alive.current && !controller.signal.aborted && cursor < items.length) {
          if (secondary && slowUplink()) return;
          const index = cursor++, item = items[index];
          try { await saveOne(item,index); }
          catch (cause) {
            const code = returnMedia ? ' · Mã ' + item.key.slice(0,8) : '';
            failed ??= Error('Tệp ' + (index+1) + code + ' · ' + ((cause as Error).message || 'Chưa xác nhận lưu.'));
          }
        }
      };
      const parallel = items.length>1 && items.every(item=>item.kind==='image');
      await Promise.all(parallel ? [worker(false),worker(true)] : [worker(false)]);
      if (failed) throw failed;
      if (alive.current && saved === items.length) {
        haptics.success();
        toast.success(detailPhotoSlots ? 'Đã lưu ảnh.' : `Đã lưu ${saved} ảnh / video.`);
      }
      if (alive.current && controller.signal.aborted) setError("Quá thời gian tải. Các tệp chưa xác nhận vẫn được giữ để thử lại.");
    } catch (cause) {
      if (alive.current) setError((cause as Error).message || "Chưa lưu đủ tệp. Các tệp còn lại được giữ để thử lại.");
    } finally {
      running.current = false;
      if (alive.current) {
        invalidateAll();
        setMeter(null);
        setStatusText("");
        setBusySlot(null);
      }
    }
  }

  const saveTransactionRef = useRef(saveTransaction);
  useEffect(() => {
    saveTransactionRef.current = saveTransaction;
  });
  useEffect(() => {
    let wasConnected = offlineStatus.get().connected;
    return offlineStatus.subscribe(() => {
      const nowConnected = offlineStatus.get().connected;
      const reconnected = !wasConnected && nowConnected;
      wasConnected = nowConnected;
      if (reconnected && !running.current && !disabled && canWrite && queueRef.current.some(item => item.attempted)) {
        void saveTransactionRef.current();
      }
    });
  }, [disabled, canWrite]);

  async function confirmDeleteSaved() {
    if (!api || !deleteTarget || deleting) return;
    const item = deleteTarget;
    setDeleteTarget(null);
    setDeleting(true);
    setError("");
    try {
      const info = await api.mediaSlotInfo(photoTarget(item.slot) ?? target, item.slot);
      if (!info.photo) {
        invalidateAll();
        return;
      }
      if (info.photo.revision !== item.revision) throw Error('Ảnh vừa thay đổi. Làm mới rồi chọn lại.');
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
    return savedRows.filter((r) => (rentalTransaction ? !/-video-[1-3]$/.test(r.slot) && isRentalTransactionSlot(r.slot) : r.kind === "image" && (
      allowedBases.has(photoBaseSlot(r.slot)) || evidence && isSignedContractPhoto(photoBaseSlot(r.slot)))));
  }, [savedRows, groupedSlots.imageSlots, rentalTransaction, evidence]);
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
  const renderImage = (photo: MobileMediaPhoto, caption: string, insideTile = false) => {
    const sourceTarget = photoTarget(photo.slot);
    if (!sourceTarget) return null;
    const preview = photo.readable ? (
        <BillPhoto compact context="hồ sơ"
          previewSource={api!.recordMediaImageSource(sourceTarget, photo, true)}
          source={api!.recordMediaImageSource(sourceTarget, photo)}
          label={photo.label} caption={caption}
          onDelete={!insideTile && canWrite && sourceTarget.canWrite !== false ? () => setDeleteTarget(photo) : undefined}
          deleteDisabled={disabled || isBusy} />
      ) : (
        <View style={{ padding: 8, borderRadius: 10, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.background, aspectRatio: 1, justifyContent: "center" }}>
          <Text style={{ color: theme.muted, fontSize: 11, textAlign: "center" }} numberOfLines={3}>{photo.blockedReason || photo.label}</Text>
        </View>
      );
    return insideTile ? preview : <PhotoGridCell key={photo.slot}>{preview}</PhotoGridCell>;
  };

  if (detailPhotoSlots) {
    const hasBase = (slot: MobileMediaSlot) => [...visibleImages, ...pending].some(row => matchesPhoto(row.slot, slot.slot));
    const nextEmpty = detailPhotoSlots.find(slot => !hasBase(slot));
    const visibleSlots = detailPhotoSlots.filter(slot => hasBase(slot) || slot === nextEmpty);
    const mediaDisabled = disabled || isBusy || !canWrite;
    const text = { color: theme.muted, fontSize: 12.5, lineHeight: 18 };
    return <Card style={{ gap: 10 }}>
      <Text accessibilityRole="header" style={{ color: theme.text, fontWeight: '700', fontSize: 15 }}>{title}</Text>
      {evidence && <Text style={text}>Bộ hợp đồng: {[...visibleImages, ...pending].filter(row => matchesPhoto(row.slot, 'rental-document-1')).length} ảnh. Có thể chọn nhiều ảnh cho bộ hợp đồng 4 tờ và bổ sung sau.</Text>}
      <Text style={text}>{evidence ? 'Không giới hạn số ảnh. Có thể tải thêm nhiều đợt.' : `Tối đa ${detailPhotoSlots.length} ảnh.`} Chọn nhiều ảnh từ thư viện. Chỉ gửi Telegram khi bấm Gửi toàn bộ ở bước cuối.</Text>
      <View style={{ alignItems: 'flex-start' }}>
        <Button size="sm" secondary label="Chọn nhiều ảnh" icon={<ImagePlus size={14} color={theme.text} />}
          disabled={mediaDisabled} onPress={() => void pickAndUploadPhotos(null, false)} />
      </View>
      {!!detailPhotoSlots.length && query.isPending ? <Text style={text}>Đang tải ảnh đã lưu…</Text> : <Text style={text}>{visibleImagesCount} ảnh</Text>}
      {query.isError && <View style={{ gap: 6 }}><InlineError message={query.error.message} />
        <Button size="sm" secondary label="Thử lại" onPress={() => void query.refetch()} /></View>}
      {visibleSlots.map(slot => {
        const originals = visibleImages.filter(row => matchesPhoto(row.slot, slot.slot));
        const selected = pending.filter(row => row.kind === 'image' && matchesPhoto(row.slot, slot.slot));
        const slotDisabled = mediaDisabled || photoTarget(slot.slot)?.canWrite === false;
        return <View key={slot.slot} style={{ gap: 6 }}>
          <Text style={{ color: theme.text, fontSize: 13, fontWeight: '700' }}>{slot.label}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            <Button size="sm" secondary label="Chụp ảnh" icon={<Camera size={14} color={theme.text} />}
              disabled={slotDisabled} onPress={() => void pickAndUploadPhotos(slot, true)} />
            <Button size="sm" secondary label="Chọn ảnh" icon={<ImagePlus size={14} color={theme.text} />}
              disabled={slotDisabled} onPress={() => void pickAndUploadPhotos(slot, false)} />
          </View>
          <Text style={text}>Có thể chọn nhiều ảnh cùng lúc hoặc chụp thêm, ảnh mới được thêm vào hồ sơ.</Text>
          {(originals.length > 0 || selected.length > 0) && <PhotoGrid>
            {originals.map(row => renderImage(row, row.label))}
            {selected.map(row => row.kind === 'image' && <PhotoGridCell key={row.key}>
              <BillPhoto compact context="hồ sơ" source={{ uri: row.file.uri }} label={slot.label} caption="Chưa lưu"
                deleteDisabled={isBusy} onDelete={() => void discardTransactionFiles([row])} />
            </PhotoGridCell>)}
          </PhotoGrid>}
        </View>;
      })}
      {meter&&!!statusText&&<PhotoProgress {...meter} label={statusText} phase={!meter.total?'library':meter.transfer?undefined:busySlot==='save'?'check':'prepare'}/>}
      {meter?.total===0&&<Button secondary label="Dừng chờ thư viện" onPress={()=>abortRef.current?.abort()}/>}
      {!meter&&!!statusText && <Text accessibilityLiveRegion="polite" style={text}>{statusText}</Text>}
      {!!error && <InlineError message={error} />}
      {pending.length > 0 && <View style={{ alignItems: 'flex-start', gap: 6 }}>
        <Text style={text}>Còn {pending.length} tệp mới chưa lưu. Bấm Lưu ảnh để gắn vào hồ sơ.</Text>
        <Button size="sm" label="Lưu ảnh" loading={busySlot === 'save'} disabled={mediaDisabled} onPress={() => void saveTransaction()} />
      </View>}
      {!!deleteTarget && <ConfirmEdit title="Xóa ảnh đã lưu?" message={deleteTarget.label} confirmLabel="Xóa tệp"
        busy={deleting} onCancel={() => setDeleteTarget(null)} onConfirm={() => void confirmDeleteSaved()} />}
    </Card>;
  }

  if (contractTransaction) {
    const mediaDisabled = disabled || isBusy || !canWrite;
    const persisted = (row: MobileMediaPhoto) => {
      if (row.kind !== "video" && !/-video-[1-3]$/.test(row.slot)) return renderImage(row, row.label);
      return <View key={row.slot} style={{ gap: 6 }}>
        <Text style={{ color: theme.text }}>{row.label}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {row.readable && <Button size="sm" secondary label={expandedVideo === row.slot ? "Ẩn video" : "Xem video"} onPress={() => setExpandedVideo(expandedVideo === row.slot ? null : row.slot)} />}
          {canWrite && <Button size="sm" secondary danger label="Xóa video" disabled={mediaDisabled} onPress={() => setDeleteTarget(row)} />}
        </View>
        {row.readable && expandedVideo === row.slot && savedTarget && <RecordVideoPlayer source={api!.recordVideoSource(savedTarget, row)} label={row.label} />}
        {!row.readable && <Text style={{ color: theme.muted }}>{row.blockedReason}</Text>}
      </View>;
    };
    const hint = (content: string) => <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>{content}</Text>;
    const heading = (content: string) => <Text accessibilityRole="header" style={{ color: theme.text, fontWeight: "700", fontSize: 15 }}>{content}</Text>;
    const imageHint = "Có thể chọn nhiều ảnh cùng lúc hoặc chụp thêm; ảnh mới được thêm vào hồ sơ.";
    const docLabel = "Ảnh hồ sơ bổ sung · riêng với ảnh xe";
    const bulkHint = "Không giới hạn số ảnh. Có thể tải thêm nhiều đợt. Chọn nhiều ảnh từ thư viện. Chỉ gửi Telegram khi bấm Gửi toàn bộ ở bước cuối.";
    const slotsFor = (slots: ReturnType<typeof contractPhotoSlots>): MobileMediaSlot[] => slots.map(({ key, label }) => ({
      slot: key, label, kind: /-video-[1-3]$/.test(key) ? "video" : "image",
    }));
    const documentSlots = slotsFor(contractDocumentSlots(phase));
    const namedDocuments = documentSlots.slice(0, renewalTransaction ? 1 : rentalTransaction ? 2 : 3);
    const vehiclePositions = slotsFor(contractPhotoSlots(phase)).filter(slot => /-(?:[1-6]|video-[1-3])$/.test(slot.slot));
    const isDocument = (slot: string) => slot.startsWith(`${phase}-document-`);
    const vehicleRows = savedRows.filter(row => rentalTransaction ? isRentalTransactionSlot(row.slot) : !isDocument(row.slot) || !renewalTransaction);
    const documentRows = savedRows.filter(row => isDocument(row.slot) || rentalTransaction && isSignedContractPhoto(photoBaseSlot(row.slot)));
    const fileList = (group: TransactionMediaGroup, rows: MobileMediaPhoto[]) => {
      const selected = pending.filter(item => item.group === group);
      const occupied = new Set([...rows.map(row => row.slot), ...selected.map(item => item.slot)]);
      const count = occupied.size;
      if (!count) return null;
      return <View style={{ gap: 8 }}>
        {selected.length > 0 && <View style={{ gap: 6 }}>
          <Button size="sm" label="Lưu ảnh / video" disabled={mediaDisabled} loading={busySlot === "save"} onPress={() => void saveTransaction(group)} />
          {!rentalTransaction && <Button size="sm" secondary label="Bỏ các tệp đang chờ" disabled={isBusy} onPress={() => void discardTransactionFiles(selected)} />}
        </View>}
        <CollapsibleList collapse count={count} title={`Xem ${count} ảnh / video đã chọn và đã lưu`} summary=""
          expanded={rentalTransaction && group === "vehicle" ? savedExpanded : undefined}
          onExpandedChange={rentalTransaction && group === "vehicle" ? setSavedExpanded : undefined}>
          {rentalTransaction && group === "vehicle" ? <PhotoGrid>
            {[...rows].sort((a, b) => a.slot.localeCompare(b.slot, 'en', { numeric: true })).map((row, index) => {
              const video = /-video-[1-3]$/.test(row.slot);
              return <PhotoGridCell key={row.slot} columns={2}>
                <View style={{ gap: 5 }}>
                  {heading(video ? `Video ${row.slot.split('-').at(-1)}` : `Ảnh ${index + 1}`)}
                  {video ? (row.readable && savedTarget ? expandedVideo === row.slot
                    ? <RecordVideoPlayer source={api!.recordVideoSource(savedTarget, row)} label={row.label} />
                    : <Button size="sm" secondary label="Phát video" onPress={() => setExpandedVideo(row.slot)} />
                    : hint(row.blockedReason || row.label)) : renderImage(row, '', true)}
                  {field({ slot: row.slot, kind: video ? "video" : "image", label: "" }, group)}
                  {canWrite && <Button size="sm" secondary danger label={video ? "Xóa video" : "Xóa ảnh"} disabled={mediaDisabled} onPress={() => setDeleteTarget(row)} />}
                </View>
              </PhotoGridCell>;
            })}
          </PhotoGrid> : <>
            {rows.filter(row => row.kind === "video" || /-video-[1-3]$/.test(row.slot)).map(persisted)}
            <PhotoGrid>{rows.filter(row => !/-video-[1-3]$/.test(row.slot)).map(persisted)}</PhotoGrid>
          </>}
          {selected.map(item => <View key={item.key} style={{ gap: 6 }}>
            {item.kind === "image" ? <BillPhoto compact context="hồ sơ" source={{ uri: item.file.uri }} label="Ảnh đã chọn" caption="Chưa lưu" />
              : expandedVideo === item.key
                ? <RecordVideoPlayer source={item.file.uri} label="Video đã chọn" />
                : <Button size="sm" secondary label="Xem video" onPress={() => setExpandedVideo(item.key)} />}
            {hint(`${item.kind === "video" ? vehiclePositions.find(slot => slot.slot === item.slot)?.label || "Video" : "Ảnh đã chọn"} · Chưa lưu`)}
            <Button size="sm" secondary label="Bỏ tệp đã chọn" disabled={isBusy} onPress={() => void discardTransactionFiles([item])} />
          </View>)}
        </CollapsibleList>
      </View>;
    };
    const field = (slot: MobileMediaSlot, group: TransactionMediaGroup) => {
      const video = slot.kind === "video";
      const pick = (camera: boolean) => video ? pickAndUploadVideo(slot, camera, group) : pickAndUploadPhotos(slot, camera, group);
      return <View key={slot.slot} style={{ gap: 6 }}>
        {!!slot.label && heading(slot.label)}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {Platform.OS !== "web" && <Button size="sm" secondary equalWidth label={video ? "Quay video" : "Chụp ảnh"}
            icon={<Camera size={14} color={theme.text} />} disabled={mediaDisabled} onPress={() => void pick(true)} />}
          <Button size="sm" secondary equalWidth label={video ? "Chọn video" : "Chọn ảnh"}
            icon={<ImagePlus size={14} color={theme.text} />} disabled={mediaDisabled} onPress={() => void pick(false)} />
        </View>
        {!video && hint(imageHint)}
      </View>;
    };
    const bulkImages = (label: string, group: TransactionMediaGroup) => <Button size="sm" secondary label={label}
      icon={<ImagePlus size={14} color={theme.text} />} disabled={mediaDisabled} onPress={() => void pickAndUploadPhotos(null, false, group)} />;
    const countImages = (group: TransactionMediaGroup, rows: MobileMediaPhoto[]) => new Set([
      ...rows.filter(row => !/-video-[1-3]$/.test(row.slot)).map(row => row.slot),
      ...pending.filter(item => item.group === group && item.kind === "image").map(item => item.slot),
    ]).size;
    return <Card style={{ gap: 14 }}>
      {renewalTransaction && <View style={{ gap: 10 }}>
        {heading("Ảnh giao dịch chuyển khoản / tiền mặt")}
        {hint("Bắt buộc lưu ảnh bill chuyển khoản hoặc biên nhận tiền mặt trước khi hoàn thành gia hạn đã thu tiền. Gia hạn chưa nhận tiền thì không bắt buộc.")}
        <Card style={{ gap: 10, padding: 10 }}>
          {heading("Bill thanh toán gia hạn")}
          {hint(bulkHint)}
          {bulkImages("Chọn nhiều ảnh", "evidence")}
          {hint(`${countImages("evidence", documentRows)} ảnh`)}
          {namedDocuments.map(slot => field(slot, "evidence"))}
          {fileList("evidence", documentRows)}
        </Card>
      </View>}
      {!swapTransaction && heading(title || "Ảnh trả xe và hồ sơ")}
      {description && hint(description)}
      {query.isPending && hint("Đang tải ảnh/video đã lưu…")}
      {restoringPhotos && !query.isPending && !query.isError && !restoreFailed && hint("Đang kiểm tra ảnh chờ trên máy…")}
      {!!storeIssue && <InlineError message={storeIssue} />}
      {restoreFailed && <Button secondary size="sm" label="Mở lại ảnh chờ lưu" onPress={() => setRetryOpen(n => n+1)} />}
      {returnMedia && hint('Đã gắn hồ sơ ' + savedRows.length + ' tệp · Chờ lưu ' + pending.length + ' tệp')}
      {pending.some(row=>row.durable) && hint('Ảnh chờ được giữ trên máy tối đa 24 giờ trong cùng phiên đăng nhập. Bấm lưu để đối chiếu và tiếp tục.')}
      {query.isError && <View style={{ gap: 8 }}>
        <InlineError message={'Chưa tải được danh sách tệp. ' + (query.error as Error).message} />
        <Button size="sm" secondary label="Thử lại" onPress={() => void query.refetch()} />
      </View>}
      {meter&&!!statusText&&<PhotoProgress {...meter} label={statusText} phase={!meter.total?'library':meter.transfer?undefined:busySlot==='save'?'check':'prepare'}/>}
      {meter?.total===0&&<Button secondary label="Dừng chờ thư viện" onPress={()=>abortRef.current?.abort()}/>}
      {!meter&&!!statusText && <Text accessibilityLiveRegion="polite" style={{ color: theme.primary }}>{statusText}</Text>}
      {!!error && <InlineError message={error} />}
      <Card style={{ gap: 10, padding: 10 }}>
        {heading(swapTransaction ? "Ảnh và video đổi xe" : "Ảnh và video của lượt này")}
        <View accessibilityRole="tablist" style={{ flexDirection: "row", borderBottomWidth: 1, borderBottomColor: theme.border }}>
          {(["quick", "detail"] as const).map(tab => <Pressable key={tab} accessibilityRole="tab" accessibilityState={{ selected: uploadTab === tab }}
            onPress={() => setUploadTab(tab)} style={{ flex: 1, minHeight: 44, justifyContent: "center", padding: 4, borderBottomWidth: 2, borderBottomColor: uploadTab === tab ? theme.primary : "transparent" }}>
            <Text style={{ textAlign: "center", fontSize: 13, color: uploadTab === tab ? theme.primary : theme.text, fontWeight: uploadTab === tab ? "700" : "400" }}>
              {tab === "quick" ? "Tải nhanh / Hàng loạt" : "Tải ảnh chi tiết"}
            </Text>
          </Pressable>)}
        </View>
        {uploadTab === "quick" ? <>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {bulkImages(swapTransaction ? "Chọn nhiều ảnh đổi xe" : "Chọn nhiều ảnh", "vehicle")}
            {Platform.OS !== "web" && <Button size="sm" secondary label="Chụp ảnh" icon={<Camera size={14} color={theme.text} />} disabled={mediaDisabled} onPress={() => void pickAndUploadPhotos(null, true, "vehicle")} />}
            <Button size="sm" secondary label="Chọn video" disabled={mediaDisabled || !nextAvailableVideoSlot} onPress={() => void chooseTransactionVideos("vehicle")} />
          </View>
          {hint(`${countImages("vehicle", vehicleRows)} ảnh · ${videoCount} / 3 video`)}
          {hint("Chọn nhiều ảnh cùng lúc, không cần phân loại. Có thể lưu thiếu ảnh và bổ sung sau.")}
        </> : <>
          {hint("Chỉ mở mục cần dùng. Các mục ảnh đều tuỳ chọn; ảnh đã chọn được giữ khi đổi tab.")}
          {(returnMedia || rentalTransaction) && <CollapsibleList collapse count={namedDocuments.length} title="Ảnh hợp đồng đã ký & bill chuyển khoản" summary="">
            {namedDocuments.map(slot => field(slot, "vehicle"))}
          </CollapsibleList>}
          <CollapsibleList collapse count={vehiclePositions.length} title="Chọn theo vị trí ảnh (tuỳ chọn)" summary="">
            {vehiclePositions.map(slot => field(slot, "vehicle"))}
          </CollapsibleList>
        </>}
        {fileList("vehicle", vehicleRows)}
      </Card>
      {!swapTransaction && <CollapsibleList collapse keepMounted={rentalTransaction} count={documentRows.length} title="Giấy tờ và hướng dẫn bổ sung (tuỳ chọn)" summary="">
        <Card style={{ gap: 10, padding: 10 }}>
          {heading("Hồ sơ hợp đồng & giấy tờ khách hàng")}
          {hint("Có thể bỏ qua giấy tờ không áp dụng. CCCD, GPLX và ảnh xe đã có không cần tải lại. Không giới hạn ảnh bổ sung; chỉ gửi cả bộ khi bấm Gửi toàn bộ Telegram ở bước cuối.")}
          {rentalTransaction ? rentalDocuments : <CollapsibleList collapse count={1} title={renewalTransaction ? "Hồ sơ gia hạn" : "Hồ sơ cần kiểm tra khi trả xe"} summary="">
            {(renewalTransaction ? [
              "Bắt buộc lưu ảnh bill chuyển khoản hoặc tiền mặt trước khi hoàn thành gia hạn đã thu tiền. Chỉ ghi khoản đã nhận; ngày hẹn trả mới và phí gia hạn phải khớp thỏa thuận.",
            ] : contractReturnGuide()).map(item => <Text key={item} style={{ color: theme.text, fontSize: 13, lineHeight: 19 }}>• {item}</Text>)}
          </CollapsibleList>}
          {heading(docLabel)}
          {(rentalTransaction ? documentRows.length ? namedDocuments : namedDocuments.slice(0, 1) : namedDocuments).map(slot => field(slot, "documents"))}
          {hint(bulkHint)}
          {bulkImages("Tải thêm loạt ảnh hồ sơ hợp đồng", "documents")}
          {hint(`${countImages("documents", documentRows)} ảnh`)}
          {fileList("documents", documentRows)}
        </Card>
      </CollapsibleList>}
      {deleteTarget && <ConfirmEdit title="Xóa tệp đã lưu?" message={`Xóa "${deleteTarget.label}" khỏi hồ sơ? Hành động này không hoàn tác được.`}
        confirmLabel="Xóa tệp" onCancel={() => setDeleteTarget(null)} onConfirm={() => void confirmDeleteSaved()} />}
    </Card>;
  }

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
              <InlineError message={'Chưa tải được danh sách tệp. ' + (query.error as Error).message} />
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
          {meter&&!!statusText&&<PhotoProgress {...meter} label={statusText} phase={!meter.total?'library':meter.transfer?undefined:busySlot==='save'?'check':'prepare'}/>}
      {meter?.total===0&&<Button secondary label="Dừng chờ thư viện" onPress={()=>abortRef.current?.abort()}/>}
      {!meter&&!!statusText && (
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
              onPress={() => void discardTransactionFiles([...queueRef.current])} />}
            <CollapsibleList collapse count={pending.length} title="Tệp đã chọn" summary="Chưa lưu">
              {pending.map(item => <View key={item.key} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text style={{ flex: 1, color: theme.text }}>{groupedSlots.imageSlots.find(slot => photoBaseSlot(item.slot) === slot.slot)?.label || groupedSlots.videoSlots.find(slot => slot.slot === item.slot)?.label || (isSignedContractPhoto(item.slot) ? "Hợp đồng đã ký" : "Ảnh bổ sung")}</Text>
                <Button size="sm" secondary label="Bỏ tệp đã chọn" disabled={isBusy} onPress={() => {
                  if (target.kind === "return") void discardTransactionFiles([item]);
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
              onPress={() => { void pickAndUploadPhotos(null, false, "documents"); }} />}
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
    const leaveUpload = activeWork.enterUpload();
    let prepared: Awaited<ReturnType<typeof preparePhoto>> | null = null;
    try {
      if (camera && !(await ImagePicker.requestCameraPermissionsAsync()).granted) {
        throw Error("Chưa cấp quyền Camera. Vui lòng chọn ảnh từ thư viện hoặc bật quyền Camera.");
      }
      const res = await (camera
        ? ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.9, exif: false })
        : ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.9, exif: false }));
      if (res.canceled || !res.assets?.[0]?.uri) return;
      prepared = await preparePhoto(res.assets[0].uri, undefined, (slowUplink() ? 280 : 400) * 1024);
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
      leaveUpload();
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
