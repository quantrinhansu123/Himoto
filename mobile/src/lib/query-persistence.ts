import type { QueryClient, QueryKey } from '@tanstack/react-query';
import type { OfflineStore } from './offline-store';
import { OFFLINE_TTL, GPS_CACHE_TTL } from './offline-policy';
import { isMobileGpsWorkspace } from '../../../shared/mobile-gps';
import { ApiError } from './api';
import { offlineStatus } from './offline-status';

// Lookup data only. Never restore write receipts, editable preparations, media
// permissions, signed URLs, credentials or a pending transaction as confirmed.
const lookupFamilies = new Set([
  'workspace', 'overview', 'catalogue', 'record', 'vehicle-profile',
  'fleet-inventory', 'vehicle-history', 'vehicle-contracts', 'transfer-history',
  'directory', 'staff-organization', 'store-contracts', 'operations', 'operations-overview',
  'cashbook', 'cashbook-accounts', 'cashbook-account-transactions',
  'report-options', 'sales-report', 'dashboard', 'shifts', 'duty-roster',
  'attendance', 'guide-faq', 'notifications', 'notification-activity',
  'notification-list', 'reminder-history', 'reminder-contracts',
  'batteries', 'contract-types', 'gps-devices',
]);
export interface LookupSnapshot { key: QueryKey; data: unknown; updatedAt: number }
const lookupTtl=(key:QueryKey)=>key[0]==='gps-devices'?GPS_CACHE_TTL:OFFLINE_TTL;
export function persistableLookup(key: QueryKey) {
  return lookupFamilies.has(String(key[0])) && !/hm1_|hmr2_/.test(JSON.stringify(key));
}
/** Tab navigation keeps screens mounted; revalidate stale lookups without
 * touching transactional preparations or cancelling an already running read. */
export function refreshActiveLookups(client: QueryClient) {
  return client.refetchQueries({ type: 'active', stale: true,
    predicate: query => persistableLookup(query.queryKey),
  }, { cancelRefetch: false });
}
/** A tab tap refreshes its reads in the background, including fresh cache.
 * Inactive destinations are marked stale and load on mount. Never touch writes. */
