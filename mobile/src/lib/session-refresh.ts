import { uuid } from 'expo';
import { ApiError, createApi } from './api';
import { sessionStore } from './session-store';
import type { StoredSession } from './session-codec';

const flights = new Map<string, Promise<StoredSession>>();
const accessTokens = new Map<string, string>();
let accessVersion = 0;
const accessListeners = new Set<() => void>();
export const sessionFamily = (session: Pick<StoredSession, 'token' | 'sessionId'>) => session.sessionId || session.token;
export function getAccessVersion() { return accessVersion; }
export function subscribeAccessVersion(listener: () => void) {
  accessListeners.add(listener);
  return () => { accessListeners.delete(listener); };
}
export function rememberAccess(origin: string, session: StoredSession) {
  const key = `${origin}:${sessionFamily(session)}`;
  const prev = accessTokens.get(key);
  accessTokens.set(key, session.token);
  if (prev !== session.token) {
    accessVersion++;
    accessListeners.forEach(fn => { try { fn(); } catch {} });
  }
  return session;
}
export const currentAccess = (origin: string, family: string, fallback: string) => accessTokens.get(`${origin}:${family}`) || fallback;
const expired = () => new ApiError('Phiên đã hết hạn. Vui lòng đăng nhập lại.', 401, 'SESSION_EXPIRED');

export async function freshSession(origin: string, expectedFamily?: string, force = false, depth = 0): Promise<StoredSession> {
  const stored = await sessionStore.read(origin);
  if (!stored || expectedFamily && sessionFamily(stored) !== expectedFamily) throw expired();
  const family = sessionFamily(stored), key = `${origin}:${family}`;
  if (!stored.refreshToken || !force && Date.parse(stored.expiresAt) > Date.now() + 60000) return rememberAccess(origin, stored);
  const existing = flights.get(key); if (existing) return existing;
  const promise = (async () => {
    const reserved = await sessionStore.rotation(origin, stored.token, () => uuid.v4().toLowerCase());
    if (!reserved?.refreshToken || !reserved.rotationId) throw expired();
    const next = await createApi(origin).refreshSession(reserved.refreshToken, reserved.rotationId);
    if (next.sessionId !== reserved.sessionId) throw new ApiError('Kết quả gia hạn không thuộc phiên này.', 502, 'INVALID_RESPONSE');
    if (!await sessionStore.update(origin, reserved.token, {...next,...(reserved.user?.allowedStores?{user:reserved.user}:{})})) throw expired();
    const saved = await sessionStore.read(origin);
    if (!saved || sessionFamily(saved) !== family) throw expired();
    return rememberAccess(origin, saved);
  })().finally(() => { flights.delete(key); });
  flights.set(key, promise);
  const next = await promise;
  // A lost response can be recovered after its 15-minute access token expired.
  // Cap recursion to 1 retry so a device with fast clock skew can never infinite-loop.
  return depth < 1 && Date.parse(next.expiresAt) <= Date.now() + 60000 ? freshSession(origin, family, false, depth + 1) : next;
}
export function sessionAccess(origin: string, session: Pick<StoredSession, 'token' | 'sessionId' | 'user'>,storeId?:number) {
  const family = sessionFamily(session);
  return {
    token: async (force = false) => (await freshSession(origin, family, force)).token,
    current: () => currentAccess(origin, family, session.token),
    storeId:storeId??(session.user?.allowedStores?session.user.storeId??undefined:undefined),
  };
}
