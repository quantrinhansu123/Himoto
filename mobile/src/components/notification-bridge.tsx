import { useEffect } from 'react';
import { AppState } from 'react-native';
import { isShiftNotification } from '../../../shared/mobile-notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useSession } from '@/providers/session';
import {
  enableNativePush,
  ensureAndroidNotificationChannels,
  nativePushConfigured,
  notificationsModule,
} from '@/lib/push-notifications';
import { openNotificationTarget, parseNotificationTargetParams } from '@/lib/notification-routing';

export function NotificationBridge() {
  const { api, session } = useSession();
  const client = useQueryClient();

  useEffect(() => {
    if (!nativePushConfigured) return;
    let disposed = false;
    const cleanup: (() => void)[] = [];

    void notificationsModule().then(async n => {
      if (disposed) return;
      n.setNotificationHandler({
        handleNotification: async event => {
          const show = !!api && !disposed && isShiftNotification(event.request.content.data?.kind);
          return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: show };
        },
      });

      if (!api) {
        await n.dismissAllNotificationsAsync();
        await n.clearLastNotificationResponseAsync();
        await n.setBadgeCountAsync(0).catch(() => {});
        return;
      }

      const syncBadge = async () => {
        try {
          const summary = await client.fetchQuery({
            queryKey: ['notifications', session?.user.id],
            queryFn: ({ signal }) => api.notifications(signal),
            staleTime: 30000,
          });
          if (disposed) return;
          const unread = typeof summary.unreadCount === 'number' ? summary.unreadCount : 0;
          await n.setBadgeCountAsync(unread).catch(() => {});
        } catch {
          // Ignore badge sync failure when offline.
        }
      };

      const refresh = () => {
        void client.invalidateQueries({ queryKey: ['notifications'] });
        void syncBadge();
      };

      const handleData = (raw: Record<string, unknown> | undefined) => {
        if (disposed || !raw || !isShiftNotification(raw.kind)) return;
        if (raw.screen === 'notifications') {
          const notifId = Number(raw.notificationId || 0);
          if (Number.isSafeInteger(notifId) && notifId > 0) {
            void api.markNotificationsRead({ ids: [notifId] }).then(res => {
              if (!disposed) {
                void n.setBadgeCountAsync(res.unreadCount).catch(() => {});
                void client.invalidateQueries({ queryKey: ['notifications'] });
              }
            }).catch(() => {});
          } else {
            refresh();
          }
          const targetScreen = typeof raw.targetScreen === 'string' ? raw.targetScreen : undefined;
          const targetParams = parseNotificationTargetParams(raw.targetParams);
          const kind = typeof raw.kind === 'string' ? raw.kind : undefined;
          openNotificationTarget(targetScreen, targetParams, kind, notifId > 0 && Number.isSafeInteger(notifId) ? notifId : undefined);
        }
      };

      const a = n.addNotificationReceivedListener(event => {
        if (isShiftNotification(event.request.content.data?.kind)) refresh();
      });
      const b = n.addNotificationResponseReceivedListener(event => {
        void n.clearLastNotificationResponseAsync().catch(() => {});
        handleData(event.notification.request.content.data as Record<string, unknown> | undefined);
      });
      cleanup.push(() => a.remove(), () => b.remove());

      const last = await n.getLastNotificationResponseAsync();
      if (!disposed && last) {
        const lastData = last.notification.request.content.data as Record<string, unknown> | undefined;
        if (lastData?.screen === 'notifications' || lastData?.screen === 'payment-events') {
          await n.clearLastNotificationResponseAsync();
          handleData(lastData);
        }
      }

      let lastRegisterAt = 0;
      const REGISTER_COOLDOWN_MS = 5 * 60_000;
      const register = async (force = false) => {
        if (!force && Date.now() - lastRegisterAt < REGISTER_COOLDOWN_MS) return;
        lastRegisterAt = Date.now();
        const status = await api.pushStatus();
        if (disposed) return;
        const privateDetails = status.preferences?.hideLockscreenDetail === true;
        try {
          if (status.enabled) await enableNativePush(api, false, privateDetails);
          else await ensureAndroidNotificationChannels(n, privateDetails);
        } finally {
          if (!disposed) await syncBadge();
        }
      };

      const c = n.addPushTokenListener(token => {
        if (disposed) return;
        if (token.type === 'android' && typeof token.data === 'string') {
          void api.pushStatus()
            .then(s => (!disposed && s.enabled ? api.enablePush(token.data as string) : undefined))
            .catch(() => {});
        } else {
          void register(true).catch(() => {});
        }
      });
      cleanup.push(() => c.remove());

      let resumeTimer: ReturnType<typeof setTimeout> | undefined;
      const d = AppState.addEventListener('change', state => {
        clearTimeout(resumeTimer);
        if (state === 'active') {
          resumeTimer = setTimeout(() => {
            if (!disposed) void register(false).catch(() => {});
          }, 1200);
        }
      });
      cleanup.push(() => { clearTimeout(resumeTimer); d.remove(); });

      await register(true);
    }).catch(() => {});

    return () => {
      disposed = true;
      cleanup.forEach(f => f());
    };
  }, [api, session?.token, session?.user.id, client]);

  return null;
}
