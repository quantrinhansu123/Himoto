import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { uuid } from 'expo';
import { router } from 'expo-router';
import { mobileLifecycleActions, type MobileLifecycleInput, type MobileLifecycleResult } from '../../../shared/mobile-contract-lifecycle';
import { useSession } from '@/providers/session';
import { haptics } from '@/lib/haptics';
import { pendingWrites } from '@/lib/pending-writes';
import { releasePendingOnRejection } from '@/lib/write-error';
import { toast } from '@/components/toast';

export function useContractLifecycleWrite(id: string) {
  const { api, session } = useSession(), cache = useQueryClient();
  const operations = useMemo(() => mobileLifecycleActions.map(a => `lifecycle.${a}:${id}`), [id]);
  const scope = useMemo(() => api && session ? { origin: api.origin, userId: session.user.id, storeId: session.user.allStores ? null : session.user.storeId, allStores: session.user.allStores } : null, [api, session]);
  const epoch = useRef({ generation: 0 }), running = useRef(false);
  useEffect(() => { const guard = epoch.current; guard.generation++; return () => { guard.generation++; }; }, [api, session]);
  const active = (version: number) => epoch.current.generation === version;
  const [pending, setPending] = useState<{ key: string; operation: string } | null>(null), [receipt, setReceipt] = useState<MobileLifecycleResult | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const query = useQuery({
    queryKey: ['contract-lifecycle', api?.origin, session?.user.id, session?.user.storeId, session?.user.allStores, id], retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
    enabled: !!api && !!scope, queryFn: async ({ signal }) => {
      const entries = (await pendingWrites.list(scope!, true)).filter(e => operations.includes(e.operation));
      if (signal.aborted) throw Error('Đã dừng tải.');
      if (entries.length > 1) throw Error('Có nhiều thao tác trạng thái chưa đối chiếu. Vào Tài khoản để xử lý từng mã.');
      const entry = entries[0] || null;
      if (entry) {
        const found = await api!.lifecycleResult(entry.key, signal);
        if (found.result && found.result.operation !== entry.operation) throw Error('Kết quả không khớp thao tác tình trạng hợp đồng. Giữ mã để đối chiếu.');
        return { entry, result: found.result, context: null };
      }
      return { entry: null, result: null, context: await api!.contractLifecycle(id, signal) };
    }
  });
  const entry = pending || query.data?.entry || null, proof = receipt || query.data?.result || null;
  function invalidate() {
    cache.removeQueries({ queryKey: ['telegram', 'contract'] });
    cache.removeQueries({ queryKey: ['telegram', 'inline'] });
    for (const queryKey of [['record'], ['contract-detail'], ['contract-detail-lifecycle'], ['catalogue'], ['overview'], ['finance'], ['renewal-preparation'], ['return-preparation'], ['vehicle'], ['cashbook'], ['cashbook-accounts'], ['contract-history'], ['telegram']]) void cache.invalidateQueries({ queryKey });
  }
  async function save(input: MobileLifecycleInput, beforeNavigate?: () => void) {
    if (!api || !scope || query.isError || entry || running.current || !query.data?.context) return;
    const version = epoch.current.generation; running.current = true; setBusy(true); setError('');
    let reservedEntry: { key: string; operation: string } | null = null;
    try {
      const reserved = await pendingWrites.reserveExclusive(scope, `lifecycle.${input.action}:${id}`, operations, () => uuid.v4().toLowerCase());
      if (!active(version)) return; setPending({ key: reserved.key, operation: reserved.operation });
      if (!reserved.created) { const found = await api.lifecycleResult(reserved.key); if (found.result && found.result.operation !== reserved.operation) throw Error('Kết quả không khớp thao tác gốc. Giữ mã để đối chiếu.'); if (active(version)) setReceipt(found.result); return; }
      reservedEntry = { key: reserved.key, operation: reserved.operation };
      const found = await api.saveContractLifecycle(id, input, reserved.key);
      await pendingWrites.complete(scope, reserved.operation, reserved.key).catch(() => {});
      if (active(version)) {
        setPending(null);
        setReceipt(found);
        invalidate();
        haptics.success();
        toast.success('Đã cập nhật tình trạng hợp đồng.');
        beforeNavigate?.();
        router.dismissTo({ pathname: '/record/[kind]/[id]', params: { kind: 'contracts', id } });
      }
    } catch (cause) {
      if (reservedEntry && await releasePendingOnRejection(scope, reservedEntry.operation, reservedEntry.key, cause)) {
        if (active(version)) setPending(null);
      }
      if (active(version)) setError((cause as Error).message);
    }
    finally { running.current = false; if (active(version)) setBusy(false); }
  }
  async function resolve() {
    if (!api || !scope || !entry || running.current) return;
    const version = epoch.current.generation; running.current = true; setBusy(true); setError('');
    try {
      const result = await api.resolveWrite(entry.key, entry.operation); if (!active(version)) return;
      if (result.status === 'committed') {
        const found = await api.lifecycleResult(entry.key); if (!active(version)) return;
        if (!found.result || found.result.operation !== entry.operation) throw Error('Chưa tải được kết quả gốc. Giữ mã để đối chiếu.');
        setReceipt(found.result); invalidate();
      } else {
        await pendingWrites.complete(scope, entry.operation, entry.key); if (!active(version)) return;
        setPending(null); setNotice('Thao tác chưa được ghi; mã cũ đã khóa. Kiểm tra tình trạng mới nhất trước khi tiếp tục.'); await query.refetch();
      }
    } catch (cause) { if (active(version)) setError((cause as Error).message); }
    finally { running.current = false; if (active(version)) setBusy(false); }
  }
  async function acknowledge(beforeOpen: () => void, next?: () => void) {
    if (!scope || !entry || !proof || running.current) return;
    const version = epoch.current.generation; running.current = true; setBusy(true); setError('');
    try { await pendingWrites.complete(scope, entry.operation, entry.key); if (active(version)) { invalidate(); beforeOpen(); if (next) next(); else router.dismissTo({ pathname: '/record/[kind]/[id]', params: { kind: 'contracts', id } }); } }
    catch (cause) { if (active(version)) setError((cause as Error).message); }
    finally { running.current = false; if (active(version)) setBusy(false); }
  }
  return { query, entry, proof, busy, error, notice, save, resolve, acknowledge };
}
