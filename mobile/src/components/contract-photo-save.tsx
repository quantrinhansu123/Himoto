import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Modal, ScrollView, Text, View, type ScrollViewInstance } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { uuid } from 'expo';

import type { MobileMediaReceipt, MobileMediaSlotInfo } from '../../../shared/mobile-record-media';
import type { MobileDraftVehicle } from '@himoto/mobile-contract';
import { videoOperation, type MobileVideoCloudReceipt } from '../../../shared/mobile-video';
import type { MobileVideoBrowserReceipt } from '../../../shared/mobile-video-upload';
import { pendingContractPhotoLabel } from '@/lib/contract-photo-label';
import type { useContractPhotos } from '@/hooks/use-contract-photos';
import { useSession } from '@/providers/session';
import { pendingWrites } from '@/lib/pending-writes';
import { isDefiniteClientRejection, releasePendingOnRejection } from '@/lib/write-error';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { uploadSignedRecordVideo } from '@/lib/record-video';
import { isDirectVideoCandidate, putDirectRecordVideo } from '@/lib/direct-record-video';
import { ApiError } from '@/lib/api';
import { useTheme } from '@/theme';
import { Button, Card, InlineError } from './ui';
import { BillPhoto } from './bill-photo';
import { ConfirmEdit } from './editor-sheet';
import { mediaMutationOperations } from '../../../shared/mobile-media-delete';
import { CustomerPhotoCopy } from './customer-photo-copy';
import { orderContractPhotoUploads } from '../../../shared/mobile-contract-photo-order';

