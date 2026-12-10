import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { uuid } from 'expo';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, ImagePlus, RotateCcw } from 'lucide-react-native';
import {
  VEHICLE_OCR_FIELDS,
  mergeVehicleOcr,
  type VehicleOcrValues,
} from '../../../shared/mobile-vehicle-ocr';
import { VEHICLE_DOCUMENT_SLOTS } from '../../../shared/vehicle-profile-fields';
import { mediaOperation, type MobileMediaPhoto, type MobileMediaSlotInfo } from '../../../shared/mobile-record-media';
import { mediaMutationOperations } from '../../../shared/mobile-media-delete';
import { nextPhotoInGroup, photoBaseSlot } from '../../../shared/photo-slot-groups';
import { stagedPhotoWork, stagedPhotoIdentity, discardStagedPhotos } from '@/lib/staged-photo-work';
import { openPhotoBatchStore } from '@/lib/photo-batch-store';
import { savePhotoBatch, type BatchPhoto, type PhotoBatchAdapter, type PhotoBatchStore } from '@/lib/photo-batch';
import { selectRecordMediaPhotos, type RecordMediaPhoto } from '@/lib/record-media-photo';
import { haptics } from '@/lib/haptics';
import { pendingWrites } from '@/lib/pending-writes';
import { useSession } from '@/providers/session';
import { useTheme } from '@/theme';
import { Button, Card, InlineError } from './ui';
import { BillPhoto, PhotoGrid, PhotoGridCell } from './bill-photo';
import { ConfirmEdit } from './editor-sheet';
import { toast } from './toast';

const OCR_LABELS: Record<keyof VehicleOcrValues, string> = {
  license: 'biển số',
  chassis: 'số khung',
  engine: 'số máy',
  color: 'màu sắc',
  year: 'năm sản xuất',
};

function StagedPreview({ row, store, label, onDelete, deleteDisabled }: { row: BatchPhoto; store: PhotoBatchStore; label: string; onDelete?: () => void; deleteDisabled?: boolean }) {
  const [photo, setPhoto] = useState<RecordMediaPhoto | null>(null);
  useEffect(() => {
    let alive = true;
    let held: RecordMediaPhoto | undefined;
    void store
      .photo(row)
      .then((value) => {
        held = value;
        if (alive) setPhoto(value);
        else value.dispose();
      })
      .catch(() => {});
    return () => {
      alive = false;
      held?.dispose();
    };
  }, [store, row]);
  if (!photo) return null;
  return <BillPhoto compact source={{ uri: photo.uri }} label={label} caption={label} context="hồ sơ xe" onDelete={onDelete} deleteDisabled={deleteDisabled} />;
}