type TabPressListener = () => void;
function tabListenerMap(): Map<string, Set<TabPressListener>> {
  const host = globalThis as { __himotoTabPressListeners?: Map<string, Set<TabPressListener>> };
  if (!host.__himotoTabPressListeners) host.__himotoTabPressListeners = new Map();
  return host.__himotoTabPressListeners;
}
export function notifyTabPress(tab: string) {
  const listeners = tabListenerMap().get(tab);
  if (!listeners) return;
  for (const fn of listeners) {
    try { fn(); } catch {}
  }
}
export function refreshTabLookups(client: QueryClient, tab: string) {
  const families: Record<string, readonly string[]> = {
    index: ['overview', 'workspace', 'operations', 'operations-overview'],
    vehicles: ['catalogue', 'workspace'], contracts: ['catalogue', 'workspace'],
    customers: ['catalogue', 'workspace'], account: ['workspace'],
  };
  return client.invalidateQueries({ refetchType: 'active', predicate: query => {
    const family = String(query.queryKey[0]);
    if (!persistableLookup(query.queryKey) || !families[tab]?.includes(family)) return false;
    return family !== 'catalogue' || query.queryKey.includes(tab);
  } }, { cancelRefetch: false });
}
export function lookupSnapshot(key: QueryKey, data: unknown, updatedAt: number): LookupSnapshot | null {
  if (!persistableLookup(key) || data === undefined || !Number.isFinite(updatedAt) || updatedAt <= 0) return null;
  if(key[0]==='gps-devices') {
    if(!isMobileGpsWorkspace(data)||data.events.length||data.eventDevices.length)return null;
    // Offline fallbacks are successful Query reads, but cannot extend GPS age.
    updatedAt=Math.min(updatedAt,Date.parse(data.observedAt));
    data={...data,canMap:false};
  }
  // A long scrolling session must not turn the next launch into a huge hydration.
  if (data && typeof data === 'object' && 'pages' in data && 'pageParams' in data) {
    const infinite = data as { pages: unknown[]; pageParams: unknown[] };
    if (!Array.isArray(infinite.pages) || !Array.isArray(infinite.pageParams)) return null;
    data = { ...data, pages: infinite.pages.slice(0, 3), pageParams: infinite.pageParams.slice(0, 3) };
  }
  return { key, data, updatedAt };
}
export async function restoreLookupQueries(client: QueryClient, store: OfflineStore, scope: string, active: () => boolean, now = Date.now()) {
  const snapshots = await store.readQueries(scope);
  if (!active()) return;
  for (const value of snapshots) {
    if (!value || typeof value !== 'object') continue;
    const row = value as LookupSnapshot;
    if (!Array.isArray(row.key) || !persistableLookup(row.key) || row.data === undefined ||
      !Number.isFinite(row.updatedAt) || row.updatedAt > now || now - row.updatedAt >= lookupTtl(row.key)) continue;
    if(row.key[0]==='gps-devices'&&(!isMobileGpsWorkspace(row.data)||row.data.events.length||row.data.eventDevices.length||now-Date.parse(row.data.observedAt)>=GPS_CACHE_TTL))continue;
    const existing = client.getQueryState(row.key);
    if (!existing || existing.dataUpdatedAt < row.updatedAt) {
      client.setQueryData(row.key, row.data, { updatedAt: row.updatedAt });
      // Show immediately, but verify on mount even when saved just before exit.
      void client.invalidateQueries({ queryKey: row.key, exact: true, refetchType: 'none' });
    }
  }
}
export function persistLookupQueries(client: QueryClient, store: OfflineStore, scope: string, active: () => boolean, isForeground: () => boolean = () => true) {
  let alive = true;
  let writes: Promise<unknown> = Promise.resolve();
  const unsubscribe = client.getQueryCache().subscribe(event => {
    if (event.type !== 'updated' || !persistableLookup(event.query.queryKey)) return;
    const { query } = event, hash = query.queryHash;
    if (event.action.type === 'error') {
      const error = event.action.error, { data, dataUpdatedAt } = query.state;
      if (error instanceof ApiError && [401,403,404].includes(error.status) && data !== undefined)
        query.setState({ data: undefined, dataUpdatedAt: 0 });
      if (alive && active() && data !== undefined && Date.now() - dataUpdatedAt < lookupTtl(query.queryKey) &&
        (query.queryKey[0]!=='gps-devices'||isMobileGpsWorkspace(data)&&Date.now()-Date.parse(data.observedAt)<GPS_CACHE_TTL) &&
        error instanceof ApiError && !['INVALID_RESPONSE','CONFIGURATION','SESSION_CHANGED'].includes(error.code) &&
        (error.status === 0 || error.status >= 500 || error.status === 429)) {
        if (isForeground()) {
          if (error.status === 0) offlineStatus.update({ connected: false });
          offlineStatus.servedCache(dataUpdatedAt);
        }
        // Keep a loaded lookup visible when its background refresh fails. Its
        // original timestamp stays stale; reconnect/focus still revalidates it.
        client.setQueryData(query.queryKey, data, { updatedAt: dataUpdatedAt });
        return;
      }
    }
    if (event.action.type === 'invalidate' || event.action.type === 'error') {
      writes = writes.then(() => alive && active() ? store.removeQuery(scope, hash) : undefined).catch(() => {});
    } else if (event.action.type === 'success' && !query.state.isInvalidated) {
      const snapshot = lookupSnapshot(query.queryKey, query.state.data, query.state.dataUpdatedAt);
      if (snapshot) writes = writes.then(() => alive && active() ? store.cacheQuery(scope, hash, snapshot) : undefined).catch(() => {});
    }
  });
  return () => { alive = false; unsubscribe(); };
}
