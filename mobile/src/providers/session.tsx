import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from "react";
import { AppState, Platform } from "react-native";
import * as Device from "expo-device";
import Constants from "expo-constants";
import * as Network from 'expo-network';
import { uuid } from 'expo';
import * as Updates from 'expo-updates';
import { configureReturnTrace, setReturnNetwork } from '@/lib/return-trace';
import type { MobileSession } from "@himoto/mobile-contract";
import { ApiError, apiOrigin, createApi, type MobileApi } from "@/lib/api";
import { sessionStore } from "@/lib/session-store";
import { pendingWrites } from "@/lib/pending-writes";
import {installDraftWorkLedgerGuard} from "@/lib/draft-work-links";
import { openOfflineStore } from '@/lib/offline-native';
import { createOfflineTransport } from '@/lib/offline-transport';
import { offlineScopeKey, OFFLINE_TTL } from '@/lib/offline-policy';
import { offlineStatus } from '@/lib/offline-status';
import { syncOffline } from '@/lib/offline-sync';
import { registerOfflineBackground } from '@/lib/offline-background';
import type { OfflineStore } from '@/lib/offline-store';
import type { StoredSession } from '@/lib/session-codec';
import { freshSession, rememberAccess, sessionAccess, sessionFamily } from '@/lib/session-refresh';
import { offlineAccessGuard } from '@/lib/offline-auth';
import { biometricLock } from '@/lib/biometric-lock';
import { cachedMobileSession } from '@/lib/session-bootstrap';
import { restoreLookupQueries, persistLookupQueries } from '@/lib/query-persistence';
import { activeWork } from '@/lib/active-work';
import { Image } from 'expo-image';
installDraftWorkLedgerGuard(pendingWrites);

