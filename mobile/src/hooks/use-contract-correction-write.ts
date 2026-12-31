import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { uuid } from 'expo';
import { router } from 'expo-router';
import type { MobileCorrectionKind, MobileReceiptCorrectionInput, MobileReceiptReclassificationInput, MobileRenewalCorrectionInput, MobileContractCorrectionResult } from '../../../shared/mobile-contract-corrections';
import { useSession } from '@/providers/session';
import { haptics } from '@/lib/haptics';
import { pendingWrites } from '@/lib/pending-writes';
import { releasePendingOnRejection } from '@/lib/write-error';
import { toast } from '@/components/toast';

export function useContractCorrectionWrite(
  id: string,
  kind: MobileCorrectionKind,
  options?: { returnTo?: 'telegram'; eventKey?: string },
) {
  const { api, session } = useSession(), cache = useQueryClient(), operation = `correction.${kind}:${id}`;
  const scope = useMemo(() => api && session ? { origin: api.origin, userId: session.user.id, storeId: session.user.allStores ? null : session.user.storeId, allStores: session.user.allStores } : null, [api, session]);
  const epoch = useRef({ generation: 0 }), running = useRef(false);
  useEffect(() => { const guard = epoch.current; guard.generation++; return () => { guard.generation++; }; }, [api, session]);
  const active = (version: number) => epoch.current.generation === version;
  const [pending, setPending] = useState<string | null>(null), [receipt, setReceipt] = useState<MobileContractCorrectionResult | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const query = useQuery({
    queryKey: ['contract-correction', kind, api?.origin, session?.user.id, session?.user.storeId, session?.user.allStores, id], retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
    enabled: !!api && !!scope, queryFn: async ({ signal }) => {
      const key = await pendingWrites.lookup(scope!, operation);
      if (signal.aborted) throw Error('Đã dừng tải.');
      if (key) {
        const found = await api!.contractCorrectionResult(kind, key, signal);
        if (found.result && found.result.operation !== operation) throw Error('Kết quả sửa không khớp hợp đồng. Giữ mã để đối chiếu.');
        return { key, result: found.result, context: null };
      }
      const context = kind === "receipts" ? await api!.receiptCorrections(id, signal) : await api!.renewalCorrections(id, signal);
      return { key: null, result: null, context };
    }
  });
  const key = pending || query.data?.key || null, proof = receipt || query.data?.result || null;
  function invalidate() {
    cache.removeQueries({ queryKey: ['telegram', 'contract'] });
    cache.removeQueries({ queryKey: ['telegram', 'inline'] });
    for (const queryKey of [['telegram'], ['record'], ['contract-detail'], ['catalogue'], ['overview'], ['dashboard'], ['deposit-refund'], ['contract-approval-context'], ['contract-approval'], ['finance'], ['renewal-preparation'], ['return-preparation'], ['cashbook'], ['cashbook-accounts'], ['contract-history'], ['renewal-periods']]) void cache.invalidateQueries({ queryKey });
  }
  async function save(
    input: MobileReceiptCorrectionInput | MobileReceiptReclassificationInput | MobileRenewalCorrectionInput,
    beforeNavigate?: () => void,
  ) {
    if (!api || !scope || query.isError || key || running.current || !query.data?.context) return;
    const version = epoch.current.generation; running.current = true; setBusy(true); setError('');
    let reservedKey: string | null = null;
    try {
      const reserved = await pendingWrites.reserveExclusive(scope, operation, [operation], () => uuid.v4().toLowerCase());
      if (!active(version)) return; setPending(reserved.key);
      if (!reserved.created) { const found = await api.contractCorrectionResult(kind, reserved.key); if (found.result && found.result.operation !== operation) throw Error('Kết quả sửa không khớp hợp đồng gốc. Giữ mã để đối chiếu.'); if (active(version)) setReceipt(found.result); return; }
      reservedKey = reserved.key;
      const found = await api.saveContractCorrection(id, kind, input, reserved.key);
      await pendingWrites.complete(scope, operation, reserved.key).catch(() => {});
      if (active(version)) {
        setPending(null);
        setReceipt(found);
        invalidate();
        haptics.success();
        toast.success('Đã lưu thay đổi phiếu thu/gia hạn.');
        beforeNavigate?.();
        if (options?.returnTo === 'telegram') {
          if (router.canGoBack()) router.back();
          else router.replace({ pathname: '/contract-telegram/[id]', params: { id, ...(options.eventKey ? { event: options.eventKey } : {}) } });
        } else {
          router.dismissTo({ pathname: '/record/[kind]/[id]', params: { kind: 'contracts', id } });
        }
      }
    } catch (cause) {
      if (reservedKey && await releasePendingOnRejection(scope, operation, reservedKey, cause)) {
        if (active(version)) setPending(null);
      }
      if (active(version)) setError((cause as Error).message);
    }
    finally { running.current = false; if (active(version)) setBusy(false); }
  }
  async function resolve() {
    if (!api || !scope || !key || running.current) return;
    const version = epoch.current.generation; running.current = true; setBusy(true); setError('');
    try {
      const result = await api.resolveWrite(key, operation); if (!active(version)) return;
      if (result.status === 'committed') {
        const found = await api.contractCorrectionResult(kind, key); if (!active(version)) return;
        if (!found.result || found.result.operation !== operation) throw Error('Chưa tải được kết quả sửa. Giữ mã để đối chiếu.');
        setReceipt(found.result); invalidate();
      } else {
        await pendingWrites.complete(scope, operation, key); if (!active(version)) return;
        setPending(null); setNotice('Lần sửa trước chưa được ghi; mã cũ đã khóa. Nội dung đang nhập được giữ để kiểm tra trước khi lưu lại.'); await query.refetch();
      }
    } catch (cause) { if (active(version)) setError((cause as Error).message); }
    finally { running.current = false; if (active(version)) setBusy(false); }
  }
  async function acknowledge(beforeOpen: () => void, next?: () => void) {
    if (!scope || !key || !proof || running.current) return;
    const version = epoch.current.generation; running.current = true; setBusy(true); setError('');
    try { await pendingWrites.complete(scope, operation, key); if (active(version)) { invalidate(); beforeOpen(); if (next) next(); else router.dismissTo({ pathname: '/record/[kind]/[id]', params: { kind: 'contracts', id } }); } }
    catch (cause) { if (active(version)) setError((cause as Error).message); }
    finally { running.current = false; if (active(version)) setBusy(false); }
  }
  return { query, key, proof, busy, error, notice, save, resolve, acknowledge };
}
