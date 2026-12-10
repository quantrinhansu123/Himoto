import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { uuid } from 'expo';

import type { MobileDraftVehicle } from '@himoto/mobile-contract';
import type { MobileVideoCloudReceipt } from '../../../shared/mobile-video';
import type { MobileVideoBrowserReceipt } from '../../../shared/mobile-video-upload';
import { pendingContractPhotoLabel } from '@/lib/contract-photo-label';
import type { useContractPhotos } from '@/hooks/use-contract-photos';
import { useSession } from '@/providers/session';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { uploadSignedRecordVideo } from '@/lib/record-video';
import { isDirectVideoCandidate, putDirectRecordVideo } from '@/lib/direct-record-video';
import { ApiError } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { useTheme } from '@/theme';
import { Button, Card, InlineError } from './ui';
import { BillPhoto, PhotoGrid, PhotoGridCell } from './bill-photo';
import { toast } from './toast';
import { orderContractPhotoUploads } from '../../../shared/mobile-contract-photo-order';

/**
 * Auto-uploads all contract photos & videos immediately (matching Web ContractComposer),
 * silently copies customer identity photos if `copyAfter` is set, and continues directly
 * to the next step without blocking behind a giant slideshow or extra ConfirmEdit popup.
 * Only pauses with a compact 3-column thumbnail grid of remaining files if an error occurs.
 */
