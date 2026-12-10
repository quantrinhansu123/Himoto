import type { createApi } from "./api";
import { openPhotoBatchStore } from "./photo-batch-store";
import { photoBatchScopeKey, type PhotoBatchScope } from "./photo-batch";
import { completeStagedPhotos } from "./staged-photo-work";

type ApiClient = ReturnType<typeof createApi>;

/**
 * Uploads all staged vehicle registration/purchase photos directly after a new vehicle
 * is saved, matching Web VehicleCreateDialog so normal flows jump straight to `/vehicle/[id]`.
 * Returns `true` when all photos are uploaded & cleared, or `false` if an error occurred
 * (in which case staged photos remain safely preserved for fallback retry).
 */
export async function autoUploadStagedVehiclePhotos(
  api: ApiClient,
  scope: PhotoBatchScope,
  vehicleId: number,
  requestKey: string,
  photoBatchId: string,
): Promise<boolean> {
  try {
    const store = await openPhotoBatchStore(photoBatchScopeKey(scope, photoBatchId));
    const target = {
      entity: "vehicles" as const,
      id: vehicleId,
      kind: "vehicle" as const,
      referenceId: vehicleId,
    };
    const rows = await store.list();
    for (const row of rows) {
      if (row.state === "saved") continue;
      let info = await api.mediaSlotInfo(target, row.slot);
      if (info.photo && info.nextSlot) {
        info = await api.mediaSlotInfo(target, info.nextSlot);
      }
      const photo = await store.photo(row);
      try {
        const bytes = await photo.bytes();
        await api.uploadRecordMedia(info.target, info.slot, info.photo?.revision ?? null, bytes, row.key);
      } finally {
        photo.dispose();
      }
      await store.update({ ...row, state: "saved", error: "" });
    }
    await completeStagedPhotos(scope, vehicleId, requestKey);
    return true;
  } catch {
    return false;
  }
}

/**
 * Uploads all staged battery contract/action photos directly after saving a battery
 * contract or renewal/return action so normal flows jump straight to `/battery/[id]`
 * (or Print) without detouring through `/battery-result/[key]`.
 */
export async function autoUploadStagedBatteryPhotos(
  api: ApiClient,
  scope: PhotoBatchScope,
  batteryId: number,
  eventKey: string,
  requestKey: string,
  photoBatchId: string,
  namespace: string,
): Promise<boolean> {
  try {
    const store = await openPhotoBatchStore(photoBatchScopeKey(scope, photoBatchId));
    const rows = await store.list();
    for (const row of rows) {
      if (row.state === "saved") continue;
      const photo = await store.photo(row);
      try {
        const bytes = await photo.bytes();
        await api.saveBatteryMedia(String(batteryId), eventKey, row.id, bytes, row.key);
      } finally {
        photo.dispose();
      }
      await store.update({ ...row, state: "saved", error: "" });
    }
    await completeStagedPhotos(scope, batteryId, requestKey, namespace);
    return true;
  } catch {
    return false;
  }
}
