import { PhotoProgress } from './photo-progress';
import { useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { uuid } from 'expo';
import { Camera, Film, ImagePlus, RotateCcw, Trash2, Video } from 'lucide-react-native';
import type { MobileDraftVehicle } from '@himoto/mobile-contract';
import type { useContractPhotos } from '@/hooks/use-contract-photos';
import {
  contractEvidenceSlots,
  contractPhotoSlots,
  isSignedContractPhoto,
} from '../../../shared/contract-photos';
import { photoBaseSlot } from '../../../shared/photo-slot-groups';
import { pendingContractPhotoLabel } from '@/lib/contract-photo-label';
import { useTheme } from '@/theme';
import { Button, Card, InlineError } from './ui';
import { BillPhoto, PhotoGrid, PhotoGridCell } from './bill-photo';
import { ChoiceField } from './form-fields';
import { useSession } from '@/providers/session';
import type { MobileMediaIdentity, MobileMediaPhoto } from '../../../shared/mobile-record-media';
import { RecordVideoPlayer } from './record-video-player';
import { ConfirmEdit } from './editor-sheet';

export type ContractPhotoMode = 'customer' | 'license' | 'plates' | 'vehicle' | 'evidence';

const ALL_VEHICLE_SLOTS = contractPhotoSlots('rental').filter(
  (s) => !s.key.includes('-video-'),
);
const VEHICLE_VIDEO_SLOTS = [
  { key: 'rental-video-1', label: 'Video tình trạng xe 1' },
  { key: 'rental-video-2', label: 'Video tình trạng xe 2' },
  { key: 'rental-video-3', label: 'Video tình trạng xe 3' },
];
const EVIDENCE_SLOTS = contractEvidenceSlots('rental');

export function ContractPhotoFields({
  photos,
  vehicles,
  disabled,
  mode,
  plates = false,
  foreign = false,
  canOcr,
  hint,
  composerId,
  customerId,
}: {
  photos: ReturnType<typeof useContractPhotos>;
  vehicles: MobileDraftVehicle[];
  disabled: boolean;
  mode?: ContractPhotoMode;
  plates?: boolean;
  foreign?: boolean;
  canOcr: boolean;
  hint?: string;
  composerId?: number;
  customerId?: number;
}) {
  const theme = useTheme();
  const { api, session } = useSession();
  const cache = useQueryClient();
  const [removing, setRemoving] = useState<MobileMediaPhoto | null>(null), [deleting, setDeleting] = useState(false);
  const [viewingVideo, setViewingVideo] = useState(''), [savedError, setSavedError] = useState('');
  const target: MobileMediaIdentity = customerId
    ? { entity: 'customers', id: customerId, kind: 'customer', referenceId: customerId }
    : { entity: 'contracts', id: composerId || 0, kind: 'rental', referenceId: composerId || 0 };
  const saved = useQuery({
    queryKey: ['composer-media', api?.origin, session?.user.id, session?.user.storeId, session?.user.allStores, composerId, customerId],
    enabled: !!(composerId || customerId) && !!api, retry: false, staleTime: customerId ? 0 : 30000, gcTime: customerId ? 0 : undefined,
    queryFn: async ({ signal }) => {
      const first = await api!.recordMedia(target, 1, signal);
      const rows = [...first.rows];
      let more = first.hasMore;
      for (let page = 2; more; page++) {
        const next = await api!.recordMedia(target, page, signal);
        if (next.target.snapshot !== first.target.snapshot) throw Error('Hồ sơ ảnh vừa thay đổi. Làm mới để xem lại.');
        rows.push(...next.rows);
        more = next.hasMore;
      }
      return rows;
    },
  });
  const savedRows = saved.data || [];
  async function deleteSaved() {
    if (customerId || !removing || deleting || !api) return;
    setDeleting(true);
    setSavedError('');
    try {
      const info = await api.mediaSlotInfo(target, removing.slot);
      if (info.photo?.revision !== removing.revision) throw Error('Tệp đã thay đổi. Làm mới rồi chọn lại.');
      await api.deleteRecordMedia(info, uuid.v4().toLowerCase());
      for (const queryKey of [['composer-media'], ['record-media'], ['contract-photos-tab'], ['telegram']]) {
        void cache.invalidateQueries({ queryKey });
      }
      setRemoving(null);
    } catch (cause) {
      setSavedError((cause as Error).message);
      setRemoving(null);
      void saved.refetch();
    } finally { setDeleting(false); }
  }
  const resolvedMode: ContractPhotoMode = mode ?? (plates ? 'plates' : 'evidence');
  const locked = disabled || photos.picking || photos.pickingVideo;

  const slots: { key: string; label: string }[] = (() => {
    switch (resolvedMode) {
      case 'customer':
        return foreign
          ? [
              { key: 'customer-id-front', label: 'Trang hộ chiếu / giấy tờ' },
              { key: 'customer-id-back', label: 'Trang bổ sung (nếu có)' },
            ]
          : [
              { key: 'customer-id-front', label: 'CCCD mặt trước' },
              { key: 'customer-id-back', label: 'CCCD mặt sau' },
            ];
      case 'license':
        return [{ key: 'driver-license', label: 'Giấy phép lái xe' }];
      case 'plates':
        return [
          { key: 'scan_plate', label: 'Biển số để tự chọn xe' },
          ...vehicles
            .filter((v) => v.id)
            .map((v) => ({ key: `plate-${v.id}`, label: `Biển số ${v.license || v.name}` })),
        ];
      case 'vehicle': {
        const filledKeys = new Set([...photos.photos, ...savedRows].map((p) => photoBaseSlot(p.slot)));
        let lastVisible = 5;
        ALL_VEHICLE_SLOTS.forEach((slot, idx) => {
          if (filledKeys.has(slot.key) && idx + 1 > lastVisible) {
            lastVisible = Math.min(ALL_VEHICLE_SLOTS.length - 1, idx + 1);
          }
        });
        return ALL_VEHICLE_SLOTS.slice(0, lastVisible + 1);
      }
      case 'evidence':
        return EVIDENCE_SLOTS;
    }
  })();

  const matchesSlot = (photoSlot: string, slotKey: string) => {
    if (slotKey === 'rental-document-1') {
      return isSignedContractPhoto(photoSlot) || photoBaseSlot(photoSlot) === 'rental-document-1';
    }
    const base = photoBaseSlot(photoSlot);
    if (customerId && base !== slotKey) return base === slotKey.replace(/^customer-/, '').replace('-', '_');
    return base === slotKey;
  };

  const sectionPhotos = photos.photos.filter((p) =>
    slots.some((s) => matchesSlot(p.slot, s.key)),
  );
  const sectionVideos = resolvedMode === 'vehicle' ? photos.videos : [];
  const savedImages = savedRows.filter(row => row.kind === 'image' && slots.some(slot => matchesSlot(row.slot, slot.key)));
  const savedVideos = resolvedMode === 'vehicle' ? savedRows.filter(row => row.kind === 'video' && /^rental-video-[1-3]$/.test(row.slot)) : [];

  const title = (() => {
    switch (resolvedMode) {
      case 'customer':
        return foreign ? 'Chụp hộ chiếu · Tự điền bằng AI' : 'Chụp CCCD · Tự điền bằng AI';
      case 'license':
        return 'Chụp GPLX · Tự điền bằng AI';
      case 'plates':
        return 'Chụp biển số · Tự chọn xe bằng AI';
      case 'vehicle':
        return 'Ảnh xe 4 góc, toàn cảnh & video';
      case 'evidence':
        return 'Ảnh hợp đồng đã ký & bill chuyển khoản';
    }
  })();

  const description =
    hint ??
    (() => {
      switch (resolvedMode) {
        case 'customer':
          return composerId ? 'Tối đa 2 ảnh. Chọn nhiều ảnh từ thư viện. Chỉ gửi Telegram khi bấm Gửi toàn bộ ở bước cuối.' : 'Tối đa 2 ảnh mỗi mục. Chọn nhiều ảnh từ thư viện hoặc chụp từng mặt. Chỉ gửi Telegram khi bấm Gửi toàn bộ ở bước cuối.';
        case 'license':
          return composerId ? 'Tối đa 1 ảnh. Chọn nhiều ảnh từ thư viện. Chỉ gửi Telegram khi bấm Gửi toàn bộ ở bước cuối.' : 'Chụp hoặc chọn ảnh giấy phép lái xe để AI tự điền số và ngày cấp.';
        case 'plates':
          return composerId ? 'Tối đa 2 ảnh. Chọn nhiều ảnh từ thư viện. Chỉ gửi Telegram khi bấm Gửi toàn bộ ở bước cuối.' : 'Quét biển số chỉ tự chọn khi kho có đúng một xe khớp. Ảnh chưa đối chiếu vẫn được giữ trong bản nháp.';
        case 'vehicle':
          return 'Không giới hạn số ảnh. Có thể tải thêm nhiều đợt. Tối đa 3 video; mỗi video tối đa 60 giây / 45 MB. Chỉ gửi Telegram khi bấm Gửi toàn bộ ở bước cuối.';
        case 'evidence':
          return composerId ? 'Không giới hạn số ảnh. Có thể tải thêm nhiều đợt. Chọn nhiều ảnh từ thư viện. Chỉ gửi Telegram khi bấm Gửi toàn bộ ở bước cuối.' : 'Chụp hợp đồng giấy đã ký và bill CK / tổng tiền mặt. Lưu cùng bản nháp, gửi Telegram khi bấm Gửi toàn bộ.';
      }
    })();

  const hasBulkPhotos =
    (!composerId && resolvedMode === 'customer') || resolvedMode === 'vehicle' || resolvedMode === 'evidence';
  const showOcrFeedback =
    resolvedMode === 'customer' || resolvedMode === 'license' || resolvedMode === 'plates';

  return (
    <Card style={{ gap: 12 }}>
      <View style={{ gap: 4 }}>
        <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: '800' }}>
          {title}
        </Text>
        {!!composerId && resolvedMode === 'evidence' && <Text style={{ color: theme.muted, fontSize: 13 }}>
          Bộ hợp đồng: {[...sectionPhotos, ...savedImages].filter(row => matchesSlot(row.slot, 'rental-document-1')).length} ảnh. Có thể chọn nhiều ảnh cho bộ hợp đồng 4 tờ và bổ sung sau.
        </Text>}
        {(!composerId || hasBulkPhotos) && <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>{description}</Text>}
      </View>
      {!!(savedError || saved.error) && <InlineError message={savedError || saved.error!.message} />}

      {photos.picking&&<View style={{gap:8}}>
        <PhotoProgress {...photos.pickStage}/>
        {(photos.pickStage.phase==='library'||photos.pickStage.phase==='check')&&<Button secondary size="sm" label="Dừng chờ ảnh" onPress={photos.stopWaiting}/>}
      </View>}
      {hasBulkPhotos && (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {hasBulkPhotos && (
              <Button
                size="sm"
                equalWidth={resolvedMode === 'vehicle'}
                secondary
                icon={<ImagePlus size={15} color={theme.text} />}
                label="Chọn nhiều ảnh"
                disabled={locked || photos.reading}
                loading={photos.picking}
                onPress={() => {
                  const targetKeys =
                    resolvedMode === 'vehicle'
                      ? ALL_VEHICLE_SLOTS.map((s) => s.key)
                      : composerId && resolvedMode === 'evidence' ? ['rental-document-1'] : slots.map((s) => s.key);
                  void photos.pickMany(targetKeys);
                }}
              />
            )}
            {resolvedMode === 'vehicle' && (
              <Button
                size="sm"
                equalWidth
                secondary
                icon={<Video size={15} color={theme.text} />}
                label="Chọn video"
                disabled={locked || sectionVideos.length + savedVideos.length >= 3}
                loading={photos.pickingVideo}
                onPress={() => {
                  void photos.pickVideo(undefined, false);
                }}
              />
            )}
          </View>
          <Text style={{ color: theme.muted, fontSize: 12.5 }}>
            {resolvedMode === 'vehicle'
              ? `${sectionPhotos.length + savedImages.length} ảnh · ${sectionVideos.length + savedVideos.length} / 3 video`
              : `${sectionPhotos.length + savedImages.length} ảnh${composerId ? '' : ' đã chọn'}`}
          </Text>
        </View>
      )}

      {!!customerId && savedImages.length>0 && <Text style={{ color: theme.muted }}>Ảnh đã lưu trong hồ sơ khách. Khi lưu hợp đồng, hệ thống tự bổ sung giấy tờ còn thiếu.</Text>}
      {!!customerId && saved.isError && <InlineError message="Chưa tải được ảnh giấy tờ đã lưu của khách." />}
      {showOcrFeedback && (
        <>
          {!!photos.error && <InlineError message={photos.error} />}
          {!!photos.notice && (
            <Text accessibilityLiveRegion="polite" style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
              {photos.notice}
            </Text>
          )}
          {photos.reading && (
            <Button size="sm" secondary label="Bỏ qua AI" onPress={photos.skip} />
          )}
        </>
      )}

      {!showOcrFeedback && !!photos.error && <InlineError message={photos.error} />}

      {slots.map((slot) => {
        const slotRows = photos.photos.filter((p) => matchesSlot(p.slot, slot.key));
        const scanBlocked =
          resolvedMode === 'plates' &&
          slot.key === 'scan_plate' &&
          !vehicles.some((v) => !v.id);
        return (
          <View
            key={slot.key}
            style={{
              gap: 8,
              paddingTop: 10,
              borderTopWidth: 1,
              borderTopColor: theme.border,
            }}
          >
            <Text style={{ color: theme.text, fontSize: 14, fontWeight: '700' }}>
              {slot.label}
              {!composerId && slotRows.length > 0 ? ` (${slotRows.length})` : ''}
            </Text>
            {savedImages.filter(row => row.readable && matchesSlot(row.slot, slot.key)).map(row => <BillPhoto key={row.slot}
              compact context="hợp đồng" source={api!.recordMediaImageSource(target, row)} label={slot.label}
              onDelete={disabled || customerId ? undefined : () => setRemoving(row)} deleteDisabled={locked || deleting} />)}
            {scanBlocked && (
              <Text style={{ color: theme.warning, fontSize: 12.5, lineHeight: 18 }}>
                Bấm “Thêm xe” tạo dòng trống trước khi quét biển số mới, hoặc chọn ô biển số của xe đã chọn bên dưới.
              </Text>
            )}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {Platform.OS !== 'web' && (
                <Button
                  size="sm"
                  equalWidth
                  secondary
                  icon={<Camera size={15} color={theme.text} />}
                  label="Chụp ảnh"
                  disabled={locked || photos.reading || scanBlocked}
                  onPress={() => {
                    void photos.pick(slot.key, true);
                  }}
                />
              )}
              <Button
                size="sm"
                equalWidth
                secondary
                icon={<ImagePlus size={15} color={theme.text} />}
                label="Chọn ảnh"
                disabled={locked || photos.reading || scanBlocked}
                onPress={() => {
                  void photos.pick(slot.key, false);
                }}
              />
            </View>
            {!!composerId && <Text style={{ color: theme.muted, fontSize: 12 }}>
              Có thể chọn nhiều ảnh cùng lúc hoặc chụp thêm, ảnh mới được thêm vào hồ sơ.
            </Text>}
            {slotRows.length > 0 && (
              <PhotoGrid>
                {slotRows.map((row, index) => (
                  <PhotoGridCell key={row.id}>
                    <BillPhoto
                      compact
                      context="hợp đồng"
                      source={{ uri: row.photo.uri }}
                      label={`${slot.label} · ảnh ${index + 1}`}
                      caption={slotRows.length > 1 ? `Ảnh ${index + 1}` : slot.label}
                      onDelete={() => { void photos.remove(row.id); }}
                      deleteDisabled={locked}
                    />
                  </PhotoGridCell>
                ))}
              </PhotoGrid>
            )}
            {slotRows.length > 0 && (resolvedMode === 'plates' || (showOcrFeedback && canOcr)) && (
              <View style={{ gap: 8 }}>
                {slotRows.map((row, index) => {
                  const rowLabel = pendingContractPhotoLabel(row.slot, vehicles);
                  return (
                    <View key={`ctrl:${row.id}`} style={{ gap: 6 }}>
                      {resolvedMode === 'plates' && vehicles.some((v) => v.id) && (
                        <ChoiceField
                          label={`Gắn xe cho ${rowLabel}`}
                          value={photoBaseSlot(row.slot).replace('plate-', '')}
                          choices={vehicles
                            .filter((v) => v.id)
                            .map((v) => ({ value: v.id, label: v.license || v.name }))}
                          disabled={locked || photos.reading}
                          onChange={(vehicleId) => {
                            void photos.bind(row.id, vehicleId);
                          }}
                        />
                      )}
                      {showOcrFeedback && canOcr && (
                        <Button
                          size="sm"
                          secondary
                          icon={<RotateCcw size={14} color={theme.text} />}
                          label={slotRows.length > 1 ? `Đọc lại AI · ảnh ${index + 1}` : 'Đọc lại AI'}
                          disabled={locked || photos.reading}
                          onPress={() => {
                            void photos.read(row);
                          }}
                        />
                      )}
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        );
      })}

      {resolvedMode === 'vehicle' && (
        <View style={{ gap: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: theme.border }}>
          <Text style={{ color: theme.text, fontSize: 14.5, fontWeight: '800' }}>
            {!composerId && `Video tình trạng xe (${sectionVideos.length}/3)`}
          </Text>
          {VEHICLE_VIDEO_SLOTS.map((slot) => {
            const vid = sectionVideos.find((v) => v.slot === slot.key);
            const savedVideo = savedVideos.find(row => row.slot === slot.key);
            return (
              <View
                key={slot.key}
                style={{
                  gap: 8,
                  padding: 10,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.border,
                  backgroundColor: theme.background,
                }}
              >
                <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '700' }}>
                  {slot.label}
                </Text>
                {savedVideo?.readable && (viewingVideo === savedVideo.slot
                  ? <RecordVideoPlayer source={api!.recordVideoSource(target, savedVideo)} label={slot.label} />
                  : <Button size="sm" secondary label="Xem video" onPress={() => setViewingVideo(savedVideo.slot)} />)}
                {savedVideo && !disabled && <Button size="sm" secondary danger label="Xóa video" onPress={() => setRemoving(savedVideo)} />}
                {vid ? (
                  <>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Film size={18} color={theme.primary} />
                      <Text style={{ color: theme.text, fontSize: 13, flex: 1 }}>
                        {vid.video.name} · {(vid.video.size / (1024 * 1024)).toFixed(1)} MB
                        {vid.video.duration ? ` · ${Math.round(vid.video.duration)}s` : ''}
                      </Text>
                    </View>
                    <Button
                      size="sm"
                      secondary
                      danger
                      icon={<Trash2 size={14} color={theme.danger} />}
                      label="Bỏ video"
                      disabled={locked}
                      onPress={() => { void photos.removeVideo(vid.id); }}
                    />
                  </>
                ) : !savedVideo && (
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    {Platform.OS !== 'web' && (
                      <Button
                        size="sm"
                        equalWidth
                        secondary
                        icon={<Video size={15} color={theme.text} />}
                        label="Quay video"
                        disabled={locked}
                        onPress={() => {
                          void photos.pickVideo(slot.key, true);
                        }}
                      />
                    )}
                    <Button
                      size="sm"
                      equalWidth
                      secondary
                      icon={<Film size={15} color={theme.text} />}
                      label="Chọn video"
                      disabled={locked}
                      onPress={() => {
                        void photos.pickVideo(slot.key, false);
                      }}
                    />
                  </View>
                )}
              </View>
            );
          })}
        </View>
      )}
      {removing && <ConfirmEdit title="Xóa tệp đã lưu?" message={removing.label} confirmLabel="Xóa tệp"
        busy={deleting} onCancel={() => setRemoving(null)} onConfirm={() => void deleteSaved()} />}
    </Card>
  );
}
