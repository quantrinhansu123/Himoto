import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Tracks only user-initiated pull-to-refresh gestures so iOS UIRefreshControl
 * never freezes in a motionless stuck state during background TanStack Query refetches.
 */
export function usePullToRefresh(onRefresh: () => Promise<unknown> | unknown) {
  const [refreshing, setRefreshing] = useState(false);
  const alive = useRef(true);
  const busy = useRef(false);
  const callback = useRef(onRefresh);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    callback.current = onRefresh;
  }, [onRefresh]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const timer of timers.current) clearTimeout(timer);
      timers.current = [];
    };
  }, []);

  const handleRefresh = useCallback(() => {
    if (busy.current) return;
    busy.current = true;
    setRefreshing(true);
    const started = Date.now();
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      for (const timer of timers.current) clearTimeout(timer);
      timers.current = [];
      busy.current = false;
      if (alive.current) setRefreshing(false);
    };
    const watchdog = setTimeout(done, 15_000);
    timers.current.push(watchdog);
    Promise.resolve()
      .then(() => callback.current())
      .catch(() => {})
      .finally(() => {
        if (settled) return;
        const remaining = Math.max(0, 380 - (Date.now() - started));
        if (remaining > 0) {
          const minTimer = setTimeout(done, remaining);
          timers.current.push(minTimer);
        } else {
          done();
        }
      });
  }, []);

  return { refreshing, onRefresh: handleRefresh };
}
