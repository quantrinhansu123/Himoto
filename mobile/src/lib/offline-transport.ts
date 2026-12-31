import { ApiError } from './api';
import { cacheableRead, offlineOperation } from './offline-policy';
import { offlineStatus } from './offline-status';
import type { OfflineStore } from './offline-store';

export interface OfflineTransport {
  execute<T>(path: string, validate: (value: unknown) => value is T, options: RequestInit, send: () => Promise<T>, timeout: number): Promise<T>;
}
export function createOfflineTransport(store: OfflineStore, scope: string, active: () => boolean | Promise<boolean>, isForeground: () => boolean = () => true): OfflineTransport {
  let lastFailedAt = 0;
  return {
    async execute<T>(path: string, validate: (value: unknown) => value is T, options: RequestInit, send: () => Promise<T>, timeout: number) {
      const method = options.method || 'GET', readable = cacheableRead(path, method);
      const operation = offlineOperation(path, method);
      const key = new Headers(options.headers).get('Idempotency-Key');
      const resolveKey = /^\/write-requests\/([0-9a-f-]+)\/resolve$/.exec(path)?.[1];
      if (!await active()) throw new ApiError('Phiên làm việc đã thay đổi.', 401, 'SESSION_CHANGED');
      if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      // Read connectivity when executing. A transport can be replaced during
      // session restoration; retaining a global listener would leak every copy.
      if (offlineStatus.get().connected) lastFailedAt = 0;
      else if (lastFailedAt === 0) lastFailedAt = Date.now();
      if (resolveKey) await store.pause(scope, resolveKey);
      const queued = operation && key && typeof options.body === 'string'
        ? await store.enqueue(scope, key, path, method, options.body, timeout + 30000) : null;
      try {
        const shouldProbe = readable && !queued && lastFailedAt > 0 && (Date.now() - lastFailedAt >= 20000);
        if (!offlineStatus.get().connected && !shouldProbe && (readable || queued)) throw new ApiError('Đang ngoại tuyến.', 0, 'NETWORK');
        const data = await send();
        if (!await active()) throw new ApiError('Phiên làm việc đã thay đổi.', 401, 'SESSION_CHANGED');
        lastFailedAt = 0;
        const currentStatus = offlineStatus.get();
        if (!currentStatus.connected || currentStatus.cachedAt !== null || currentStatus.error) {
          offlineStatus.update({ connected: true, cachedAt: null, error: '' });
        }
        if (readable) await store.cache(scope, path, data).catch(() => {
          offlineStatus.update({ error: 'Chưa lưu được dữ liệu tra cứu trên máy.' });
        });
        if (queued) await store.remove(scope, queued.key);
        if (resolveKey) {
          const [origin, userId] = JSON.parse(scope) as [string, number];
          await store.resolvedForActor(origin, userId, resolveKey);
        }
        if (key && !resolveKey) await store.clearCache(scope).catch(() => {});
        return data;
      } catch (error) {
        if(readable&&error instanceof ApiError&&[401,403,404].includes(error.status))await store.invalidateRead(scope,path).catch(()=>{});
        const network = error instanceof ApiError && !['INVALID_RESPONSE', 'CONFIGURATION', 'SESSION_CHANGED'].includes(error.code) && (error.status === 0 || error.status >= 500 || error.status === 429);
        const validationRejected = error instanceof ApiError && (
          [400, 403, 404, 413, 415, 422].includes(error.status) ||
          (error.status === 409 && !['REVIEW_REQUIRED', 'REQUEST_IN_PROGRESS', 'IDEMPOTENCY_CONFLICT', 'REQUEST_KEY_REUSED', 'KEY_REUSED', 'REQUEST_CANCELLED'].includes(error.code))
        );
        if (queued) {
          if (validationRejected) await store.remove(scope, queued.key).catch(() => {});
          else await store.failed(scope, queued.key, (error as Error).message, network, queued.attempts);
        }
        if (!await active() || options.signal?.aborted) throw error;
        const foreground = isForeground();
        if (error instanceof ApiError && error.status === 0 && foreground) {
          lastFailedAt = Date.now();
          offlineStatus.update({ connected: false });
        } else if (network && !offlineStatus.get().connected) {
          lastFailedAt = Date.now();
        }
        if (network && readable) {
          const cached = await store.read(scope, path).catch(() => null);
          if (!await active() || options.signal?.aborted) throw error;
          if (cached && validate(cached.data)) {
            if (foreground) offlineStatus.servedCache(cached.savedAt);
            return cached.data;
          }
          if (error instanceof ApiError && error.status > 0) throw error;
          const maxAge = path.split('?')[0] === '/gps/devices' ? '5 phút' : '24 giờ';
          throw new ApiError(`Chưa có dữ liệu này được lưu trên máy hoặc dữ liệu đã quá ${maxAge}. Kết nối mạng để tải lần đầu; bản đang soạn vẫn được giữ.`, 0, 'OFFLINE_CACHE_MISS');
        }
        if (queued && network) throw new ApiError('Đã lưu thao tác trên máy, chờ đồng bộ. Máy chủ chưa xác nhận; xem trạng thái trong Tài khoản.', 0, 'OFFLINE_QUEUED');
        throw error;
      }
    },
  };
}
