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

  useEffect(() => {
    callback.current = onRefresh;
  }, [onRefresh]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const handleRefresh = useCallback(() => {
    if (busy.current) return;
    busy.current = true;
    setRefreshing(true);
    const started = Date.now();
    Promise.resolve()
      .then(() => callback.current())
      .catch(() => {})
      .finally(() => {
        const remaining = Math.max(0, 180 - (Date.now() - started));
        const done = () => {
          busy.current = false;
          if (alive.current) setRefreshing(false);
        };
        if (remaining > 0) setTimeout(done, remaining);
        else done();
      });
  }, []);

  return { refreshing, onRefresh: handleRefresh };
}
