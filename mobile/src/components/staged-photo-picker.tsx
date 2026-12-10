import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { uuid } from "expo";
import { Camera, ImagePlus } from "lucide-react-native";
import { useSession } from "@/providers/session";
import {
  discardStagedPhotos,
  stagedPhotoIdentity,
  stagedPhotoWork,
} from "@/lib/staged-photo-work";
import { openPhotoBatchStore } from "@/lib/photo-batch-store";
import {
  photoBatchScopeKey,
  type BatchPhoto,
  type PhotoBatchStore,
} from "@/lib/photo-batch";
import {
  selectRecordMediaPhotos,
  type RecordMediaPhoto,
} from "@/lib/record-media-photo";
import { useTheme } from "@/theme";
import { BillPhoto, PhotoGrid, PhotoGridCell } from "./bill-photo";
import { Button, Card, InlineError } from "./ui";

function StagedTile({
  row,
  store,
  index,
  onDelete,
  deleteDisabled,
}: {
  row: BatchPhoto;
  store: PhotoBatchStore;
  index: number;
  onDelete?: () => void;
  deleteDisabled?: boolean;
}) {
  const [photo, setPhoto] = useState<RecordMediaPhoto | null>(null);
  useEffect(() => {
    let alive = true;
    let held: RecordMediaPhoto | undefined;
    void store
      .photo(row)
      .then((next) => {
        if (!alive) {
          next.dispose();
          return;
        }
        held = next;
        setPhoto(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
      held?.dispose();
    };
  }, [row, store]);
  if (!photo) return null;
  return (
    <PhotoGridCell>
      <BillPhoto
        compact
        context="ảnh pin / sạc"
        label={`Ảnh ${index + 1}`}
        caption={`Ảnh ${index + 1}`}
        source={{ uri: photo.uri }}
        onDelete={onDelete}
        deleteDisabled={deleteDisabled}
      />
    </PhotoGridCell>
  );
}

export function StagedPhotoPicker({
  namespace,
  label,
  disabled,
  onBusyChange,
}: {
  namespace: string;
  label: string;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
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

  const query = useQuery({
    queryKey: [
      "staged-photo-work",
      api?.origin,
      session?.user.id,
      session?.user.storeId,
      session?.user.allStores,
      namespace,
    ],
    queryFn: () => stagedPhotoWork(scope!, namespace),
    enabled: !!scope,
    staleTime: 0,
    gcTime: 0,
  });

  const scopeKey = useMemo(
    () =>
      scope && query.data
        ? photoBatchScopeKey(scope, stagedPhotoIdentity(query.data.id))
        : null,
    [scope, query.data],
  );

  const [storeEntry, setStoreEntry] = useState<{
    key: string;
    store: PhotoBatchStore;
    rows: BatchPhoto[];
  } | null>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  const pickerAbort = useRef<AbortController | null>(null);

  const store = storeEntry && storeEntry.key === scopeKey ? storeEntry.store : null;
  const rows = storeEntry && storeEntry.key === scopeKey ? storeEntry.rows : [];

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      pickerAbort.current?.abort();
    };
  }, []);

  useEffect(() => {
    onBusyChange(picking);
  }, [picking, onBusyChange]);

  useEffect(() => {
    if (!scopeKey) return;
    let cancelled = false;
    void openPhotoBatchStore(scopeKey)
      .then(async (nextStore) => {
        const list = await nextStore.list();
        if (!cancelled) {
          setStoreEntry({ key: scopeKey, store: nextStore, rows: list });
        }
      })
      .catch((cause) => {
        if (!cancelled) setError((cause as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [scopeKey]);

  async function pick(camera: boolean) {
    if (!store || !scopeKey || picking || disabled || query.data?.recordId) return;
    setPicking(true);
    setError("");
    const controller = new AbortController();
    pickerAbort.current = controller;
    try {
      let count = rows.length;
      await selectRecordMediaPhotos(camera, controller.signal, async (photo) => {
        if (!alive.current || controller.signal.aborted) {
          photo.dispose();
          return;
        }
        count += 1;
        const row: BatchPhoto = {
          id: uuid.v4().toLowerCase(),
          slot: `battery-${count}`,
          width: photo.width,
          height: photo.height,
          size: photo.size,
          key: uuid.v4().toLowerCase(),
          attempt: null,
          state: "queued",
          error: "",
        };
        await store.add(row, photo);
        photo.dispose();
        const refreshed = await store.list();
        if (alive.current) {
          setStoreEntry({ key: scopeKey, store, rows: refreshed });
        }
      });
    } catch (cause) {
      if (alive.current && !controller.signal.aborted) {
        setError((cause as Error).message || "Chưa chọn được ảnh.");
      }
    } finally {
      if (pickerAbort.current === controller) pickerAbort.current = null;
      if (alive.current) setPicking(false);
    }
  }

  async function removeRow(rowId: string) {
    if (!store || !scopeKey || picking || disabled) return;
    try {
      await store.remove(rowId);
      const refreshed = await store.list();
      if (alive.current) {
        setStoreEntry({ key: scopeKey, store, rows: refreshed });
      }
    } catch (cause) {
      if (alive.current) setError((cause as Error).message);
    }
  }

  const locked = disabled || picking || Boolean(query.data?.recordId);

  return (
    <Card style={{ gap: 10, padding: 14 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <Text style={{ color: theme.text, fontSize: 15.5, fontWeight: "700", flex: 1 }}>
          {label}
        </Text>
        <Text style={{ color: theme.muted, fontSize: 12.5, fontWeight: "600" }}>
          {rows.length} ảnh
        </Text>
      </View>
      <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
        Ảnh chọn ở đây sẽ tự tải lên ngay khi bấm Lưu.
      </Text>

      {query.isError && <InlineError message={query.error.message} />}
      {!!error && <InlineError message={error} />}

      {!!query.data?.recordId && (
        <View style={{ gap: 8 }}>
          <Text style={{ color: theme.warning, fontSize: 13, lineHeight: 19 }}>
            Còn bộ ảnh chưa tải xong từ lượt lưu #{query.data.recordId}.
          </Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            {query.data.requestKey && (
              <Button
                size="sm"
                equalWidth
                label="Mở phiếu gốc"
                onPress={() =>
                  router.push({
                    pathname: "/battery-result/[key]",
                    params: { key: query.data!.requestKey! },
                  })
                }
              />
            )}
            <Button
              size="sm"
              equalWidth
              secondary
              label="Bỏ hàng đợi cũ"
              onPress={() => {
                if (!scope) return;
                void discardStagedPhotos(scope, namespace)
                  .then(() => query.refetch())
                  .catch((cause) => {
                    if (alive.current) setError((cause as Error).message);
                  });
              }}
            />
          </View>
        </View>
      )}

      {store && rows.length > 0 && (
        <PhotoGrid>
          {rows.map((row, idx) => (
            <StagedTile
              key={row.id}
              row={row}
              store={store}
              index={idx}
              onDelete={() => {
                void removeRow(row.id);
              }}
              deleteDisabled={locked}
            />
          ))}
        </PhotoGrid>
      )}

      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button
          size="sm"
          equalWidth
          secondary
          icon={<ImagePlus size={15} color={theme.text} />}
          label="Chọn ảnh"
          loading={picking}
          disabled={locked || !store}
          onPress={() => {
            void pick(false);
          }}
        />
        {Platform.OS !== "web" && (
          <Button
            size="sm"
            equalWidth
            secondary
            icon={<Camera size={15} color={theme.text} />}
            label="Chụp ảnh"
            disabled={locked || !store}
            onPress={() => {
              void pick(true);
            }}
          />
        )}
      </View>
    </Card>
  );
}
