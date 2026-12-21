import { uuid } from 'expo';
import { File, Paths } from 'expo-file-system';
import { EXPLANATION_REQUEST_ID, EXPLANATION_KIND_LABELS, EXPLANATION_MAX_PHOTOS, EXPLANATION_MAX_UPLOAD_BYTES, type ExplanationKind } from '../../../shared/attendance-explanations';
import { openPhotoDatabase } from './photo-batch-store';
import type { RecordMediaPhoto } from './record-media-photo';

export type ExplanationDraft = {
  kind: ExplanationKind; date: string; store: string; reason: string;
  photos: RecordMediaPhoto[]; requestId: string;
};
type Stored = Omit<ExplanationDraft, 'photos'> & { photos: Pick<RecordMediaPhoto, 'width' | 'height' | 'size'>[] };

// Keep the text, request ID and all selected images together in one encrypted SQLite row.
// Only temporary previews are materialized in the cache, never the original image.
export async function openExplanationDraft(scope: string) {
  const db = await openPhotoDatabase();
  await db.execAsync(`CREATE TABLE IF NOT EXISTS explanation_drafts (
    scope TEXT PRIMARY KEY, metadata TEXT NOT NULL, a BLOB, b BLOB, c BLOB, d BLOB)`);
  let persisted: RecordMediaPhoto[] | undefined;
  let queue = Promise.resolve();
  function enqueue(action: () => Promise<void>) {
    const job = queue.then(action);
    queue = job.catch(() => {});
    return job;
  }
  return {
    async read(): Promise<ExplanationDraft | null> {
      await queue;
      const row = await db.getFirstAsync<{ metadata: string; a: Uint8Array; b: Uint8Array; c: Uint8Array; d: Uint8Array }>(
        'SELECT * FROM explanation_drafts WHERE scope=?', scope);
      if (!row) return null;
      const draft: Stored = JSON.parse(row.metadata);
      const bytes = [row.a, row.b, row.c, row.d];
      if (!Object.hasOwn(EXPLANATION_KIND_LABELS, draft.kind) || typeof draft.reason !== 'string' ||
          (draft.requestId && !EXPLANATION_REQUEST_ID.test(draft.requestId)) || !Array.isArray(draft.photos) || draft.photos.length > EXPLANATION_MAX_PHOTOS ||
          draft.photos.some((item, i) => !item.size || bytes[i]?.byteLength !== item.size)) {
        throw Error('Bản nháp không đầy đủ. Kiểm tra trước khi gửi.');
      }
      const photos: RecordMediaPhoto[] = [];
      try {
        for (const [index, item] of draft.photos.entries()) {
          const file = new File(Paths.cache, `explanation-${uuid.v4()}.jpg`);
          const data = bytes[index];
          photos.push({ ...item, uri: file.uri, mimeType: 'image/jpeg', bytes: async () => data.slice().buffer,
            dispose() { if (file.exists) file.delete(); } });
          file.create({ overwrite: false });
          await file.write(data);
        }
        persisted = photos;
        return { ...draft, photos };
      } catch (error) { photos.forEach(photo => photo.dispose()); throw error; }
    },
    save(draft: ExplanationDraft) {
      return enqueue(async () => {
        const metadata = JSON.stringify({ ...draft, photos: draft.photos.map(({ width, height, size }) => ({ width, height, size })) });
        if (draft.photos === persisted) {
          const result = await db.runAsync('UPDATE explanation_drafts SET metadata=? WHERE scope=?', metadata, scope);
          if (result.changes === 1) return;
        }
        const bytes = await Promise.all(draft.photos.map(async photo => new Uint8Array(await photo.bytes())));
        if (bytes.length > EXPLANATION_MAX_PHOTOS || bytes.some((data, i) => data.byteLength !== draft.photos[i].size) ||
            bytes.reduce((total, data) => total + data.byteLength, 0) > EXPLANATION_MAX_UPLOAD_BYTES) throw Error('Ảnh giải trình không hợp lệ.');
        await db.runAsync('INSERT OR REPLACE INTO explanation_drafts(scope,metadata,a,b,c,d) VALUES(?,?,?,?,?,?)',
          scope, metadata, bytes[0] ?? null, bytes[1] ?? null, bytes[2] ?? null, bytes[3] ?? null);
        persisted = draft.photos;
      });
    },
    clear() {
      return enqueue(async () => {
        await db.runAsync('DELETE FROM explanation_drafts WHERE scope=?', scope);
        persisted = undefined;
      });
    },
    async release(photos: RecordMediaPhoto[]) {
      await queue;
      photos.forEach(photo => photo.dispose());
    },
  };
}
