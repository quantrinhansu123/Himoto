import { useEffect, useMemo, useRef, useState } from "react";
import { uuid } from "expo";
import { router, usePreventRemove } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import type { MobileRenewalInput, MobileRenewalReceipt } from "../../../shared/mobile-renewal-write";
import { pendingWrites } from "@/lib/pending-writes";
import { releasePendingOnRejection } from "@/lib/write-error";
import { useSession } from "@/providers/session";

export function useRenewalWrite(id: string, dirty: boolean) {
  const { api, session } = useSession(), cache = useQueryClient();
  const [checked, setChecked] = useState(false), [busy, setBusy] = useState(false), [checking, setChecking] = useState(false);
  const [key, setKey] = useState<string | null>(null), [receipt, setReceipt] = useState<MobileRenewalReceipt | null>(null);
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [exit, setExit] = useState<(() => void) | null>(null);
  const alive = useRef(true), running = useRef(false), token = useRef(session?.token);
  const operation = `renewal.record:${id}`;
  const scope = useMemo(() => api && session ? {
    origin: api.origin, userId: session.user.id,
    storeId: session.user.allStores ? null : session.user.storeId, allStores: session.user.allStores,
    // The keyed parent remounts when auth, grants, scope or resource changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  } : null, [api, session?.user.id, session?.user.storeId, session?.user.allStores]);
  useEffect(() => { token.current = session?.token; }, [session?.token]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const disablePrevention = usePreventRemove(!receipt && (dirty || busy || !!key), ({ repeat }) => setExit(() => repeat));
  const current = (at: string | undefined) => alive.current && at === token.current;
  function invalidate() {
    for (const queryKey of [["renewal-preparation"], ["renewal-bill"], ["finance"], ["record"], ["catalogue"], ["overview"], ["contract-preparation"], ["cashbook"], ["cashbook-accounts"], ["contract-history"], ["contract-photos-tab"], ["telegram"]])
      void cache.invalidateQueries({ queryKey });
  }
  function accept(found: MobileRenewalReceipt) {
    if (found.id !== Number(id)) throw Error("Kết quả gia hạn không khớp hợp đồng. Giữ mã để đối chiếu.");
    setReceipt(found); invalidate();
  }
  useEffect(() => {
    let cancelled = false; const at = token.current;
    async function recover() {
      if (!api || !scope) return;
      try {
        const previous = await pendingWrites.lookup(scope, operation);
        if (cancelled || !current(at)) return;
        setKey(previous);
        if (previous) {
          const found = await api.renewalReceipt(previous);
          if (cancelled || !current(at)) return;
          if (found.receipt) accept(found.receipt);
          else setNotice("Có lần gia hạn chưa rõ kết quả. Đối chiếu trước khi sửa hoặc lưu tiếp.");
        }
      } catch (cause) { if (!cancelled && current(at)) setError((cause as Error).message); }
      finally { if (!cancelled && current(at)) setChecked(true); }
    }
    void recover(); return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, scope, operation]);
  async function submit(input: MobileRenewalInput) {
    if (!api || !scope || !checked || running.current || key || receipt) return;
    running.current = true; setBusy(true); setError(""); setNotice(""); const at = token.current;
    let reservedKey: string | null = null;
    try {
      const pending = await pendingWrites.reserve(scope, operation, () => uuid.v4().toLowerCase());
      if (!current(at)) return;
      reservedKey = pending;
      setKey(pending);
      const saved = await api.recordRenewal(id, input, pending);
      await pendingWrites.complete(scope, operation, pending).catch(() => {});
      if (current(at)) accept(saved);
    } catch (cause) {
      if (reservedKey && await releasePendingOnRejection(scope, operation, reservedKey, cause)) {
        if (current(at)) setKey(null);
      }
      if (current(at)) setError((cause as Error).message);
    }
    finally { running.current = false; if (alive.current) setBusy(false); }
  }
  async function resolve() {
    if (!api || !scope || !key || running.current || receipt) return;
    running.current = true; setChecking(true); setError(""); setNotice(""); const at = token.current, previous = key;
    try {
      const result = await api.resolveWrite(previous, operation); if (!current(at)) return;
      if (result.status === "committed") {
        const found = await api.renewalReceipt(previous); if (!current(at)) return;
        if (!found.receipt) throw Error("Máy chủ đã ghi nhưng chưa trả đủ kết quả gia hạn. Giữ mã để kiểm tra lại.");
        accept(found.receipt);
      } else {
        await pendingWrites.complete(scope, operation, previous); if (!current(at)) return;
        setKey(null); setNotice("Máy chủ xác nhận chưa gia hạn và đã khóa mã cũ. Nội dung được giữ để rà soát lại."); invalidate();
      }
    } catch (cause) { if (current(at)) setError((cause as Error).message); }
    finally { running.current = false; if (alive.current) setChecking(false); }
  }
  async function acknowledge(after?: () => void) {
    if (!scope || !key || !receipt || running.current) return;
    running.current = true; setChecking(true); setError(""); const at = token.current;
    try {
      await pendingWrites.complete(scope, operation, key); if (!current(at)) return;
      disablePrevention();
      if (after) after();
      else router.dismissTo({ pathname: "/record/[kind]/[id]", params: { kind: "contracts", id } });
    } catch (cause) { if (current(at)) setError((cause as Error).message); }
    finally { running.current = false; if (alive.current) setChecking(false); }
  }
  return { checked, busy, checking, key, receipt, error, notice, exit, submit, resolve, acknowledge,
    dismissExit: () => setExit(null), leave: () => { const repeat = exit; disablePrevention(); setExit(null); repeat?.(); } };
}