export function ContractPhotoSave({
  contractId,
  revision,
  copyAfter,
  documents,
  vehicles,
  onClose,
  onComplete,
}: {
  contractId: number;
  revision: string;
  copyAfter: boolean;
  documents: ReturnType<typeof useContractPhotos>;
  vehicles: MobileDraftVehicle[];
  onClose: () => void;
  onComplete: () => Promise<void>;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const scroll = useRef<ScrollViewInstance>(null);
  const alive = useRef(true);
  const running = useRef(false);
  const token = useRef(session?.token);
  const docs = useRef(documents);
  useEffect(() => {
    token.current = session?.token;
    docs.current = documents;
  }, [session?.token, documents]);

  const scope = useMemo(
    () =>
      api && session
        ? {
            origin: api.origin,
            userId: session.user.id,
            storeId: session.user.allStores ? null : session.user.storeId,
            allStores: session.user.allStores,
          }
        : null,
    [api, session],
  );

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

  const operation = `media.contract:${contractId}`;
  const [infos, setInfos] = useState<Record<string, MobileMediaSlotInfo>>({});
  const [ready, setReady] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<MobileMediaReceipt | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState<'save' | 'discard' | null>(null);
  const [reviewVersion, setReviewVersion] = useState(0);
  const [copying, setCopying] = useState(false);
  const copyCanClose = useRef(false);
  const attempt = useRef<{ key: string; photoId: string } | null>(null);
  const current = useCallback(
    (at: string | undefined) => alive.current && token.current === at,
    [],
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

  const fail = useCallback(
    (cause: unknown) => {
      const message = (cause as Error).message;
      setError(message);
      scroll.current?.scrollTo({ y: 0, animated: !reduced });
      AccessibilityInfo.announceForAccessibility(message);
    },
    [reduced],
  );

  const load = useCallback(async () => {
    if (!api || !scope || running.current) return;
    const at = token.current;
    running.current = true;
    setBusy(true);
    setLoaded(false);
    setError('');
    try {
      const pending =
        docs.current.work?.pending('photo') ?? (await pendingWrites.lookup(scope, operation));
      if (!current(at)) return;
      if (pending && docs.current.work && !docs.current.work.owns(pending)) {
        throw Error(
          'Còn yêu cầu ảnh của thao tác khác. Vào Tài khoản để đối chiếu trước khi tiếp tục bản này.',
        );
      }
      setKey(pending);
      if (pending) {
        const found = await api.mediaReceipt(pending);
        if (!current(at)) return;
        if (found.receipt) {
          if (found.receipt.id !== contractId || found.receipt.actorId !== scope.userId) {
            throw Error('Phiếu ảnh không khớp hồ sơ hoặc người lưu. Giữ mã để đối chiếu.');
          }
          setReceipt(found.receipt);
        }
      } else {
        const next: Record<string, MobileMediaSlotInfo> = {};
        const errors: string[] = [];
        for (const row of orderContractPhotoUploads(
          docs.current.photos,
          contractId,
          vehicles.map((v) => v.id),
        )) {
          try {
            next[row.id] = await api.mediaSlotInfo(target(row.slot), row.slot);
          } catch (cause) {
            errors.push(`${pendingContractPhotoLabel(row.slot, vehicles)}: ${(cause as Error).message}`);
          }
          if (!current(at)) return;
        }
        setReady({});
        setReviewVersion((v) => v + 1);
        setInfos(next);
        setLoaded(true);
        if (errors.length) setError(errors.join('\n'));
      }
    } catch (cause) {
      if (current(at)) fail(cause);
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }, [api, scope, operation, target, contractId, vehicles, fail, current]);

  useEffect(() => {
    alive.current = true;
    void Promise.resolve().then(() => {
      if (alive.current) void load();
    });
    return () => {
      alive.current = false;
    };
  }, [load]);

  async function acknowledge(proof: MobileMediaReceipt, pending: string) {
    const at = token.current;
    if (!scope) throw Error('Chưa có phiên để đối chiếu ảnh.');
    if (proof.requestId !== pending || proof.id !== contractId || proof.actorId !== scope.userId) {
      throw Error('Phiếu ảnh không khớp hồ sơ hoặc người lưu.');
    }
    const photoId = docs.current.work
      ? await docs.current.work.settlePhoto(pending, proof)
      : null;
    if (!docs.current.work) await pendingWrites.complete(scope, operation, pending);
    if (!current(at)) return;
    if (photoId) docs.current.markSaved(photoId, contractId);
    else if (attempt.current?.key === pending) docs.current.markSaved(attempt.current.photoId, contractId);
    attempt.current = null;
    setKey(null);
    setReceipt(null);
    setLoaded(false);
  }

  async function resolve() {
    if (!api || !scope || !key || running.current) return;
    const at = token.current;
    const pending = key;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await api.resolveWrite(pending, operation);
      if (!current(at)) return;
      if (result.status === 'committed') {
        const found = await api.mediaReceipt(pending);
        if (!current(at)) return;
        if (!found.receipt) {
          throw Error('Ảnh đã lưu nhưng chưa tải được phiếu. Giữ mã và thử lại.');
        }
        setReceipt(found.receipt);
        setNotice('Đã tìm thấy ảnh đã lưu. Xem và xác nhận phiếu trước khi tiếp tục.');
      } else {
        if (docs.current.work) await docs.current.work.cancel(pending);
        else await pendingWrites.complete(scope, operation, pending);
        if (!current(at)) return;
        attempt.current = null;
        setKey(null);
        setReceipt(null);
        setLoaded(false);
        setNotice('Ảnh chưa được lưu; mã cũ đã khóa. Ảnh đang chọn được giữ để rà soát và lưu lại.');
      }
    } catch (cause) {
      if (current(at)) fail(cause);
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function acceptReceipt() {
    if (!receipt || !key || running.current) return;
    const at = token.current;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      await acknowledge(receipt, key);
      if (current(at)) setNotice('Đã đối chiếu ảnh gốc. Tải lại phần ảnh còn lại để tiếp tục.');
    } catch (cause) {
      if (current(at)) fail(cause);
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function uploadVideos(at: string | undefined) {
    if (!api || !session || !scope) return;
    const vidOp = videoOperation(contractId);
    for (const item of docs.current.getVideos().filter((v) => v.savedTo !== contractId)) {
      if (!current(at)) return;
      setNotice(`Đang tải ${item.slot.replace('rental-video-', 'Video ')}…`);
      const info = await api.mediaSlotInfo(target(item.slot), item.slot);
      if (!current(at)) return;
      if (info.photo) throw Error('Ô video đã có tệp. Kiểm tra video hiện có trước khi gửi lại.');
      const reserved = await pendingWrites.reserveExclusive(
        scope,
        vidOp,
        mediaMutationOperations('contracts', contractId),
        () => uuid.v4().toLowerCase(),
      );
      if (!current(at)) return;
      if (!reserved.created) {
        throw Error('Còn yêu cầu video chưa đối chiếu trên hợp đồng này. Kiểm tra trong Tài khoản.');
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 240_000);
      try {
        const config = await api.videoUploadConfig(info, reserved.key, controller.signal);
        if (!current(at)) return;
        let cloud: MobileVideoCloudReceipt | MobileVideoBrowserReceipt | undefined;
        if (config.direct && (await isDirectVideoCandidate(item.video))) {
          const sha256 = await item.video.sha256();
          if (!current(at)) return;
          const direct = await api.signDirectVideo(
            info,
            reserved.key,
            session.user.id,
            item.video.size,
            sha256,
            controller.signal,
          );
          if (!current(at)) return;
          if ('receipt' in direct) {
            cloud = direct.receipt;
          } else {
            await putDirectRecordVideo(
              item.video,
              direct,
              session.user.id,
              reserved.key,
              sha256,
              controller.signal,
            );
            if (!current(at)) return;
            try {
              cloud = (
                await api.verifyDirectVideo(info, reserved.key, direct.ticket, controller.signal)
              ).receipt;
            } catch (cause) {
              if (!(cause instanceof ApiError && cause.code === 'VIDEO_CONVERSION_REQUIRED')) {
                throw cause;
              }
            }
          }
        }
        if (!cloud) {
          const signed = await api.signRecordVideo(info, reserved.key);
          if (!current(at)) return;
          cloud = await uploadSignedRecordVideo(
            item.video,
            signed,
            session.user.id,
            reserved.key,
            controller.signal,
          );
        }
        if (!current(at)) return;
        const vidReceipt = await api.saveRecordVideo(info, cloud, reserved.key);
        if (vidReceipt.actorId !== session.user.id) {
          throw Error('Phiếu video không khớp người lưu. Giữ mã để đối chiếu.');
        }
        await docs.current.markVideoSaved(item.id, contractId);
        await pendingWrites.complete(scope, vidOp, reserved.key);
      } catch (cause) {
        await releasePendingOnRejection(scope, vidOp, reserved.key, cause);
        throw cause;
      } finally {
        clearTimeout(timeout);
      }
    }
  }

  async function save() {
    if (!api || !scope || !loaded || key || running.current) return;
    const at = token.current;
    running.current = true;
    setBusy(true);
    setError('');
    setConfirm(null);
    let activePhotoKey = '';
    try {
      let skipped = 0;
      for (const row of orderContractPhotoUploads(
        docs.current.photos,
        contractId,
        vehicles.map((v) => v.id),
      )) {
        const info = infos[row.id];
        if (
          !info ||
          info.target.canWrite === false ||
          !ready[row.id] ||
          (info.photo && (!info.photo.readable || !ready['old:' + row.id]))
        ) {
          skipped++;
          continue;
        }
        const reserved = docs.current.work
          ? await docs.current.work.reservePhoto(row.id, info)
          : await pendingWrites.reserveExclusive(
              scope,
              operation,
              mediaMutationOperations('contracts', contractId),
              () => uuid.v4().toLowerCase(),
            );
        if (!current(at)) return;
        if (reserved.operation !== operation) {
          throw Error(
            'Còn thao tác ảnh trên hợp đồng này. Vào Tài khoản để đối chiếu trước khi lưu ảnh.',
          );
        }
        activePhotoKey = reserved.key;
        setKey(reserved.key);
        if (!reserved.created) {
          throw Error('Có yêu cầu ảnh khác trên hồ sơ. Đối chiếu mã cũ trước khi gửi.');
        }
        attempt.current = { key: reserved.key, photoId: row.id };
        const bytes = await row.photo.bytes();
        if (!current(at)) return;
        if (bytes.byteLength !== row.photo.size || bytes.byteLength > 2 * 1024 * 1024) {
          throw Error('Tệp ảnh đã thay đổi. Giữ mã để đối chiếu.');
        }
        const proof = await api.uploadRecordMedia(
          info.target,
          info.slot,
          info.photo?.revision ?? null,
          bytes,
          reserved.key,
        );
        if (!current(at)) return;
        await acknowledge(proof, reserved.key);
        activePhotoKey = '';
        if (!current(at)) return;
      }
      if (!skipped && docs.current.getVideos().some((v) => v.savedTo !== contractId)) {
        await uploadVideos(at);
        if (!current(at)) return;
      }
      if (skipped) {
        setLoaded(false);
        setNotice(
          `Đã lưu các ảnh sẵn sàng. Còn ${skipped} ảnh cần tải lại hoặc kiểm tra; thông tin hợp đồng đã được giữ.`,
        );
      } else {
        await finishPhotos();
      }
    } catch (cause) {
      let released = false;
      if (activePhotoKey && isDefiniteClientRejection(cause)) {
        if (docs.current.work) {
          released = await docs.current.work.cancel(activePhotoKey).then(() => true, () => false);
        } else {
          released = await releasePendingOnRejection(scope, operation, activePhotoKey, cause);
        }
      }
      if (current(at)) {
        if (released) {
          attempt.current = null;
          setKey(null);
        }
        fail(cause);
      }
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function finishPhotos() {
    if (copyAfter) setCopying(true);
    else await onComplete();
  }

  function close() {
    if (copying) {
      if (copyCanClose.current) onClose();
      return;
    }
    if (busy || key || running.current) {
      setNotice(
        'Đối chiếu yêu cầu ảnh đang gửi trước khi quay lại. Ảnh và thông tin đang nhập được giữ.',
      );
      scroll.current?.scrollTo({ y: 0, animated: !reduced });
    } else {
      onClose();
    }
  }

  const hasRemaining = remaining.length > 0 || remainingVideos.length > 0;
  const canSave =
    loaded &&
    !photoPlan.error &&
    (!remaining.length ||
      remaining.some(
        (row) =>
          infos[row.id] &&
          infos[row.id].target.canWrite !== false &&
          ready[row.id] &&
          (!infos[row.id].photo || (infos[row.id].photo!.readable && ready['old:' + row.id])),
      ));

  return (
    <Modal animationType={reduced ? 'none' : 'slide'} onRequestClose={close} accessibilityViewIsModal>
      {copying ? (
        <CustomerPhotoCopy
          id={contractId}
          work={documents.work}
          expectedRevision={revision}
          autoStart
          onComplete={onComplete}
          onClose={onClose}
          onCloseAvailabilityChange={(allowed) => {
            copyCanClose.current = allowed;
          }}
        />
      ) : (
        <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
          <ScrollView
            ref={scroll}
            contentContainerStyle={{
              padding: 18,
              gap: 16,
              maxWidth: 760,
              width: '100%',
              alignSelf: 'center',
            }}
          >
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 22, fontWeight: '800' }}>
              Hoàn tất ảnh & video hợp đồng
            </Text>
            <Card style={{ gap: 10 }}>
              <Text style={{ color: theme.text, fontSize: 18, fontWeight: '700' }}>
                Bản nháp · #{contractId}
              </Text>
              <Text style={{ color: theme.muted, fontSize: 14, lineHeight: 21 }}>
                Ảnh và video được gắn vào đúng hợp đồng đã lưu theo ID bên trên. Lưu lần lượt: giấy tờ khách, biển số, GPLX, ảnh & video xe, rồi ảnh hợp đồng đã ký & bill.
              </Text>
            </Card>
            {!!photoPlan.error && <InlineError message={photoPlan.error} />}
            {!!error && error !== photoPlan.error && <InlineError message={error} />}
            {!!notice && (
              <Text accessibilityLiveRegion="polite" style={{ color: theme.muted, fontSize: 14, lineHeight: 21 }}>
                {notice}
              </Text>
            )}
            {loaded && remaining.some((row) => infos[row.id]?.target.canWrite === false) && (
              <InlineError message="Hồ sơ này chỉ được xem theo quyền hiện tại; chưa được gắn ảnh vào cơ sở khác." />
            )}
            {key ? (
              <Card style={{ gap: 12 }}>
                <Text style={{ color: theme.text, fontSize: 17, fontWeight: '700' }}>
                  Ảnh đang chờ đối chiếu
                </Text>
                {receipt && (
                  <>
                    <Text style={{ color: theme.text, fontSize: 15 }}>
                      {receipt.label} · hợp đồng #{receipt.id}
                    </Text>
                    <Text style={{ color: theme.muted, fontSize: 14 }}>{receipt.target.label}</Text>
                    {receipt.current ? (
                      <BillPhoto
                        context="hợp đồng"
                        source={api!.recordMediaImageSource(receipt.target, {
                          slot: receipt.slot,
                          label: receipt.label,
                          revision: receipt.photoRevision,
                          mimeType: 'image/jpeg',
                          bytes: receipt.bytes,
                          updatedAt: receipt.recordedAt,
                          kind: 'image',
                          readable: true,
                          blockedReason: null,
                        })}
                        label="Ảnh hợp đồng đã lưu"
                        onReady={(value) => setReady((old) => ({ ...old, receipt: value }))}
                      />
                    ) : (
                      <Text style={{ color: theme.muted, fontSize: 14 }}>
                        Ảnh hoặc hồ sơ đã đổi sau lần lưu này. Phiếu gốc được giữ để đối chiếu.
                      </Text>
                    )}
                    <Button
                      label="Đã kiểm tra phiếu ảnh"
                      disabled={busy || (receipt.current && !ready.receipt)}
                      onPress={() => {
                        void acceptReceipt();
                      }}
                    />
                  </>
                )}
                <Button
                  secondary
                  label="Đối chiếu ảnh với máy chủ"
                  loading={busy}
                  onPress={() => {
                    void resolve();
                  }}
                />
              </Card>
            ) : (
              <>
                {(photoPlan.error
                  ? documents.photos
                  : [...documents.photos.filter((row) => row.savedTo === contractId), ...remaining]
                ).map((row) => (
                  <Card key={row.id} style={{ gap: 12 }}>
                    <Text style={{ color: theme.text, fontSize: 16, fontWeight: '700' }}>
                      {pendingContractPhotoLabel(row.slot, vehicles)}
                      {row.savedTo === contractId ? ' · Đã lưu' : ''}
                    </Text>
                    {infos[row.id]?.photo && (
                      <>
                        <Text style={{ color: theme.muted, fontSize: 14 }}>
                          Ảnh mới sẽ thay ảnh hiện có ở mục này.
                        </Text>
                        {infos[row.id].photo!.readable ? (
                          <BillPhoto
                            context="hợp đồng"
                            key={`old:${reviewVersion}:${row.id}`}
                            source={api!.recordMediaImageSource(infos[row.id].target, infos[row.id].photo!)}
                            label={`Ảnh cũ · ${pendingContractPhotoLabel(row.slot, vehicles)}`}
                            onReady={(value) => setReady((old) => ({ ...old, ['old:' + row.id]: value }))}
                          />
                        ) : (
                          <InlineError message="Chưa xem được ảnh cũ. Tải lại để kiểm tra trước khi thay." />
                        )}
                      </>
                    )}
                    <BillPhoto
                      context="hợp đồng"
                      key={`new:${reviewVersion}:${row.id}`}
                      source={{ uri: row.photo.uri }}
                      label={`Ảnh sẽ gắn · ${pendingContractPhotoLabel(row.slot, vehicles)}`}
                      onReady={(value) => setReady((old) => ({ ...old, [row.id]: value }))}
                    />
                  </Card>
                ))}
                {documents.videos.map((item) => (
                  <Card key={item.id} style={{ gap: 6 }}>
                    <Text style={{ color: theme.text, fontSize: 15.5, fontWeight: '700' }}>
                      {item.slot.replace('rental-video-', 'Video tình trạng xe ')}
                      {item.savedTo === contractId ? ' · Đã lưu' : ''}
                    </Text>
                    <Text style={{ color: theme.muted, fontSize: 13 }}>
                      {item.video.name} · {(item.video.size / (1024 * 1024)).toFixed(1)} MB
                      {item.video.duration ? ` · ${Math.round(item.video.duration)}s` : ''}
                    </Text>
                  </Card>
                ))}
                <Button
                  secondary
                  label="Tải lại ô ảnh, giữ tệp đang chọn"
                  disabled={busy}
                  loading={busy}
                  onPress={() => {
                    void load();
                  }}
                />
                <Button
                  secondary
                  label="Bỏ tệp chưa lưu và tiếp tục với hồ sơ"
                  disabled={busy}
                  onPress={() => setConfirm('discard')}
                />
              </>
            )}
          </ScrollView>
          <View
            style={{
              padding: 16,
              gap: 10,
              borderTopWidth: 1,
              borderTopColor: theme.border,
              backgroundColor: theme.surface,
            }}
          >
            {!key && (
              <Button
                label={hasRemaining ? 'Lưu ảnh & video vào đúng hồ sơ' : 'Tiếp tục với hồ sơ đã lưu'}
                loading={busy}
                disabled={busy || !canSave}
                onPress={() => {
                  if (hasRemaining) setConfirm('save');
                  else void save();
                }}
              />
            )}
            <Button
              secondary
              label="Quay lại bản nháp đã lưu"
              disabled={busy || !!key}
              onPress={close}
            />
          </View>
          {confirm && (
            <ConfirmEdit
              title={confirm === 'save' ? 'Lưu ảnh & video vào hồ sơ này?' : 'Tiếp tục và bỏ tệp chưa lưu?'}
              message={
                confirm === 'save'
                  ? `Các ảnh và video đang chọn sẽ gắn vào bản nháp #${contractId}. Thông tin hợp đồng đang nhập được giữ.`
                  : 'Tệp đã lưu vẫn ở hồ sơ. Phần chưa lưu sẽ không được tải lên; tệp gốc trên thiết bị được giữ.'
              }
              confirmLabel={confirm === 'save' ? 'Xác nhận lưu tệp' : 'Bỏ tệp chưa lưu và tiếp tục'}
              onCancel={() => setConfirm(null)}
              onConfirm={() => {
                if (confirm === 'save') void save();
                else {
                  setConfirm(null);
                  void docs.current
                    .clear(contractId)
                    .then(() => finishPhotos())
                    .catch(fail);
                }
              }}
            />
          )}
        </SafeAreaView>
      )}
    </Modal>
  );
}