export function ContractPhotoSave({
  contractId,
  copyAfter,
  documents,
  vehicles,
  onClose,
  onComplete,
}: {
  contractId: number;
  revision?: string;
  copyAfter: boolean;
  documents: ReturnType<typeof useContractPhotos>;
  vehicles: MobileDraftVehicle[];
  onClose: () => void;
  onComplete: () => Promise<void>;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const alive = useRef(true);
  const running = useRef(false);
  const started = useRef(false);
  const token = useRef(session?.token);
  const docs = useRef(documents);
  const completeRef = useRef(onComplete);
  useEffect(() => {
    token.current = session?.token;
    docs.current = documents;
    completeRef.current = onComplete;
  }, [session?.token, documents, onComplete]);

  const target = useMemo(
    () => (slot: string) => {
      const plate = /^plate-([1-9]\d*)(?:-extra-\d+)?$/.exec(slot);
      return {
        entity: 'contracts' as const,
        id: contractId,
        kind: plate ? ('plate' as const) : ('rental' as const),
        referenceId: plate ? Number(plate[1]) : contractId,
      };
    },
    [contractId],
  );

  const photoPlan = useMemo(() => {
    try {
      return {
        rows: orderContractPhotoUploads(
          documents.photos,
          contractId,
          vehicles.map((v) => v.id),
        ),
        error: '',
      };
    } catch (cause) {
      return { rows: [], error: (cause as Error).message };
    }
  }, [documents.photos, contractId, vehicles]);

  const remaining = photoPlan.rows;
  const remainingVideos = documents.videos.filter((v) => v.savedTo !== contractId);

  const [busy, setBusy] = useState(true);
  const [progress, setProgress] = useState('Đang lưu ảnh & video vào hợp đồng…');
  const [error, setError] = useState('');

  async function runUpload() {
    if (!api || !session || running.current) return;
    if (photoPlan.error) {
      setBusy(false);
      setError(photoPlan.error);
      return;
    }
    const at = token.current;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const pendingPhotos = orderContractPhotoUploads(
        docs.current.getPhotos(),
        contractId,
        vehicles.map((v) => v.id),
      );
      const pendingVideos = docs.current.getVideos().filter((v) => v.savedTo !== contractId);
      const totalFiles = pendingPhotos.length + pendingVideos.length;
      let doneCount = 0;

      for (const row of pendingPhotos) {
        if (!alive.current || token.current !== at) return;
        doneCount += 1;
        setProgress(`Đang lưu ảnh ${doneCount}/${totalFiles}…`);
        const info = await api.mediaSlotInfo(target(row.slot), row.slot);
        if (!alive.current || token.current !== at) return;
        if (info.target.canWrite === false) {
          throw Error('Tài khoản hiện tại không có quyền gắn ảnh vào cơ sở của hợp đồng này.');
        }
        const bytes = await row.photo.bytes();
        if (!alive.current || token.current !== at) return;
        await api.uploadRecordMedia(info.target, info.slot, info.photo?.revision ?? null, bytes, uuid.v4().toLowerCase());
        if (!alive.current || token.current !== at) return;
        await docs.current.markSaved(row.id, contractId);
      }

      for (const item of pendingVideos) {
        if (!alive.current || token.current !== at) return;
        doneCount += 1;
        setProgress(`Đang lưu video ${doneCount}/${totalFiles}…`);
        const vidTarget = {
          entity: 'contracts' as const,
          id: contractId,
          kind: 'rental' as const,
          referenceId: contractId,
        };
        const info = await api.mediaSlotInfo(vidTarget, item.slot);
        if (!alive.current || token.current !== at) return;
        if (info.target.canWrite === false) {
          throw Error('Tài khoản hiện tại không có quyền gắn video vào hợp đồng này.');
        }
        const key = uuid.v4().toLowerCase();
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 240_000);
        try {
          const config = await api.videoUploadConfig(info, key, controller.signal);
          if (!alive.current || token.current !== at) return;
          let cloud: MobileVideoCloudReceipt | MobileVideoBrowserReceipt | undefined;
          if (config.direct && (await isDirectVideoCandidate(item.video))) {
            const sha256 = await item.video.sha256();
            if (!alive.current || token.current !== at) return;
            const direct = await api.signDirectVideo(
              info,
              key,
              session.user.id,
              item.video.size,
              sha256,
              controller.signal,
            );
            if (!alive.current || token.current !== at) return;
            if ('receipt' in direct) {
              cloud = direct.receipt;
            } else {
              await putDirectRecordVideo(
                item.video,
                direct,
                session.user.id,
                key,
                sha256,
                controller.signal,
              );
              if (!alive.current || token.current !== at) return;
              try {
                cloud = (await api.verifyDirectVideo(info, key, direct.ticket, controller.signal)).receipt;
              } catch (verifyCause) {
                if (!(verifyCause instanceof ApiError && verifyCause.code === 'VIDEO_CONVERSION_REQUIRED')) {
                  throw verifyCause;
                }
              }
            }
          }
          if (!cloud) {
            const signed = await api.signRecordVideo(info, key);
            if (!alive.current || token.current !== at) return;
            cloud = await uploadSignedRecordVideo(item.video, signed, session.user.id, key, controller.signal);
          }
          if (!alive.current || token.current !== at) return;
          await api.saveRecordVideo(info, cloud, key);
          if (!alive.current || token.current !== at) return;
          await docs.current.markVideoSaved(item.id, contractId);
        } finally {
          clearTimeout(timeout);
        }
      }

      if (copyAfter && alive.current && token.current === at) {
        setProgress('Đang đồng bộ giấy tờ khách vào hợp đồng…');
        try {
          const copyReview = await api.customerPhotoCopyReview(contractId);
          if (copyReview.missingCount > 0 && alive.current && token.current === at) {
            await api.copyCustomerPhotos(copyReview, uuid.v4().toLowerCase());
          }
        } catch {
          // Non-fatal: contract photos & draft are already safely persisted (matches Web background copy).
        }
      }

      if (!alive.current || token.current !== at) return;
      if (totalFiles > 0) {
        haptics.success();
        toast.success(`Đã lưu ${totalFiles} tệp vào hợp đồng #${contractId}.`);
      }
      await completeRef.current();
    } catch (cause) {
      if (alive.current && token.current === at) {
        setError((cause as Error).message || 'Chưa tải hết ảnh/video. Bấm thử lại hoặc tiếp tục với hồ sơ.');
      }
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }

  const runUploadRef = useRef(runUpload);
  useEffect(() => {
    runUploadRef.current = runUpload;
  });

  useEffect(() => {
    alive.current = true;
    if (!started.current) {
      started.current = true;
      void runUploadRef.current();
    }
    return () => {
      alive.current = false;
    };
  }, []);

  const hasRemaining = remaining.length > 0 || remainingVideos.length > 0;

  return (
    <Modal animationType={reduced ? 'none' : 'fade'} onRequestClose={() => { if (!busy) onClose(); }} accessibilityViewIsModal>
      <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
        <ScrollView contentContainerStyle={{ padding: 18, gap: 14, maxWidth: 760, width: '100%', alignSelf: 'center' }}>
          <Card style={{ gap: 10 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: '800' }}>
              {busy ? `Đang lưu tệp · Hợp đồng #${contractId}` : error ? `Chưa tải hết tệp · #${contractId}` : `Đã lưu tệp · #${contractId}`}
            </Text>
            {busy && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 }}>
                <ActivityIndicator size="small" color={theme.primary} />
                <Text style={{ color: theme.primary, fontSize: 14, fontWeight: '700' }}>{progress}</Text>
              </View>
            )}
            {!!error && <InlineError message={error} />}
          </Card>

          {!busy && remaining.length > 0 && (
            <Card style={{ gap: 10 }}>
              <Text style={{ color: theme.text, fontSize: 14, fontWeight: '700' }}>
                Còn {remaining.length} ảnh chưa tải lên
              </Text>
              <PhotoGrid>
                {remaining.map((row, idx) => (
                  <PhotoGridCell key={row.id}>
                    <BillPhoto
                      compact
                      context="hợp đồng"
                      source={{ uri: row.photo.uri }}
                      label={pendingContractPhotoLabel(row.slot, vehicles)}
                      caption={`Ảnh ${idx + 1}`}
                    />
                  </PhotoGridCell>
                ))}
              </PhotoGrid>
            </Card>
          )}

          {!busy && remainingVideos.length > 0 && (
            <Card style={{ gap: 6 }}>
              <Text style={{ color: theme.text, fontSize: 14, fontWeight: '700' }}>
                Còn {remainingVideos.length} video chưa tải lên
              </Text>
              {remainingVideos.map((item) => (
                <Text key={item.id} style={{ color: theme.muted, fontSize: 13 }}>
                  • {item.video.name} ({(item.video.size / (1024 * 1024)).toFixed(1)} MB)
                </Text>
              ))}
            </Card>
          )}

          {!busy && (
            <View style={{ gap: 10 }}>
              {hasRemaining && (
                <Button label="Thử tải lại tệp chưa lưu" onPress={() => { void runUpload(); }} />
              )}
              <Button
                secondary
                label={hasRemaining ? 'Bỏ qua tệp lỗi và tiếp tục' : 'Tiếp tục với hợp đồng'}
                onPress={() => {
                  void docs.current
                    .clear(contractId)
                    .then(() => completeRef.current())
                    .catch((cause) => setError((cause as Error).message));
                }}
              />
              <Button secondary label="Quay lại bản nháp" onPress={onClose} />
            </View>
          )}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}
