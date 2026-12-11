import React, { useState } from "react";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { uuid } from "expo";
import { Camera, Film, RefreshCw, Trash2 } from "lucide-react-native";
import type { MobileMediaPhoto, MobileMediaTarget } from "../../../shared/mobile-record-media";
import { isRentalTransactionSlot } from "../../../shared/contract-photos";
import { useSession } from "@/providers/session";
import { haptics } from "@/lib/haptics";
import { dateTime, useTheme } from "@/theme";
import { BillPhoto, PhotoGrid, PhotoGridCell } from "./bill-photo";
import { ConfirmEdit } from "./editor-sheet";
import { toast } from "./toast";
import { Button, Card, InlineError, SkeletonList, StatusBadge } from "./ui";
import { CollapsibleList } from "./collapsible-list";
import { InlineRecordMedia } from "./inline-record-media";

export function ContractPhotosTab({ id, onBusyChange }: { id: string; onBusyChange?: (busy: boolean) => void }) {
  const { api, session } = useSession();
  const theme = useTheme();
  const cache = useQueryClient();
  const [historyMode, setHistoryMode] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ target: MobileMediaTarget; photo: MobileMediaPhoto } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const scope = [session?.user.id, session?.user.storeId, session?.user.allStores];

  const targetsQuery = useQuery({
    queryKey: ["contract-photos-tab", "targets", ...scope, id],
    queryFn: ({ signal }) => api!.mediaTargets("contracts", id, 1, signal),
    enabled: !!api,
    staleTime: 15_000,
    retry: false,
  });

  const historyQuery = useQuery({
    queryKey: ["contract-photos-tab", "history", ...scope, id],
    queryFn: ({ signal }) => api!.mediaHistoryTargets(id, 1, signal),
    enabled: !!api && historyMode,
    staleTime: 15_000,
    retry: false,
  });
  const activeTargets = historyMode ? historyQuery : targetsQuery;
  const targetRows = activeTargets.data?.rows ?? [];

  const galleryQueries = useQueries({
    queries: targetRows.map((target) => ({
      queryKey: [
        "contract-photos-tab",
        "gallery",
        ...scope,
        target.entity,
        target.id,
        target.kind,
        target.referenceId,
      ],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api!.recordMedia(target, 1, signal),
      enabled: !!api && showHistory,
      staleTime: 15_000,
      retry: false,
    })),
  });

  const isRefreshing =
    activeTargets.isFetching || galleryQueries.some((q) => q.isFetching);
  const rental = targetsQuery.data?.rows.find(target => target.kind === "rental");

  function refreshAll() {
    setDeleteError("");
    void activeTargets.refetch();
    void cache.invalidateQueries({queryKey:["inline-record-media", api?.origin, session?.user.id, "contracts", Number(id)]});
    if (showHistory) for (const q of galleryQueries) void q.refetch();
  }

  async function confirmInlineDelete() {
    if (!api || !deleteTarget || deleting) return;
    const item = deleteTarget;
    setDeleteTarget(null);
    setDeleting(true);
    setDeleteError("");
    try {
      const info = await api.mediaSlotInfo(
        { entity: item.target.entity, id: item.target.id, kind: item.target.kind, referenceId: item.target.referenceId },
        item.photo.slot,
      );
      if (info.photo) {
        await api.deleteRecordMedia(info, uuid.v4().toLowerCase());
      }
      haptics.success();
      toast.success("Đã xóa tệp khỏi hợp đồng.");
      void cache.invalidateQueries({ queryKey: ["record-media"] });
      void cache.invalidateQueries({ queryKey: ["telegram"] });
      refreshAll();
    } catch (cause) {
      setDeleteError((cause as Error).message || "Chưa xóa được tệp.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <View style={{ gap: 12 }}>
      <Card style={{ gap: 10 }}>
        <Text style={{ color: theme.text, fontSize: 15.5, fontWeight: "800" }}>
          Ảnh thuê / trả xe
        </Text>
        <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
          Ảnh và video được lưu riêng theo lúc thuê, giao xe, biển số và từng lượt trả / đổi xe. Chạm vào ảnh để phóng to hoặc dùng nút Xóa dưới từng tệp.
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            size="sm"
            secondary
            loading={isRefreshing}
            icon={<RefreshCw size={14} color={theme.text} />}
            label="Làm mới ảnh"
            onPress={refreshAll}
          />
          <Button
            size="sm"
            secondary
            label={
              historyMode
                ? "Ảnh lập, giao, trả & đổi xe"
                : "Gia hạn, phiếu & đổi pin"
            }
            onPress={() => setHistoryMode((v) => !v)}
          />
        </View>
      </Card>

      {activeTargets.isError && (
        <InlineError message={activeTargets.error.message} />
      )}

      {activeTargets.isPending && <SkeletonList count={2} lines={3} />}

      {!activeTargets.isPending && !activeTargets.isError && targetRows.length === 0 && (
        <Card style={{ gap: 10 }}>
          <Text style={{ color: theme.muted, fontSize: 14, lineHeight: 20 }}>
            {historyMode
              ? "Chưa có mục ảnh / video cho gia hạn, phiếu thu hoặc đổi pin."
              : "Chưa có mục ảnh nào cho hợp đồng này."}
          </Text>
          <Button
            size="sm"
            secondary
            icon={<Camera size={14} color={theme.text} />}
            label="Mở trình tải ảnh hồ sơ"
            onPress={() =>
              router.push({
                pathname: "/record-media/[entity]/[id]",
                params: { entity: "contracts", id },
              })
            }
          />
        </Card>
      )}

      {rental && <>
        <InlineRecordMedia target={rental} rentalTransaction title="Tải ảnh khi thuê xe" onBusyChange={onBusyChange}
          description="Tải nhanh ảnh xe. Ảnh hợp đồng đã ký và bill chuyển khoản nằm ở tab Tải ảnh chi tiết. Lưu ảnh ở đây; gửi cả bộ Telegram ở bước cuối." />
        <CollapsibleList collapse count={1} summary="" title="Giấy tờ và hướng dẫn bổ sung (tuỳ chọn)">
          <InlineRecordMedia target={rental} title="Ảnh hồ sơ bổ sung · riêng với ảnh xe" allowVideo={false}
            slotFilter={slot => /^rental-document-(?:[3-9]|[1-9][0-9]+)$/.test(slot.slot)} />
          <Button size="sm" secondary label="Lấy giấy tờ từ hồ sơ khách" onPress={() => router.push({ pathname: "/customer-photo-copy/[id]", params: { id } })} />
        </CollapsibleList>
      </>}

      <CollapsibleList key={String(historyMode)} title="Danh sách hồ sơ ảnh và video" count={targetRows.length}
        collapse expanded={showHistory} onExpandedChange={setShowHistory}
        summary={`${targetRows.length} lượt ghi nhận`}>
      {targetRows.map((target, index) => {
        const galleryQuery = galleryQueries[index];
        const gallery = galleryQuery?.data;
        const photos = gallery?.rows.filter(photo => target.kind !== "rental" || !isRentalTransactionSlot(photo.slot)) ?? [];
        const openUpload = () =>
          router.push({
            pathname: "/record-media/[entity]/[id]",
            params: {
              entity: "contracts",
              id,
              kind: target.kind,
              referenceId: String(target.referenceId),
            },
          });

        return (
          <Card
            key={`${target.kind}:${target.referenceId}`}
            style={{ gap: 10 }}
          >
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <Text
                style={{
                  color: theme.text,
                  fontSize: 15.5,
                  fontWeight: "800",
                  flex: 1,
                }}
              >
                {target.label}
              </Text>
              <StatusBadge
                status={photos.length > 0 ? "completed" : "pending"}
                label={
                  galleryQuery?.isPending
                    ? "Đang tải…"
                    : `${photos.length} tệp`
                }
              />
            </View>

            {galleryQuery?.isError && (
              <InlineError message={galleryQuery.error.message} />
            )}

            {galleryQuery?.isPending && (
              <Text style={{ color: theme.muted, fontSize: 13.5 }}>
                Đang tải ảnh đã lưu…
              </Text>
            )}

            {!galleryQuery?.isPending && !galleryQuery?.isError && photos.length === 0 && (
              <Text style={{ color: theme.muted, fontSize: 13.5 }}>
                Chưa có ảnh / video đã lưu cho mục này.
              </Text>
            )}

            {gallery && photos.length > 0 && (() => {
              const imageRows = photos.filter((p) => p.kind === "image");
              const videoRows = photos.filter((p) => p.kind !== "image");
              const canDelete = gallery.target.canWrite !== false;
              return (
                <View style={{ gap: 10 }}>
                  {!!deleteError && <InlineError message={deleteError} />}
                  {imageRows.length > 0 && (
                    <PhotoGrid>
                      {imageRows.map((photo) => (
                        <PhotoGridCell key={photo.slot}>
                          {photo.readable && api ? (
                            <BillPhoto
                              compact
                              context="hồ sơ"
                              previewSource={api.recordMediaImageSource(gallery.target, photo, true)}
                              source={api.recordMediaImageSource(gallery.target, photo)}
                              label={photo.label}
                              caption={photo.label}
                              onDelete={canDelete ? () => setDeleteTarget({ target: gallery.target, photo }) : undefined}
                              deleteDisabled={deleting}
                            />
                          ) : (
                            <View style={{ padding: 8, borderRadius: 10, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.background, aspectRatio: 1, justifyContent: "center" }}>
                              <Text style={{ color: theme.muted, fontSize: 11, textAlign: "center" }} numberOfLines={3}>
                                {photo.blockedReason || photo.label}
                              </Text>
                            </View>
                          )}
                        </PhotoGridCell>
                      ))}
                    </PhotoGrid>
                  )}
                  {videoRows.map((photo) => (
                    <View
                      key={photo.slot}
                      style={{
                        gap: 8,
                        borderTopWidth: 1,
                        borderTopColor: theme.border,
                        paddingTop: 10,
                      }}
                    >
                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <Text style={{ color: theme.text, fontSize: 14, fontWeight: "700", flex: 1 }}>
                          {photo.label}
                        </Text>
                        <Text style={{ color: theme.muted, fontSize: 12 }}>
                          {dateTime(photo.updatedAt)} · Video
                        </Text>
                      </View>
                      <View style={{ flexDirection: "row", gap: 8 }}>
                        <Button
                          size="sm"
                          equalWidth
                          secondary
                          icon={<Film size={14} color={theme.text} />}
                          label="Xem video"
                          onPress={() =>
                            router.push({
                              pathname: "/record-video/[id]",
                              params: {
                                id,
                                kind: target.kind,
                                referenceId: String(target.referenceId),
                                slot: photo.slot,
                              },
                            })
                          }
                        />
                        {canDelete && (
                          <Button
                            size="sm"
                            equalWidth
                            secondary
                            danger
                            icon={<Trash2 size={14} color={theme.danger} />}
                            label="Xóa"
                            disabled={deleting}
                            onPress={() => setDeleteTarget({ target: gallery.target, photo })}
                          />
                        )}
                      </View>
                    </View>
                  ))}
                </View>
              );
            })()}

            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                gap: 8,
                paddingTop: 4,
              }}
            >
              <Button
                size="sm"
                secondary
                icon={<Camera size={14} color={theme.text} />}
                label="Thêm / chụp ảnh & video"
                onPress={openUpload}
              />
              {gallery?.hasMore && (
                <Button
                  size="sm"
                  secondary
                  label="Xem tất cả ảnh mục này"
                  onPress={openUpload}
                />
              )}
            </View>
          </Card>
        );
      })}
      </CollapsibleList>
      {deleteTarget && (
        <ConfirmEdit
          title="Xóa tệp đã lưu?"
          message={`Xóa "${deleteTarget.photo.label}" khỏi hợp đồng? Hành động này không hoàn tác được.`}
          confirmLabel="Xóa tệp"
          busy={deleting}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => {
            void confirmInlineDelete();
          }}
        />
      )}
    </View>
  );
}
