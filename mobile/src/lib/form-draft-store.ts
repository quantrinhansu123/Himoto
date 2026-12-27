import { Platform } from 'react-native';
import { File, Paths } from 'expo-file-system';

const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
const SAFE_KEY = /^[a-z0-9:_-]{1,120}$/i;

function safeFileName(key: string) {
  const cleaned = key.replace(/[^a-z0-9_-]/gi, '_').slice(0, 96);
  return `himoto-draft-${cleaned}.json`;
}

function webStorageKey(key: string) {
  return `himoto:form-draft:v1:${key}`;
}

/**
 * Lightweight 24h local form draft store (native FileSystem / web sessionStorage).
 * Only stores user form inputs — never tokens, credentials or confirmed payment receipts.
 */
export async function readFormDraft<T>(key: string): Promise<T | null> {
  if (!SAFE_KEY.test(key)) return null;
  try {
    let raw: string | null = null;
    if (Platform.OS === 'web') {
      raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(webStorageKey(key)) : null;
    } else {
      const file = new File(Paths.document, safeFileName(key));
      if (!file.exists) return null;
      raw = await file.text();
    }
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; data?: T };
    if (!parsed || typeof parsed.savedAt !== 'number' || Date.now() - parsed.savedAt > DRAFT_TTL_MS) {
      await clearFormDraft(key);
      return null;
    }
    return parsed.data ?? null;
  } catch {
    return null;
  }
}

export async function writeFormDraft<T>(key: string, data: T): Promise<void> {
  if (!SAFE_KEY.test(key)) return;
  const payload = JSON.stringify({ savedAt: Date.now(), data });
  if (payload.length > 64 * 1024) return;
  try {
    if (Platform.OS === 'web') {
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(webStorageKey(key), payload);
      return;
    }
    const file = new File(Paths.document, safeFileName(key));
    if (!file.exists) file.create({ overwrite: true });
    await file.write(payload);
  } catch {
    /* Best-effort form recovery; never block typing. */
  }
}

export async function clearFormDraft(key: string): Promise<void> {
  if (!SAFE_KEY.test(key)) return;
  try {
    if (Platform.OS === 'web') {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(webStorageKey(key));
      return;
    }
    const file = new File(Paths.document, safeFileName(key));
    if (file.exists) file.delete();
  } catch {
    /* Best-effort cleanup. */
  }
}
