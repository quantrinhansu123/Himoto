import { Directory, File, Paths } from 'expo-file-system';
import { uuid } from 'expo';
import { isWorkDigest, isWorkUuid } from '../../../shared/mobile-contract-work';
import { MOBILE_CONTRACT_VIDEO_SECONDS, MOBILE_MAX_VIDEO_BYTES } from '../../../shared/mobile-video';
import type { RecordVideo } from './record-video';

export type WorkLocalVideo = { id: string; slot: string; video: RecordVideo; savedTo?: number };

const slots = ['rental-video-1', 'rental-video-2', 'rental-video-3'] as const;
type Slot = typeof slots[number];
const extensions = ['mp4', 'mov', 'm4v', 'webm'] as const;
type Extension = typeof extensions[number];
type Entry = { id: string; extension: Extension; bytes: number; sha256: string; duration: number | null };

function invalid(): never {
  throw Error('Không đọc hoặc giữ được video bản nháp. Kiểm tra tệp trước khi tiếp tục.');
}

function parse(value: unknown): Entry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const { id, extension, bytes, sha256, duration } = value as Entry;
  if (!isWorkUuid(id) || !extensions.includes(extension) || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MOBILE_MAX_VIDEO_BYTES ||
      !isWorkDigest(sha256) || (duration !== null && (!Number.isFinite(duration) || duration <= 0 || duration > MOBILE_CONTRACT_VIDEO_SECONDS))) return invalid();
  return { id, extension, bytes, sha256, duration };
}

/** Sidecar files keep the sealed draft manifest readable by installed builds during an OTA rollback. */
export function draftWorkVideoFiles(directory: Directory) {
  function metadata(slot: Slot) { return new File(directory, `${slot}.json`); }
  function data(entry: Entry) { return new File(directory, `${entry.id}.${entry.extension}`); }

  async function read(slot: Slot) {
    const file = metadata(slot);
    if (!file.exists) return null;
    if (file.size > 1024) return invalid();
    return parse(JSON.parse(await file.text()));
  }

  async function restore(slot: Slot, entry: Entry): Promise<WorkLocalVideo> {
    const file = data(entry);
    const digest = async () => {
      if (!file.exists || file.size !== entry.bytes || await file.digest('SHA-256') !== entry.sha256) return invalid();
      return entry.sha256;
    };
    await digest();
    return { id: entry.id, slot, video: { uri: file.uri, name: file.name, mimeType: entry.extension === 'mov' ? 'video/quicktime' : entry.extension === 'webm' ? 'video/webm' : 'video/mp4',
      size: entry.bytes, duration: entry.duration, blob: file, sha256: digest, dispose: () => { /* The draft owns the copied file. */ } } };
  }

  function deleteOwned(file: File) { if (file.exists) { try { file.delete(); } catch { /* Keep the orphan out of the queue. */ } } }

  return {
    async list() {
      const rows: WorkLocalVideo[] = [];
      for (const slot of slots) {
        const entry = await read(slot);
        if (entry) rows.push(await restore(slot, entry));
      }
      return rows;
    },
    async add(row: WorkLocalVideo) {
      const slot = slots.find(value => value === row.slot);
      if (!slot || !isWorkUuid(row.id) || row.savedTo !== undefined) return invalid();
      const uri = new URL(row.video.uri), cache = new URL(Paths.cache.uri).href.replace(/\/?$/, '/');
      if (uri.protocol !== 'file:' || !uri.href.startsWith(cache) || uri.search || uri.hash) return invalid();
      const original = new File(uri.href);
      const extension = extensions.find(value => original.name.toLowerCase().endsWith(`.${value}`));
      if (!extension || !original.exists || original.size !== row.video.size) return invalid();
      const entry = parse({ id: row.id, extension, bytes: row.video.size, duration: row.video.duration, sha256: await original.digest('SHA-256') });
      directory.create({ intermediates: true, idempotent: true });
      const destination = data(entry), index = metadata(slot);
      if (index.exists || destination.exists) return invalid();
      const pending = new File(directory, `${uuid.v4().toLowerCase()}.pending`);
      const pendingUri = pending.uri;
      try {
        await original.copy(destination, { overwrite: false });
        const result = await restore(slot, entry);
        pending.create({ overwrite: false });
        const serialized = JSON.stringify(entry);
        await pending.write(serialized);
        if (await pending.text() !== serialized || index.exists) return invalid();
        pending.move(index);
        return result;
      } catch (cause) {
        if (!index.exists) deleteOwned(destination);
        throw cause;
      } finally { deleteOwned(new File(pendingUri)); }
    },
    async remove(id: string) {
      if (!isWorkUuid(id)) return invalid();
      for (const slot of slots) {
        const entry = await read(slot);
        if (entry?.id !== id) continue;
        metadata(slot).delete();
        deleteOwned(data(entry));
        return;
      }
    },
  };
}