export function VehicleRegistrationOcr({
  values,
  disabled,
  onApply,
  vehicleId,
  onBusyChange,
}: {
  values: VehicleOcrValues;
  disabled: boolean;
  onApply: (values: VehicleOcrValues, appliedKeys: (keyof VehicleOcrValues)[]) => void;
  vehicleId?: number;
  onBusyChange: (busy: boolean) => void;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const cache = useQueryClient();
  const [deleteSavedTarget, setDeleteSavedTarget] = useState<MobileMediaPhoto | null>(null);
  const [deletingSaved, setDeletingSaved] = useState(false);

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

  const work = useQuery({
    queryKey: [
      'new-vehicle-photo-work',
      api?.origin,
      session?.user.id,
      session?.user.storeId,
      session?.user.allStores,
    ],
    queryFn: () => stagedPhotoWork(scope!),
    enabled: vehicleId === undefined && !!scope,
    gcTime: 0,
    staleTime: 0,
  });

  const savedMedia = useQuery({
    queryKey: ['vehicle-saved-docs', api?.origin, session?.user.id, vehicleId],
    queryFn: ({ signal }) =>
      api!.recordMedia(
        { entity: 'vehicles', id: vehicleId!, kind: 'vehicle', referenceId: vehicleId! },
        1,
        signal,
      ),
    enabled: !!api && !!session && vehicleId !== undefined,
    staleTime: 0,
    gcTime: 0,
  });

  const queueId =
    vehicleId !== undefined
      ? `vehicle-registration:${vehicleId}`
      : work.data
        ? stagedPhotoIdentity(work.data.id)
        : null;

  const identity = useMemo(
    () => (scope && queueId ? JSON.stringify([scope, queueId]) : null),
    [scope, queueId],
  );

  const [storeEntry, setStoreEntry] = useState<{
    identity: string;
    store: PhotoBatchStore;
    rows: BatchPhoto[];
  } | null>(null);
  const store = storeEntry && storeEntry.identity === identity ? storeEntry.store : null;
  const rows = useMemo(
    () => (storeEntry && storeEntry.identity === identity ? storeEntry.rows : []),
    [storeEntry, identity],
  );
  const [pickingSlot, setPickingSlot] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [ocrState, setOcrState] = useState<
    Record<string, { phase: 'reading' | 'done' | 'error'; message: string }>
  >({});
  const [error, setError] = useState('');

  const alive = useRef(true);
  const running = useRef(false);
  const abortPick = useRef<AbortController | null>(null);
  const abortOcr = useRef<Record<string, AbortController>>({});
  const ocrEpoch = useRef<Record<string, number>>({});
  const currentValues = useRef(values);
  const previousAi = useRef<Partial<VehicleOcrValues>>({});
  const onApplyRef = useRef(onApply);
  const identityRef = useRef(identity);
  const tokenRef = useRef(session?.token);

  useLayoutEffect(() => {
    currentValues.current = values;
    onApplyRef.current = onApply;
    identityRef.current = identity;
    tokenRef.current = session?.token;
  }, [values, onApply, identity, session?.token]);

  useEffect(() => {
    alive.current = true;
    const ocrControllers = abortOcr.current;
    return () => {
      alive.current = false;
      abortPick.current?.abort();
      Object.values(ocrControllers).forEach((c) => c.abort());
    };
  }, []);

  useEffect(() => {
    onBusyChange(!!pickingSlot || saving);
  }, [onBusyChange, pickingSlot, saving]);

  useEffect(() => {
    if (!identity) return;
    let cancelled = false;
    void openPhotoBatchStore(identity)
      .then(async (value) => {
        const list = await value.list();
        if (!cancelled) {
          setStoreEntry({ identity, store: value, rows: list });
        }
      })
      .catch((cause) => {
        if (!cancelled) setError((cause as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [identity]);

  const refreshStore = useCallback(async () => {
    if (!store || !identity) return;
    const list = await store.list();
    if (alive.current && identityRef.current === identity) {
      setStoreEntry({ identity, store, rows: list });
    }
  }, [store, identity]);

  const cancelOcr = useCallback((slotKey: string) => {
    ocrEpoch.current[slotKey] = (ocrEpoch.current[slotKey] || 0) + 1;
    abortOcr.current[slotKey]?.abort();
    delete abortOcr.current[slotKey];
    setOcrState((prev) => {
      if (!prev[slotKey]) return prev;
      const next = { ...prev };
      delete next[slotKey];
      return next;
    });
  }, []);

  const runOcr = useCallback(
    async (slotKey: string, targetRows: BatchPhoto[]) => {
      if (!api || !store || !slotKey.startsWith('registration-') || !targetRows.length) return;
      const at = (ocrEpoch.current[slotKey] || 0) + 1;
      ocrEpoch.current[slotKey] = at;
      abortOcr.current[slotKey]?.abort();
      const controller = new AbortController();
      abortOcr.current[slotKey] = controller;
      setOcrState((prev) => ({
        ...prev,
        [slotKey]: { phase: 'reading', message: targetRows.length > 1 ? `Đang đọc ${targetRows.length} ảnh đăng ký…` : 'Đang đọc ảnh đăng ký…' },
      }));
      const totalApplied = new Set<keyof VehicleOcrValues>();
      let lastError = '';
      for (const row of targetRows) {
        if (!alive.current || controller.signal.aborted || ocrEpoch.current[slotKey] !== at) return;
        const before = { ...currentValues.current };
        let held: RecordMediaPhoto | undefined;
        try {
          held = await store.photo(row);
          const result = await api.vehicleOcr(
            await held.bytes(),
            uuid.v4().toLowerCase(),
            controller.signal,
          );
          if (!alive.current || controller.signal.aborted || ocrEpoch.current[slotKey] !== at) {
            return;
          }
          const merged = mergeVehicleOcr(
            currentValues.current,
            result.fields,
            before,
            previousAi.current,
          );
          const appliedKeys = Object.keys(merged.applied) as (keyof VehicleOcrValues)[];
          if (appliedKeys.length) {
            currentValues.current = merged.values;
            previousAi.current = { ...previousAi.current, ...merged.applied };
            appliedKeys.forEach((k) => totalApplied.add(k));
            onApplyRef.current(merged.values, appliedKeys);
          }
        } catch (cause) {
          if (!alive.current || controller.signal.aborted || ocrEpoch.current[slotKey] !== at) {
            return;
          }
          lastError = (cause as Error).message;
        } finally {
          held?.dispose();
        }
      }
      if (!alive.current || controller.signal.aborted || ocrEpoch.current[slotKey] !== at) return;
      if (lastError && totalApplied.size === 0) {
        setOcrState((prev) => ({
          ...prev,
          [slotKey]: {
            phase: 'error',
            message: `${lastError} Ảnh được giữ; anh/chị có thể nhập tay.`,
          },
        }));
        return;
      }
      const appliedList = [...totalApplied];
      const missingAny = VEHICLE_OCR_FIELDS.some((k) => !currentValues.current[k]?.trim());
      const message = `${
        appliedList.length
          ? `Đã điền ${appliedList.map((k) => OCR_LABELS[k]).join(', ')}.`
          : 'Giữ nguyên thông tin đã nhập tay.'
      }${missingAny ? ' Bổ sung trường còn thiếu hoặc chụp mặt còn lại.' : ''}`;
      setOcrState((prev) => ({ ...prev, [slotKey]: { phase: 'done', message } }));
    },
    [api, store],
  );

  const uploadExistingVehiclePhotos = useCallback(async () => {
    if (!api || !scope || !store || vehicleId === undefined || saving) return;
    const target = {
      entity: 'vehicles' as const,
      id: vehicleId,
      kind: 'vehicle' as const,
      referenceId: vehicleId,
    };
    const occupiedByBase: Record<string, string[]> = {};
    const nextHint: { slot: string | null } = { slot: null };
    const adapter: PhotoBatchAdapter = {
      identity: queueId!,
      label: 'Ảnh hồ sơ xe',
      operation: mediaOperation('vehicles', vehicleId),
      conflicts: mediaMutationOperations('vehicles', vehicleId),
      prepare: async (row) => {
        row.recordId = vehicleId;
        const rowBase = photoBaseSlot(row.slot);
        const hint =
          nextHint.slot && photoBaseSlot(nextHint.slot) === rowBase ? nextHint.slot : null;
        let info = await api.mediaSlotInfo(target, hint ?? row.slot);
        while (info.photo) {
          if (!info.nextSlot) throw Error('Nhóm ảnh đã đầy. Chọn mục khác.');
          info = await api.mediaSlotInfo(target, info.nextSlot);
        }
        if (info.target.canWrite === false) {
          throw Error('Không có quyền bổ sung ảnh vào hồ sơ này.');
        }
        const used = occupiedByBase[rowBase] ?? [];
        if (!used.includes(info.slot)) used.push(info.slot);
        occupiedByBase[rowBase] = used;
        nextHint.slot = nextPhotoInGroup(rowBase, used);
        return info;
      },
      upload: async (row, attempt, bytes) => {
        const info = attempt as MobileMediaSlotInfo;
        const receipt = await api.uploadRecordMedia(
          info.target,
          info.slot,
          null,
          bytes,
          row.key,
        );
        if (receipt.requestId !== row.key || receipt.id !== vehicleId) {
          throw Error('Phiếu ảnh không khớp hồ sơ gốc. Giữ bộ ảnh để đối chiếu.');
        }
      },
    };
    const atToken = tokenRef.current;
    setSaving(true);
    setError('');
    try {
      for (const row of await store.list()) {
        if (row.state === 'saved') await pendingWrites.complete(scope, adapter.operation, row.key);
      }
      await savePhotoBatch(
        store,
        adapter,
        {
          current: () => alive.current && tokenRef.current === atToken && identityRef.current === identity,
          reserve: async (key) => {
            const result = await pendingWrites.reserveExclusive(
              scope,
              adapter.operation,
              adapter.conflicts,
              () => key,
            );
            if (result.operation !== adapter.operation || result.key !== key) {
              throw Error(
                'Còn yêu cầu khác trên hồ sơ. Đối chiếu mã gốc trong Tài khoản trước khi lưu bộ ảnh.',
              );
            }
          },
          complete: (key) => pendingWrites.complete(scope, adapter.operation, key),
        },
        refreshStore,
      );
      if (alive.current && tokenRef.current === atToken) {
        void cache.invalidateQueries({ queryKey: ['vehicle-saved-docs'] });
        void cache.invalidateQueries({ queryKey: ['record-media'] });
      }
    } catch (cause) {
      if (alive.current) setError((cause as Error).message);
    } finally {
      if (alive.current) setSaving(false);
    }
  }, [api, scope, store, vehicleId, saving, queueId, identity, refreshStore, cache]);

  async function pickForSlot(slotKey: string, camera: boolean) {
    if (!store || running.current || disabled || (vehicleId === undefined && !!work.data?.recordId)) {
      return;
    }
    running.current = true;
    setPickingSlot(slotKey);
    setError('');
    const atToken = tokenRef.current;
    abortPick.current = new AbortController();
    const addedRows: BatchPhoto[] = [];
    try {
      const existing = await store.list();
      await selectRecordMediaPhotos(camera, abortPick.current.signal, async (photo) => {
        try {
          if (!alive.current || tokenRef.current !== atToken || identityRef.current !== identity) {
            return;
          }
          const nextSlot = nextPhotoInGroup(
            slotKey,
            existing.map((r) => r.slot),
          );
          const row: BatchPhoto = {
            id: uuid.v4().toLowerCase(),
            slot: nextSlot,
            width: photo.width,
            height: photo.height,
            size: photo.size,
            key: uuid.v4().toLowerCase(),
            attempt: null,
            state: 'queued',
            error: '',
          };
          await store.add(row, photo);
          existing.push(row);
          addedRows.push(row);
          if (alive.current && identityRef.current === identity && identity) {
            setStoreEntry({ identity, store, rows: [...existing] });
          }
        } finally {
          photo.dispose();
        }
      });
    } catch (cause) {
      if (alive.current) setError((cause as Error).message);
    } finally {
      running.current = false;
      if (alive.current) setPickingSlot(null);
      if (
        addedRows.length > 0 &&
        alive.current &&
        tokenRef.current === atToken &&
        identityRef.current === identity
      ) {
        if (slotKey.startsWith('registration-')) {
          void runOcr(slotKey, addedRows);
        }
        if (vehicleId !== undefined) {
          void uploadExistingVehiclePhotos();
        }
      }
    }
  }

  async function removeStaged(row: BatchPhoto) {
    if (!store || disabled || saving) return;
    await store.remove(row.id);
    await refreshStore();
  }

  const savedTarget = savedMedia.data?.target;
  const savedPhotos = savedMedia.data?.rows ?? [];
  const hasUnsaved = rows.some((r) => r.state !== 'saved');
  const blocked =
    disabled || !store || saving || !!pickingSlot || (vehicleId === undefined && !!work.data?.recordId);

  return (
    <Card style={{ gap: 12 }}>
      <View style={{ gap: 4 }}>
        <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16.5, fontWeight: '800' }}>
          Đăng ký xe & giấy mua bán
        </Text>
        <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
          Chụp đăng ký xe để AI điền biển số, số khung, số máy, màu sắc và năm sản xuất. Giữ thông tin nhập tay; đối chiếu ảnh trước khi lưu.
        </Text>
      </View>

      {!!(error || work.error?.message) && <InlineError message={error || work.error!.message} />}
      {vehicleId === undefined && !!work.data?.recordId && (
        <Card style={{ gap: 8, backgroundColor: theme.tint }}>
          <Text style={{ color: theme.text, fontSize: 13.5, lineHeight: 20 }}>
            Có bộ ảnh giấy tờ từ lượt thêm xe #{work.data.recordId} chưa hoàn tất tải lên.
          </Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button
              size="sm"
              equalWidth
              label="Mở hồ sơ xe đã lưu"
              onPress={() => router.push({ pathname: '/vehicle/[id]', params: { id: String(work.data!.recordId) } })}
            />
            <Button
              size="sm"
              equalWidth
              secondary
              label="Bỏ hàng đợi cũ"
              onPress={() => {
                if (!scope || !work.data?.recordId) return;
                void discardStagedPhotos(scope, 'vehicle')
                  .then(() => work.refetch())
                  .catch((cause) => { if (alive.current) setError((cause as Error).message); });
              }}
            />
          </View>
        </Card>
      )}
      {vehicleId !== undefined && savedMedia.isPending && (
        <Text style={{ color: theme.muted, fontSize: 13 }}>Đang tải ảnh giấy tờ đã lưu…</Text>
      )}
      {vehicleId !== undefined && savedMedia.isError && (
        <View style={{ gap: 8 }}>
          <InlineError message={savedMedia.error.message} />
          <Button size="sm" secondary label="Tải lại ảnh hồ sơ" onPress={() => { void savedMedia.refetch(); }} />
        </View>
      )}
      {vehicleId !== undefined && hasUnsaved && !saving && (
        <Button
          size="sm"
          secondary
          label="Thử lưu lại ảnh chưa tải lên"
          onPress={() => {
            void uploadExistingVehiclePhotos();
          }}
        />
      )}

      {VEHICLE_DOCUMENT_SLOTS.map(({ key, label }) => {
        const slotRows = rows.filter((r) => photoBaseSlot(r.slot) === key);
        const slotSaved = savedPhotos.filter((p) => photoBaseSlot(p.slot) === key);
        const state = ocrState[key];
        const totalInSlot = slotRows.length + slotSaved.length;
        return (
          <View
            key={key}
            style={{
              gap: 8,
              paddingTop: 10,
              borderTopWidth: 1,
              borderTopColor: theme.border,
            }}
          >
            <Text style={{ color: theme.text, fontSize: 14, fontWeight: '700' }}>
              {label}
              {totalInSlot > 0 ? ` (${totalInSlot})` : ''}
            </Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {Platform.OS !== 'web' && (
                <Button
                  size="sm"
                  equalWidth
                  secondary
                  icon={<Camera size={15} color={theme.text} />}
                  label="Chụp ảnh"
                  disabled={blocked}
                  loading={pickingSlot === key}
                  onPress={() => {
                    void pickForSlot(key, true);
                  }}
                />
              )}
              <Button
                size="sm"
                equalWidth
                secondary
                icon={<ImagePlus size={15} color={theme.text} />}
                label="Chọn ảnh"
                disabled={blocked}
                loading={pickingSlot === key && Platform.OS === 'web'}
                onPress={() => {
                  void pickForSlot(key, false);
                }}
              />
            </View>
            <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
              Có thể chọn nhiều ảnh cùng lúc hoặc chụp thêm; ảnh mới được thêm vào hồ sơ.
            </Text>

            {state && (
              <View style={{ gap: 6 }}>
                {state.phase === 'error' ? (
                  <InlineError message={state.message} />
                ) : (
                  <Text accessibilityLiveRegion="polite" style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
                    {state.message}
                  </Text>
                )}
                {state.phase === 'reading' ? (
                  <Button size="sm" secondary label="Bỏ qua AI" onPress={() => cancelOcr(key)} />
                ) : (
                  slotRows[0] && (
                    <Button
                      size="sm"
                      secondary
                      icon={<RotateCcw size={14} color={theme.text} />}
                      label="Đọc lại ảnh"
                      disabled={blocked}
                      onPress={() => {
                        void runOcr(key, slotRows);
                      }}
                    />
                  )
                )}
              </View>
            )}

            {savedTarget && slotSaved.length > 0 && (
              <PhotoGrid>
                {slotSaved.map((photo, idx) => (
                  <PhotoGridCell key={`saved-${photo.slot}`}>
                    <BillPhoto
                      compact
                      context="hồ sơ xe"
                      previewSource={api!.recordMediaImageSource(savedTarget, photo, true)}
                      source={api!.recordMediaImageSource(savedTarget, photo)}
                      label={photo.label || `${label} ${idx + 1}`}
                      caption={`Đã lưu ${idx + 1}`}
                      onDelete={vehicleId !== undefined ? () => setDeleteSavedTarget(photo) : undefined}
                      deleteDisabled={blocked || deletingSaved}
                    />
                  </PhotoGridCell>
                ))}
              </PhotoGrid>
            )}

            {store && slotRows.length > 0 && (
              <PhotoGrid>
                {slotRows.map((row, index) => (
                  <PhotoGridCell key={row.id}>
                    <StagedPreview
                      row={row}
                      store={store}
                      label={`Mới ${index + 1}`}
                      onDelete={row.state !== 'saved' && row.attempt === null ? () => { void removeStaged(row); } : undefined}
                      deleteDisabled={blocked}
                    />
                    {!!row.error && <InlineError message={row.error} />}
                  </PhotoGridCell>
                ))}
              </PhotoGrid>
            )}
          </View>
        );
      })}
      {deleteSavedTarget && vehicleId !== undefined && (
        <ConfirmEdit
          title="Xóa ảnh giấy tờ xe đã lưu?"
          message={`Xóa "${deleteSavedTarget.label}" khỏi hồ sơ xe #${vehicleId}?`}
          confirmLabel="Xóa ảnh"
          busy={deletingSaved}
          onCancel={() => setDeleteSavedTarget(null)}
          onConfirm={() => {
            const targetPhoto = deleteSavedTarget;
            setDeleteSavedTarget(null);
            if (!api) return;
            setDeletingSaved(true);
            void (async () => {
              try {
                const info = await api.mediaSlotInfo(
                  { entity: 'vehicles', id: vehicleId, kind: 'vehicle', referenceId: vehicleId },
                  targetPhoto.slot,
                );
                if (info.photo) {
                  await api.deleteRecordMedia(info, uuid.v4().toLowerCase());
                }
                haptics.success();
                toast.success('Đã xóa ảnh giấy tờ xe.');
                void cache.invalidateQueries({ queryKey: ['record-media'] });
                void savedMedia.refetch();
              } catch (cause) {
                setError((cause as Error).message || 'Chưa xóa được ảnh.');
              } finally {
                setDeletingSaved(false);
              }
            })();
          }}
        />
      )}
    </Card>
  );
}
