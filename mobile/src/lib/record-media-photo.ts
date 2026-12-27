import * as ImagePicker from 'expo-image-picker';
import { File } from 'expo-file-system';
import { preparePhoto, type PreparedPhoto } from './prepare-photo';
export type RecordMediaPhoto = PreparedPhoto & { bytes: () => Promise<ArrayBuffer> };
/** Prepare one asset at a time: a large album never holds all decoded images in RAM. */
export async function selectRecordMediaPhotos(camera: boolean, signal: AbortSignal, onPhoto: (photo: RecordMediaPhoto, index: number, total: number) => Promise<void> | void,
  config?: { limit: number; budget: number; preparing: (index: number, total: number) => void }): Promise<void> {
  if (camera) { const permission = await ImagePicker.requestCameraPermissionsAsync(); if (!permission.granted) throw Error('Chưa được cấp quyền camera. Chọn ảnh đã có hoặc mở Cài đặt để cấp quyền Camera cho Himoto.'); }
  if (signal.aborted) return;
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], allowsEditing: false, allowsMultipleSelection: !camera, selectionLimit: config?.limit ?? 100, orderedSelection: true, quality: 1, exif: false, base64: false };
  // The OS can keep resolving an iCloud item long after the picker closes.
  // Let the user leave the wait without adopting a late result into another draft.
  const selection = camera ? ImagePicker.launchCameraAsync(options) : ImagePicker.launchImageLibraryAsync(options);
  let stop: () => void;
  const cancelled = new Promise<null>(resolve => {
    stop = () => resolve(null);
    signal.addEventListener('abort', stop, { once: true });
  });
  const result = await Promise.race([selection, cancelled]).finally(() => signal.removeEventListener('abort', stop));
  if (!result || result.canceled || signal.aborted) return;
  const assets = result.assets;
  if (config && assets.length > config.limit) throw Error(`Chỉ có thể chọn thêm ${config.limit} ảnh.`);
  const failures: string[] = [];
  async function prepare(index: number) {
    try {
      config?.preparing(index, assets.length);
      try { return await prepareRecordMediaAsset(assets[index], signal, config?.budget); }
      catch (error) {
        // A detailed photo may not fit the soft target. Keep the normal hard limit.
        if (signal.aborted || !config?.budget || config.budget >= 1024 * 1024) throw error;
        return await prepareRecordMediaAsset(assets[index], signal);
      }
    }
    catch (error) {
      if (!signal.aborted) failures.push(`Ảnh ${index + 1}: ${(error as Error).message}`);
      return null;
    }
  }
  // Prepare one image ahead while the caller persists or sends the current photo.
  const total = result.assets.length;
  let pending = total ? prepare(0) : undefined;
  try {
    for (let index = 0; pending; index++) {
      const photo = await pending;
      pending = undefined;
      if (signal.aborted) { photo?.dispose(); return; }
      if (index + 1 < total) pending = Promise.resolve().then(() => prepare(index + 1));
      if (photo) await onPhoto(photo, index, total);
    }
  } finally {
    if (pending) (await pending)?.dispose();
  }
  if (failures.length) throw Error(`Đã giữ các ảnh chuẩn bị thành công. ${failures.join('\n')}`);
}
export async function selectRecordMediaPhoto(camera: boolean, signal: AbortSignal, budget?: number): Promise<RecordMediaPhoto | null> {
  if (camera) { const permission = await ImagePicker.requestCameraPermissionsAsync(); if (!permission.granted) throw Error('Chưa được cấp quyền camera. Chọn ảnh đã có hoặc mở Cài đặt để cấp quyền Camera cho Himoto.'); }
  if (signal.aborted) throw Error('Đã hủy chọn ảnh.');
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], allowsEditing: false, allowsMultipleSelection: false, quality: 1, exif: false, base64: false };
  const result = await (camera ? ImagePicker.launchCameraAsync(options) : ImagePicker.launchImageLibraryAsync(options));
  if (result.canceled || signal.aborted) return null;
  return prepareRecordMediaAsset(result.assets[0], signal, budget);
}
export async function prepareRecordMediaAsset(asset: ImagePicker.ImagePickerAsset, signal: AbortSignal, budget?: number): Promise<RecordMediaPhoto> {
  if (!asset?.uri) throw Error('Chưa chọn được ảnh.');
  const photo = await preparePhoto(asset.uri, signal, budget);
  return { ...photo, bytes: () => new File(photo.uri).arrayBuffer() };
}
