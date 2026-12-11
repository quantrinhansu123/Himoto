import { useCallback, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { uuid } from "expo";
import { Play, Trash2 } from "lucide-react-native";
import type { MobileMediaPhoto, MobileMediaTarget, MobileMediaTargets } from "../../../shared/mobile-record-media";
import { contractPhotoLabel, CONTRACT_CUSTOMER_PHOTO_SLOTS, isContractTransactionPhoto } from "../../../shared/contract-photos";
import { useCustomerPhotoCopy } from "@/hooks/use-customer-photo-copy";
import { useSession } from "@/providers/session";
import { useTheme } from "@/theme";
import { BillPhoto, PhotoGrid, PhotoGridCell } from "./bill-photo";
import { ConfirmEdit } from "./editor-sheet";
import { toast } from "./toast";
import { Button, Card, InlineError } from "./ui";
import { CollapsibleList } from "./collapsible-list";
import { InlineRecordMedia, loadAllRecordMedia } from "./inline-record-media";
import { RecordVideoPlayer } from "./record-video-player";

type GalleryFile = { target: MobileMediaTarget; photo: MobileMediaPhoto };

async function loadTargets(load: (page: number) => Promise<MobileMediaTargets>) {
  const targets: MobileMediaTarget[] = [];
  for (let page = 1; ; page++) {
    const response = await load(page);
    targets.push(...response.rows);
    if (!response.hasMore) return targets;
    if (page === 10000) throw Error("Danh sách ảnh vượt quá số trang có thể tải.");
  }
}

const DOCUMENT_GUIDE = [
  "Hợp đồng đủ thông tin, chữ ký, không tẩy xóa.",
  "Biên nhận thanh toán: CK công ty ghi họ tên khách + mã hợp đồng + ngày ký; CK cá nhân ghi họ tên khách; tiền mặt chụp tổng số tiền khách trả.",
  "Ảnh xe 4 góc + 1 video; ảnh bàn giao khách nhận xe rõ biển số, chìa khóa và mũ bảo hiểm.",
  "Ảnh 3 trang CCCD điện tử + GPLX trên VNeID. Nếu chưa có: CCCD bản cứng 2 mặt / hộ chiếu + GPLX 2 mặt.",
  "Thẻ sinh viên / vé máy bay khứ hồi nếu áp dụng giảm giá.",
  "Thông tin bổ sung tùy khách: ảnh danh bạ theo đầu số 03 / 09 / 08; đơn giao hàng Shopee / TikTok để đối chiếu địa chỉ nhà hiện tại; trang mạng xã hội và thông tin khác nếu cần.",
];

function RentalCustomerDocuments({ id, files, onCopied, onBusy }: {
  id: number; files: GalleryFile[]; onCopied: () => void; onBusy: (busy: boolean) => void;
}) {
  const theme = useTheme();
  const { api } = useSession();
  const copy = useCustomerPhotoCopy(id, { autoFinish: true, onComplete: async () => onCopied() });
  const slots = [...CONTRACT_CUSTOMER_PHOTO_SLOTS, { key: "driver-license", label: "GPLX chụp khi lập hợp đồng" }];
  const present = slots.flatMap(slot => {
    const item = files.find(row => row.photo.slot === slot.key);
    return item ? [{ ...item, label: slot.label }] : [];
  });
  useEffect(() => {
    onBusy(copy.busy);
    return () => onBusy(false);
  }, [copy.busy, onBusy]);
  return <>
    <Text style={{ color: theme.muted }}>{present.length} ảnh giấy tờ đã gắn với hợp đồng.</Text>
    {!!present.length && <PhotoGrid>
      {present.filter(row => row.photo.readable && api).map(({ target, photo, label }) => <PhotoGridCell key={photo.slot}>
        <BillPhoto compact context="hồ sơ" label={label} caption={label}
          source={api!.recordMediaImageSource(target, photo)} previewSource={api!.recordMediaImageSource(target, photo, true)} />
      </PhotoGridCell>)}
    </PhotoGrid>}
    {!!copy.error && <InlineError message={copy.error} />}
    {copy.receipt ? <Button size="sm" secondary label="Đã kiểm tra kết quả lấy giấy tờ" loading={copy.busy} onPress={() => void copy.acknowledge()} />
      : copy.key ? <Button size="sm" secondary label="Đối chiếu lấy giấy tờ với máy chủ" loading={copy.busy} onPress={() => void copy.resolve()} />
        : <Button size="sm" secondary label="Lấy thêm giấy tờ đã lưu ở hồ sơ khách" loading={copy.busy}
          onPress={() => { if (copy.checked) void copy.save(); else void copy.load(); }} />}
    <CollapsibleList collapse count={DOCUMENT_GUIDE.length} title="Danh mục hồ sơ theo từng trường hợp" summary="">
      {DOCUMENT_GUIDE.map(item => <Text key={item} style={{ color: theme.muted, lineHeight: 19 }}>• {item}</Text>)}
    </CollapsibleList>
  </>;
}

function SwapPhotos({ target, onBusy }: { target: MobileMediaTarget; onBusy: (key: string, busy: boolean) => void }) {
  const theme = useTheme();
  const { session } = useSession();
  const [open, setOpen] = useState(false);
  const [visited, setVisited] = useState(false);
  const [busy, setBusy] = useState(false);
  const id = String(target.id), swap = String(target.referenceId);
  const canAddFee = session?.user.permissions.includes("contracts.return");
  const reportBusy = useCallback((value: boolean) => {
    setBusy(value);
    onBusy(swap, value);
  }, [onBusy, swap]);
  useEffect(() => () => onBusy(swap, false), [onBusy, swap]);
  return <CollapsibleList collapse keepMounted count={1} title={`Bổ sung ảnh đổi xe · ${target.label.replace(/^Đổi xe · /, "")}`}
    summary="" expanded={open} onExpandedChange={value => { setOpen(value); if (value) setVisited(true); }}>
    {visited && <>
      <Button size="sm" secondary label="Phí thêm" disabled={!canAddFee || busy}
        onPress={() => router.push({ pathname: "/payment/[id]", params: { id, purpose: "extra", fromSwap: "1", swap } })} />
      {!canAddFee && <Text style={{ color: theme.muted }}>Tài khoản chưa có quyền ghi phiếu thu.</Text>}
      <InlineRecordMedia target={target} swapTransaction onBusyChange={reportBusy} />
      {busy && <Text style={{ color: theme.muted }}>Lưu ảnh và video trước khi kiểm tra và gửi Telegram.</Text>}
      <Button size="sm" label="Kiểm tra & gửi Telegram" disabled={busy}
        onPress={() => router.push({ pathname: "/contract-telegram/[id]", params: { id, event: `vehicle-swap:${id}:${swap}`, onlyEvent: "1" } })} />
    </>}
  </CollapsibleList>;
}

export function ContractPhotosTab({ id, active, onBusyChange }: {
  id: string; active: boolean; onBusyChange: (busy: boolean) => void;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const cache = useQueryClient();
  const [busyGroups, setBusyGroups] = useState<Record<string, boolean>>({});
  const [copyRevision, setCopyRevision] = useState(0);
  const [video, setVideo] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<GalleryFile | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const markBusy = useCallback((key: string, busy: boolean) => {
    setBusyGroups(current => !!current[key] === busy ? current : { ...current, [key]: busy });
  }, []);
  const rentalBusy = useCallback((busy: boolean) => markBusy("rental", busy), [markBusy]);
  const documentsBusy = useCallback((busy: boolean) => markBusy("documents", busy), [markBusy]);
  const hasPending = deleting || Object.values(busyGroups).some(Boolean);
  useEffect(() => onBusyChange(hasPending), [hasPending, onBusyChange]);

  const queryKey = ["contract-photos-tab", "gallery", api?.origin, session?.user.id, session?.user.storeId, session?.user.allStores, id];
  const gallery = useQuery({
    queryKey,
    enabled: !!api && active,
    staleTime: 15_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const [main, history] = await Promise.all([
        loadTargets(page => api!.mediaTargets("contracts", id, page, signal)),
        loadTargets(page => api!.mediaHistoryTargets(id, page, signal)),
      ]);
      const targets = [...new Map([...main, ...history].map(target => [target.kind + ":" + target.referenceId, target])).values()];
      const files: GalleryFile[] = [];
      for (let offset = 0; offset < targets.length; offset += 5) {
        const results = await Promise.all(targets.slice(offset, offset + 5).map(target => loadAllRecordMedia(api!, target, signal)));
        for (const result of results) {
          files.push(...result.rows.filter(photo => isContractTransactionPhoto(photo.slot) || photo.slot.startsWith("plate-"))
            .map(photo => ({ target: result.target, photo })));
        }
      }
      return { main, files: files.sort((a, b) => a.photo.slot < b.photo.slot ? -1 : a.photo.slot > b.photo.slot ? 1 : 0) };
    },
  });
  const rental = gallery.data?.main.find(target => target.kind === "rental");
  const swaps = gallery.data?.main.filter(target => target.kind === "swap") ?? [];
  const files = gallery.data?.files ?? [];

  function invalidateMedia() {
    setDeleteError("");
    return Promise.all([
      gallery.refetch(),
      cache.invalidateQueries({ queryKey: ["inline-record-media"] }),
      cache.invalidateQueries({ queryKey: ["record-media"] }),
      cache.invalidateQueries({ queryKey: ["telegram"] }),
    ]);
  }

  async function confirmDelete() {
    if (!api || !deleteTarget || deleting) return;
    const item = deleteTarget;
    setDeleting(true);
    setDeleteError("");
    try {
      const info = await api.mediaSlotInfo(item.target, item.photo.slot);
      if (info.photo) {
        if (info.photo.revision !== item.photo.revision) throw Error("Tệp vừa thay đổi. Làm mới ảnh rồi chọn lại.");
        await api.deleteRecordMedia(info, uuid.v4().toLowerCase());
      }
      if (video === item.photo.slot) setVideo("");
      setDeleteTarget(null);
      await invalidateMedia();
      toast.success("Đã xóa tệp khỏi hợp đồng.");
    } catch (cause) {
      setDeleteTarget(null);
      setDeleteError((cause as Error).message);
    } finally {
      setDeleting(false);
    }
  }

  const textStyle = { color: theme.muted, fontSize: 13, lineHeight: 19 };
  return <Card style={{ gap: 10 }}>
    <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 15, fontWeight: "700" }}>Ảnh thuê / trả xe</Text>
    <Text style={textStyle}>Ảnh/video được lưu riêng theo lúc thuê, giao xe và từng lượt trả/đổi xe. Dùng nút Xóa dưới từng tệp để bỏ ảnh/video đã lưu nhầm.</Text>
    <View style={{ alignItems: "flex-start" }}>
      <Button size="sm" secondary label="Làm mới ảnh" loading={gallery.isFetching} disabled={deleting} onPress={() => void invalidateMedia()} />
    </View>
    {gallery.isError && <InlineError message={gallery.error.message} />}
    {!!deleteError && <InlineError message={deleteError} />}
    {!!files.length && <PhotoGrid>
      {files.map(item => {
        const { target, photo } = item;
        const isVideo = /-video-[1-3]$/.test(photo.slot);
        const label = contractPhotoLabel(photo.slot);
        return <PhotoGridCell key={photo.slot} columns={2}>
          <View style={{ gap: 5, alignItems: "flex-start" }}>
            {api && photo.readable ? isVideo ? active && video === photo.slot
              ? <View style={{ width: "100%" }}><RecordVideoPlayer source={api.recordVideoSource(target, photo)} label={label} compact /></View>
              : <Pressable accessibilityRole="button" accessibilityLabel={`Phát ${label}`} onPress={() => setVideo(photo.slot)}
                  style={{ width: "100%", aspectRatio: 1, backgroundColor: "#15191d", borderRadius: 8, alignItems: "center", justifyContent: "center" }}>
                  <Play size={25} color="#FFFFFF" />
                </Pressable>
              : <View style={{ width: "100%" }}><BillPhoto compact context="hồ sơ" label={label}
                  source={api.recordMediaImageSource(target, photo)} previewSource={api.recordMediaImageSource(target, photo, true)} /></View>
              : <Text style={textStyle}>{photo.blockedReason}</Text>}
            <Text style={{ color: theme.text, fontSize: 12 }}>{label}</Text>
            {target.canWrite !== false && <Button size="sm" icon={<Trash2 size={14} color={theme.primaryText} />}
              label={isVideo ? "Xóa video" : "Xóa ảnh"} disabled={deleting} onPress={() => setDeleteTarget(item)} />}
          </View>
        </PhotoGridCell>;
      })}
    </PhotoGrid>}
    {rental && <InlineRecordMedia target={rental} rentalTransaction title="Tải ảnh khi thuê xe" onBusyChange={rentalBusy}
      description="Tải nhanh ảnh xe. Ảnh hợp đồng đã ký và bill chuyển khoản nằm ở tab Tải ảnh chi tiết. Lưu ảnh ở đây; gửi cả bộ Telegram ở bước cuối."
      rentalDocuments={<RentalCustomerDocuments key={copyRevision} id={rental.id} files={files} onBusy={documentsBusy}
        onCopied={() => { void invalidateMedia(); setCopyRevision(value => value + 1); }} />} />}
    {swaps.map(target => <SwapPhotos key={target.referenceId} target={target} onBusy={markBusy} />)}
    {deleteTarget && <ConfirmEdit title={deleteTarget.photo.kind === "video" ? "Xóa video?" : "Xóa ảnh?"}
      message={`Xóa "${contractPhotoLabel(deleteTarget.photo.slot)}" khỏi hợp đồng?`}
      confirmLabel={deleteTarget.photo.kind === "video" ? "Xóa video" : "Xóa ảnh"} busy={deleting}
      onCancel={() => setDeleteTarget(null)} onConfirm={() => void confirmDelete()} />}
  </Card>;
}