interface SessionContextValue {
  origin: string;
  session: MobileSession | null;
  api: MobileApi | null;
  restoring: boolean;
  restoreError: string;
  restore: (quiet?: boolean) => Promise<void>;
  login: (
    email: string,
    password: string,
    options?: { saveQuickLogin?: boolean },
  ) => Promise<void>;
  logout: () => Promise<void>;
  switchStore:(storeId:number)=>Promise<void>;
}
const Context = createContext<SessionContextValue | null>(null);
export function SessionProvider({ children }: PropsWithChildren) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            networkMode: 'always',
            staleTime: 60000,
            gcTime: 600000,
            refetchOnWindowFocus: false,
            retry: (count, error) =>
              count < 1 &&
              error instanceof ApiError &&
              (error.status === 0 || error.status >= 500),
          },
        },
      }),
  );
  const [session, setSession] = useState<MobileSession | null>(null);
  const [offlineStore, setOfflineStore] = useState<OfflineStore | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [restoreError, setRestoreError] = useState("");
  const generation = useRef(0);
  const origin = useMemo(() => {
    try {
      return {
        value: apiOrigin(process.env.EXPO_PUBLIC_API_URL || "https://himoto.vercel.app", __DEV__),
        error: "",
      };
    } catch (error) {
      return { value: "", error: (error as Error).message };
    }
  }, []);
  const currentSession = useRef(session);
  const lookupScope = useRef<string | null>(null);
  const stopPersistence = useRef<(() => void) | null>(null);
  const lastVerified = useRef(0);
  const activateLookups = useCallback(async (user: MobileSession['user'], local: OfflineStore, active: () => boolean) => {
    const scope = offlineScopeKey({ origin: origin.value, user });
    if (lookupScope.current === scope) return;
    stopPersistence.current?.();
    lookupScope.current = scope;
    queryClient.clear();
    void Image.clearMemoryCache().catch(() => {});
    await restoreLookupQueries(queryClient, local, scope, () => active() && lookupScope.current === scope);
    if (active() && lookupScope.current === scope)
      stopPersistence.current = persistLookupQueries(queryClient, local, scope, () => lookupScope.current === scope, () => Platform.OS === 'web' || AppState.currentState === 'active');
  }, [origin.value, queryClient]);
  useEffect(() => () => { stopPersistence.current?.(); }, []);
  const expire = useCallback(
    (token?: string, reason?: string) => {
      if (token && currentSession.current?.token !== token) return;
      if (reason) activeWork.setSessionExpiredNotice(reason);
      const previous = currentSession.current;
      lookupScope.current = null;
      stopPersistence.current?.();
      void Image.clearMemoryCache().catch(() => {});
      if (previous) void openOfflineStore().then(store => store.clearCache(offlineScopeKey({ origin: origin.value, user: previous.user }))).catch(() => {});
      offlineStatus.update({ cachedAt: null, verifying: false });
      currentSession.current = null;
      const expiredGeneration = ++generation.current;
      queryClient.clear();
      setSession(null);
      setRestoring(false);
      pendingWrites.detach();
      void (previous ? sessionStore.clearFamily(origin.value, sessionFamily(previous)) : sessionStore.clear()).catch(() => {
        if (expiredGeneration === generation.current)
          setRestoreError("Không xóa được phiên đã hết hạn. Vui lòng thử lại.");
      });
    },
    [queryClient, origin.value],
  );
  const restore = useCallback(
    async (quiet = false) => {
      const current = ++generation.current;
      if (!quiet) {
        setRestoring(true);
        setRestoreError("");
      }
      let stored: StoredSession | null = null;
      let local: OfflineStore | null = null;
      try {
        if (origin.error) throw new Error(origin.error);
        if (Platform.OS !== 'web') {
          local = await openOfflineStore().catch(error => {
            offlineStatus.update({ error: (error as Error).message }); return null;
          });
          if (current !== generation.current) return;
          setOfflineStore(prev => prev === local ? prev : local);
        }
        stored = await sessionStore.read(origin.value);
        if (current !== generation.current) return;
        if (!stored) {
          lookupScope.current = null;
          stopPersistence.current?.();
          await sessionStore.clear();
          currentSession.current = null;
          queryClient.clear();
          setSession(null);
          return;
        }
        const bootstrap = cachedMobileSession(stored);
        if (bootstrap && !currentSession.current) {
          if (local) await activateLookups(bootstrap.user, local, () => current === generation.current);
          if (current !== generation.current) return;
          currentSession.current = bootstrap;
          setSession(bootstrap);
          setRestoring(false);
          offlineStatus.update({ verifying: true });
        }
        if (bootstrap && !offlineStatus.get().connected) {
          let osConnected = false;
          if (Platform.OS !== 'web') {
            try {
              const net = await Network.getNetworkStateAsync();
              osConnected = Boolean(net.isConnected && net.isInternetReachable !== false);
            } catch {
              osConnected = true;
            }
          } else {
            osConnected = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
          }
          if (current !== generation.current) return;
          if (!osConnected) {
            offlineStatus.update({ cachedAt: stored.verifiedAt!, verifying: false });
            return;
          }
          // OS reports live connectivity; do not stay trapped offline — probe /session to confirm.
          onlineManager.setOnline(true);
        }
        const credentials = await freshSession(origin.value, sessionFamily(stored));
        const branch=currentSession.current?.user.allowedStores?currentSession.current.user.storeId:undefined;
        const versionHeaders: Record<string, string> = {};
        const appVer = Constants.expoConfig?.version || Updates.runtimeVersion || '';
        const runtimeVer = Updates.runtimeVersion || '';
        const otaId = Updates.updateId ? Updates.updateId.slice(0, 12) : 'embedded';
        if (appVer) versionHeaders['X-Himoto-App-Version'] = appVer;
        if (runtimeVer) versionHeaders['X-Himoto-Runtime-Version'] = runtimeVer;
        if (otaId) versionHeaders['X-Himoto-Ota-Id'] = otaId;
        const fresh = await createApi(origin.value,credentials.token,undefined,undefined,sessionAccess(origin.value,credentials,branch??undefined)).session(versionHeaders)
          .catch(error=>{
            if(!(error instanceof ApiError)||error.code!=='STORE_FORBIDDEN')throw error;
            return createApi(origin.value,credentials.token,undefined,undefined,sessionAccess(origin.value,{...credentials,user:undefined})).session(versionHeaders);
          });
        if (current !== generation.current) return;
        if (
          JSON.stringify(currentSession.current?.user ?? stored.user) !==
          JSON.stringify(fresh.user)
        )
          { queryClient.clear(); await openOfflineStore().then(store => store.clearCache()).catch(() => {}); }
        const latest = await sessionStore.read(origin.value);
        if (!latest || sessionFamily(latest) !== sessionFamily(credentials)) return;
        const updated = { ...latest, ...fresh };
        if (!await sessionStore.update(origin.value, latest.token, updated)) return;
        const previous = currentSession.current;
        const restored: MobileSession = { user: updated.user, expiresAt: updated.expiresAt,
          token: previous && sessionFamily(previous) === sessionFamily(updated) ? previous.token : updated.token,
          ...(updated.refreshToken ? { refreshToken: updated.refreshToken, refreshExpiresAt: updated.refreshExpiresAt, sessionId: updated.sessionId } : {}),
        };
        if (local) await activateLookups(restored.user, local, () => current === generation.current);
        if (current !== generation.current) return;
        lastVerified.current = Date.now();
        currentSession.current = restored;
        setSession(previous => JSON.stringify(previous) === JSON.stringify(restored) ? previous : restored);
        setRestoreError('');
        const recovering = !offlineStatus.get().connected || offlineStatus.get().cachedAt !== null;
        offlineStatus.update({ connected: true, verifying: false, cachedAt: null, error: '' });
        if (recovering) {
          // Prioritize active uploads/forms before revalidating stale background queries.
          const delayMs = activeWork.isBusy() ? 2500 : 400;
          setTimeout(() => {
            if (!offlineStatus.get().connected) return;
            void queryClient.refetchQueries({type:'active',stale:true}, {cancelRefetch:false});
          }, delayMs);
        }
      } catch (error) {
        if (current !== generation.current) return;
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) expire(undefined, 'Phiên đăng nhập đã hết hạn hoặc thay đổi. Các bản nháp và ảnh chờ lưu trên máy vẫn được giữ an toàn — đăng nhập lại để tiếp tục.');
        else if (error instanceof ApiError && (error.status === 0 || error.status >= 500) && stored?.user && stored.verifiedAt && Date.now() - stored.verifiedAt < OFFLINE_TTL) {
          const previous = currentSession.current;
          const restored: MobileSession = { user: stored.user, expiresAt: stored.expiresAt,
            token: previous && sessionFamily(previous) === sessionFamily(stored) ? previous.token : stored.token,
            ...(stored.refreshToken ? { refreshToken: stored.refreshToken, refreshExpiresAt: stored.refreshExpiresAt, sessionId: stored.sessionId } : {}),
          };
          currentSession.current = restored;
          setSession(previous => JSON.stringify(previous) === JSON.stringify(restored) ? previous : restored);
          setRestoreError('');
          offlineStatus.update({ connected: false, verifying: false, cachedAt: stored.verifiedAt });
        }
        else if (stored?.verifiedAt && Date.now() - stored.verifiedAt >= OFFLINE_TTL) setRestoreError('Đã quá 24 giờ chưa xác thực phiên. Kết nối mạng và thử lại để tiếp tục; bản đang soạn vẫn được giữ.');
        else if (!quiet) setRestoreError((error as Error).message);
      } finally {
        if (current === generation.current) offlineStatus.update({ verifying: false });
        if (!quiet && current === generation.current) setRestoring(false);
      }
    },
    [origin, queryClient, expire, activateLookups],
  );
  const restoreRef = useRef(restore);
  useEffect(() => {
    restoreRef.current = restore;
  }, [restore]);
  useEffect(() => {
    void restoreRef.current();
  }, []);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    configureReturnTrace(Updates.updateId, () => uuid.v4());
    let alive = true, last: boolean | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    const update = (state: Network.NetworkState) => {
      if (!alive || state.isConnected === undefined) return;
      const connected = state.isConnected && state.isInternetReachable !== false;
      onlineManager.setOnline(connected);
      setReturnNetwork(connected ? String(state.type).toLowerCase() : 'offline');
      const statusOffline = !offlineStatus.get().connected;
      if (last === connected && !(connected && statusOffline)) return;
      const reconnect = last === false || statusOffline;
      last = connected;
      clearTimeout(timer);
      if (!connected) { offlineStatus.update({connected:false}); return; }
      // Ignore duplicate OS events and Wi-Fi/cellular changes without a disconnect.
      if (reconnect) timer = setTimeout(() => {
        if (!alive || !last) return;
        if (currentSession.current && !offlineStatus.get().verifying && AppState.currentState === 'active') {
          void restoreRef.current(true);
        } else if (!currentSession.current) offlineStatus.update({connected:true});
      }, 1500);
    };
    void Network.getNetworkStateAsync().then(state=>{ if (last===undefined) update(state); }).catch(() => {});
    const subscription = Network.addNetworkStateListener(update);
    return () => { alive = false; clearTimeout(timer); subscription.remove(); };
  }, []);
  useEffect(() => {
    if (Platform.OS === "web") return;
    let resumeTimer: ReturnType<typeof setTimeout> | undefined;
    const subscription = AppState.addEventListener("change", (state) => {
      focusManager.setFocused(state === "active");
      clearTimeout(resumeTimer);
      // Avoid hammering /session on quick camera/Zalo app switches; verify if offline, showing cached banner, or >5 minutes elapsed.
      const status = offlineStatus.get();
      if (state === "active" && currentSession.current && (!status.connected || status.cachedAt !== null || Date.now() - lastVerified.current >= 5 * 60_000)) {
        // Brief settle delay so iOS/Android network stack finishes waking up before probing /session.
        resumeTimer = setTimeout(() => {
          if (AppState.currentState === "active" && currentSession.current) {
            void restoreRef.current(true);
          }
        }, 350);
      }
    });
    return () => { clearTimeout(resumeTimer); subscription.remove(); };
  }, []);
  useEffect(() => {
    if (!session) return;
    const timer = setInterval(() => {
      if (Date.parse(session.refreshExpiresAt || session.expiresAt) <= Date.now()) expire(session.token);
    }, 30000);
    return () => clearInterval(timer);
  }, [session, expire]);
  const api = useMemo(() => {
    if (!session) return null;
    const scope = offlineScopeKey({ origin: origin.value, user: session.user });
    const active = offlineAccessGuard(origin.value, session);
    return createApi(origin.value, session.token, undefined, offlineStore ? createOfflineTransport(offlineStore, scope, active, () => Platform.OS === 'web' || AppState.currentState === 'active') : undefined, sessionAccess(origin.value, session));
  }, [origin.value, session, offlineStore]);
  useEffect(() => {
    if (!session || !offlineStore) return;
    let alive = true;
    let inFlight = false;
    void registerOfflineBackground().catch(() => offlineStatus.update({ error: 'Chưa bật được đồng bộ nền. App vẫn đồng bộ khi đang mở.' }));
    const sync = async () => {
      if (!alive || inFlight || AppState.currentState !== 'active' || offlineStatus.get().verifying) return;
      // Do not poll /session every 10s while offline; rely on Network listener and foreground resume.
      if (!offlineStatus.get().connected) return;
      inFlight = true;
      const before = offlineStatus.get().revision;
      try {
        let ranOutbox = false;
        if (await offlineStore.hasPendingWrites()) {
          const rows = await offlineStore.listActor(origin.value, session.user.id);
          if (rows.some(row => row.state === 'queued' || row.state === 'sending')) {
            ranOutbox = true;
            await syncOffline(origin.value);
          }
        }
        if (alive && currentSession.current?.token === session.token && offlineStatus.get().revision !== before) {
          lastVerified.current = Date.now();
          void queryClient.invalidateQueries({type:'active'}, {cancelRefetch:false});
          if (!ranOutbox) await restoreRef.current(true);
        }
      } finally { inFlight = false; }
    };
    void sync();
    const timer = setInterval(() => { void sync(); }, 30000);
    const unsubscribe = offlineStatus.subscribe(() => {
      if (offlineStatus.get().connected) void sync();
    });
    return () => { alive = false; clearInterval(timer); unsubscribe(); };
  }, [session, offlineStore, origin.value, queryClient]);
  useEffect(
    () => api?.onSessionExpired(() => expire(session?.token, 'Phiên đăng nhập đã hết hạn. Các bản nháp và ảnh chờ lưu trên máy vẫn được giữ — đăng nhập lại để tiếp tục.')),
    [api, expire, session?.token],
  );
  const login = useCallback(
    async (
      email: string,
      password: string,
      options?: { saveQuickLogin?: boolean },
    ) => {
      if (origin.error) throw new Error(origin.error);
      const current = ++generation.current;
      const next = await createApi(origin.value).login(
        email,
        password,
        Platform.OS === "ios" ? "ios" : "android",
        (Device.modelName || "Himoto").slice(0, 100),
      );
      if (current !== generation.current) return;
      try {
        await sessionStore.save(next, origin.value);
        rememberAccess(origin.value, { ...next, origin: origin.value });
      } catch {
        await createApi(origin.value, next.token)
          .logout()
          .catch(() => {});
        throw new Error(
          "Không lưu được phiên đăng nhập an toàn. Vui lòng thử lại.",
        );
      }
      if (current !== generation.current) return;
      currentSession.current = next;
      lastVerified.current = Date.now();
      biometricLock.notePasswordLogin(origin.value, sessionFamily(next));
      if (Platform.OS !== "web") {
        try {
          const normalized = email.trim();
          const saved = await biometricLock.quickLoginInfo(origin.value);
          if (options?.saveQuickLogin === true) {
            await biometricLock.saveQuickLogin(
              origin.value,
              normalized,
              password,
              next.user.name,
            );
          } else if (
            options?.saveQuickLogin === false &&
            saved?.login.toLowerCase() === normalized.toLowerCase()
          ) {
            await biometricLock.clearQuickLogin(origin.value);
          } else if (
            options?.saveQuickLogin === undefined &&
            saved?.login.toLowerCase() === normalized.toLowerCase()
          ) {
            await biometricLock.saveQuickLogin(
              origin.value,
              normalized,
              password,
              next.user.name,
            );
          }
        } catch {
          // Quick-login persistence is optional and must never block sign-in.
        }
      }
      const local = Platform.OS === 'web' ? null : await openOfflineStore().catch(() => null);
      if (current !== generation.current) return;
      if (local) { setOfflineStore(prev => prev === local ? prev : local); await activateLookups(next.user, local, () => current === generation.current); }
      else queryClient.clear();
      if (current !== generation.current) return;
      offlineStatus.update({ connected: true, cachedAt: null });
      setRestoreError("");
      setSession(next);
    },
    [origin, queryClient, activateLookups],
  );
  const switchStore=useCallback(async(storeId:number)=>{
    const current=currentSession.current;
    if(!current?.user.allowedStores?.some(store=>store.id===storeId)||current.user.storeId===storeId)return;
    const ticket=++generation.current;
    const credentials=await freshSession(origin.value,sessionFamily(current));
    const next=await createApi(origin.value,credentials.token,undefined,undefined,sessionAccess(origin.value,credentials,storeId)).session();
    if(next.user.storeId!==storeId)throw new Error('Cơ sở phản hồi chưa khớp. Vui lòng thử lại.');
    if(ticket!==generation.current)return;
    const latest=await sessionStore.read(origin.value);
    if(!latest||sessionFamily(latest)!==sessionFamily(current)||ticket!==generation.current)return;
    if(!await sessionStore.update(origin.value,latest.token,{...latest,...next}))throw new Error('Phiên vừa thay đổi. Vui lòng thử lại.');
    await queryClient.cancelQueries();
    queryClient.clear();
    if(offlineStore)await activateLookups(next.user,offlineStore,()=>ticket===generation.current);
    if(ticket!==generation.current)return;
    lastVerified.current=Date.now();
    currentSession.current={...current,...next};
    setSession(currentSession.current);
  },[activateLookups,offlineStore,origin.value,queryClient]);
  const logout = useCallback(async () => {
    if (!api) return;
    const token = session?.token;
    try {
      await api.logout();
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) throw error;
    }
    expire(token);
  }, [api, expire, session?.token]);
  const contextValue = useMemo(
    () => ({
      origin: origin.value,
      session,
      api,
      restoring,
      restoreError,
      restore,
      login,
      logout,
      switchStore,
    }),
    [origin.value, session, api, restoring, restoreError, restore, login, logout, switchStore],
  );
  return (
    <QueryClientProvider client={queryClient}>
      <Context.Provider value={contextValue}>
        {children}
      </Context.Provider>
    </QueryClientProvider>
  );
}
export function useSession() {
  const value = useContext(Context);
  if (!value) throw new Error("SessionProvider is missing");
  return value;
}
