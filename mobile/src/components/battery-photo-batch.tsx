import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { uuid } from "expo";
import { Camera, ImagePlus } from "lucide-react-native";
import { useSession } from "@/providers/session";
import { activeWork } from "@/lib/active-work";
import { haptics } from "@/lib/haptics";
import { offlineStatus } from "@/lib/offline-status";
import { openPhotoBatchStore } from "@/lib/photo-batch-store";
import { photoBatchScopeKey, type BatchPhoto } from "@/lib/photo-batch";
import { selectRecordMediaPhotos } from "@/lib/record-media-photo";
import { slowUplink } from "../../../shared/photo-transfer";
import { useTheme } from "@/theme";
import { BillPhoto, PhotoGrid, PhotoGridCell } from "./bill-photo";
import { Button, Card, InfoBanner, InlineError } from "./ui";
import { BatteryTelegramStatus } from "./battery-telegram-status";
import { toast } from "./toast";

export function BatteryPhotoBatch({
  id,
  eventKey,
  title,
  queueId,
  allowSave = true,
  autoSave = false,
  onPendingChange,
}: {
  id: string;
  eventKey: string;
  title: string;
  queueId?: string;
  allowSave?: boolean;
  autoSave?: boolean;
  onPendingChange?: (pending: boolean) => void;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const cache = useQueryClient();
  const [uploading, setUploading] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [error, setError] = useState("");
  const [stagedRows, setStagedRows] = useState<BatchPhoto[]>([]);

  const alive = useRef(true);
  const running = useRef(false);
  const autoRan = useRef(false);
  const pickerAbort = useRef<AbortController | null>(null);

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
    queryKey: ["battery-media", session!.user.id, id, eventKey],
    queryFn: ({ signal }) => api!.batteryMedia(id, eventKey, signal),
    retry: false,
  });

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      pickerAbort.current?.abort();
    };
  }, []);

  const unsavedStaged = stagedRows.filter((r) => r.state !== "saved");
  const hasPending = uploading || unsavedStaged.length > 0;

  useEffect(() => {
    onPendingChange?.(hasPending);
  }, [hasPending, onPendingChange]);

  useEffect(() => {
    if (!uploading) return;
    return activeWork.enterUpload();
  }, [uploading]);

  async function flushStagedQueue() {
    if (!api || !scope || !queueId || !allowSave || running.current) return;
    running.current = true;
    setUploading(true);
    setError("");
    try {
      const store = await openPhotoBatchStore(photoBatchScopeKey(scope, queueId));
      const rows = await store.list();
      if (!alive.current) return;
      setStagedRows(rows);
      const pending = rows.filter((r) => r.state !== "saved");
      let uploaded = 0;
      for (let i = 0; i < pending.length; i++) {
        if (!alive.current) return;
        const row = pending[i];
        setStatusText(`Đang tải ảnh ${i + 1}/${pending.length}…`);
        const photo = await store.photo(row);
        try {
          const bytes = await photo.bytes();
          await api.saveBatteryMedia(id, eventKey, row.id, bytes, row.key);
        } finally {
          photo.dispose();
        }
        await store.remove(row.id).catch(() => store.update({ ...row, state: "saved", error: "" }));
        uploaded += 1;
        const nextRows = await store.list();
        if (alive.current) setStagedRows(nextRows);
      }
      if (alive.current && uploaded > 0) {
        haptics.success();
        toast.success(`Đã tải ${uploaded} ảnh lên hồ sơ pin.`);
        void query.refetch();
        void cache.invalidateQueries({ queryKey: ["battery-telegram"] });
      }
    } catch (cause) {
      if (alive.current) {
        haptics.error();
        setError((cause as Error).message || "Chưa tải hết ảnh pin. Bấm thử lại bên dưới.");
      }
    } finally {
      running.current = false;
      if (alive.current) {
        setUploading(false);
        setStatusText("");
      }
    }
  }

  const flushRef = useRef(flushStagedQueue);
  useEffect(() => {
    flushRef.current = flushStagedQueue;
  });

  useEffect(() => {
    let wasConnected = offlineStatus.get().connected;
    return offlineStatus.subscribe(() => {
      const nowConnected = offlineStatus.get().connected;
      const reconnected = !wasConnected && nowConnected;
      wasConnected = nowConnected;
      if (reconnected && allowSave && queueId && !running.current) {
        void flushRef.current();
      }
    });
  }, [allowSave, queueId]);

  useEffect(() => {
    if (!queueId || !scope) return;
    let cancelled = false;
    void openPhotoBatchStore(photoBatchScopeKey(scope, queueId))
      .then((store) => store.list())
      .then((rows) => {
        if (!cancelled) {
          setStagedRows(rows);
          if (autoSave && allowSave && !autoRan.current && rows.some((r) => r.state !== "saved")) {
            autoRan.current = true;
            void flushRef.current();
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [queueId, scope, autoSave, allowSave]);

  async function pickAndUpload(camera: boolean) {
    if (!api || running.current || !allowSave || query.data?.canWrite !== true) return;
    running.current = true;
    setUploading(true);
    setError("");
    const controller = new AbortController();
    pickerAbort.current = controller;
    let uploaded = 0;
    let failedCount = 0;
    let lastError = "";
    try {
      await selectRecordMediaPhotos(
        camera,
        controller.signal,
        async (photo) => {
          if (!alive.current || controller.signal.aborted) {
            photo.dispose();
            return;
          }
          try {
            setStatusText(`Đang tải ảnh #${uploaded + 1}…`);
            const bytes = await photo.bytes();
            await api.saveBatteryMedia(id, eventKey, uuid.v4().toLowerCase(), bytes, uuid.v4().toLowerCase());
            uploaded += 1;
          } catch (photoError) {
            failedCount += 1;
            lastError = (photoError as Error).message || "Chưa tải được ảnh này.";
          } finally {
            photo.dispose();
          }
        },
        {
          limit: 50,
          budget: (slowUplink() ? 280 : 400) * 1024,
          preparing: (index, total) => {
            if (alive.current) setStatusText(`Đang nén ảnh ${index + 1}/${total}…`);
          },
        },
      );
      if (alive.current && uploaded > 0) {
        haptics.success();
        toast.success(
          failedCount > 0
            ? `Đã tải ${uploaded} ảnh lên hồ sơ pin (${failedCount} ảnh lỗi, vui lòng thử lại).`
            : uploaded === 1 ? "Đã tải ảnh lên hồ sơ pin." : `Đã tải ${uploaded} ảnh lên hồ sơ pin.`,
        );
        void query.refetch();
        void cache.invalidateQueries({ queryKey: ["battery-telegram"] });
      }
      if (alive.current && failedCount > 0) {
        setError(`Chưa tải được ${failedCount} ảnh pin: ${lastError}`);
      }
    } catch (cause) {
      if (alive.current && !controller.signal.aborted) {
        haptics.error();
        setError((cause as Error).message || "Chưa tải được ảnh pin.");
      }
    } finally {
      if (pickerAbort.current === controller) pickerAbort.current = null;
      running.current = false;
      if (alive.current) {
        setUploading(false);
        setStatusText("");
      }
    }
  }

  const savedRows = query.data?.rows ?? [];
  const canWrite = allowSave && query.data?.canWrite === true;

  return (
    <View style={{ gap: 14 }}>
      <Card style={{ gap: 12 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 17, fontWeight: "800", flex: 1 }}>
            {title}
          </Text>
          <Text style={{ color: theme.muted, fontSize: 12.5, fontWeight: "600" }}>
            {savedRows.length} ảnh đã lưu
          </Text>
        </View>

        {query.isError && <InlineError message={query.error.message} />}
        {!!error && <InlineError message={error} />}
        {uploading && !!statusText && <InfoBanner tone="info" message={statusText} />}

        {savedRows.length > 0 ? (
          <PhotoGrid>
            {savedRows.map((file, index) => (
              <PhotoGridCell key={file.id}>
                <BillPhoto
                  compact
                  context="pin / sạc"
                  source={api!.batteryMediaSource(id, eventKey, file.id)}
                  label={`Ảnh pin ${index + 1}`}
                  caption={`Ảnh ${index + 1}`}
                />
              </PhotoGridCell>
            ))}
          </PhotoGrid>
        ) : (
          !query.isPending && (
            <Text style={{ color: theme.muted, fontSize: 13 }}>Chưa có ảnh cho lượt pin này.</Text>
          )
        )}

        {unsavedStaged.length > 0 && !uploading && (
          <Button
            size="sm"
            label={`Thử tải lại ${unsavedStaged.length} ảnh chưa lưu`}
            disabled={!allowSave}
            onPress={() => {
              void flushStagedQueue();
            }}
          />
        )}

        {canWrite && (
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button
              size="sm"
              equalWidth
              secondary
              icon={<ImagePlus size={15} color={theme.text} />}
              label="Chọn ảnh"
              loading={uploading}
              disabled={uploading}
              onPress={() => {
                void pickAndUpload(false);
              }}
            />
            {Platform.OS !== "web" && (
              <Button
                size="sm"
                equalWidth
                secondary
                icon={<Camera size={15} color={theme.text} />}
                label="Chụp ảnh"
                disabled={uploading}
                onPress={() => {
                  void pickAndUpload(true);
                }}
              />
            )}
          </View>
        )}

        <Button
          size="sm"
          secondary
          label="Tải lại ảnh"
          loading={query.isFetching}
          disabled={uploading}
          onPress={() => {
            void query.refetch();
          }}
        />
      </Card>

      <BatteryTelegramStatus
        id={id}
        requestKey={eventKey}
        disabled={hasPending || !allowSave}
        title={
          query.data?.action === "renew"
            ? "Telegram gia hạn pin"
            : query.data?.action === "collect_renewal"
              ? "Telegram thu nợ gia hạn pin"
              : query.data?.action === "return"
                ? "Telegram trả pin / sạc"
                : eventKey === "rental"
                  ? "Telegram thuê pin / sạc"
                  : "Telegram thao tác pin / sạc"
        }
      />
    </View>
  );
}
