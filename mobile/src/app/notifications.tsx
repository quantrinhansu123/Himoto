import { useMemo, useRef, useState } from 'react';
import {
  Linking,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Switch,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  CalendarClock,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Lock,
  Settings2,
} from 'lucide-react-native';
import {
  DEFAULT_PUSH_PREFERENCES,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_DESCRIPTIONS,
  NOTIFICATION_CATEGORY_LABELS,
  isShiftNotification,
  type MobileInboxItem,
  type MobileNotificationCategory,
  type MobilePushPreferences,
} from '../../../shared/mobile-notifications';
import { haptics } from '@/lib/haptics';
import { toast } from '@/components/toast';
import { useScreenActive } from '@/hooks/use-screen-active';
import { useSession } from '@/providers/session';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { useTheme } from '@/theme';
import { Button, Card, InlineError, SkeletonList, StateView, StatusBadge } from '@/components/ui';
import {
  enableNativePush,
  ensureAndroidNotificationChannels,
  nativePushConfigured,
  notificationsModule,
  readNotificationAccess,
} from '@/lib/push-notifications';
import { openNotificationTarget } from '@/lib/notification-routing';

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Vừa xong';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} phút trước`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} giờ trước`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay} ngày trước`;
  return new Date(ts).toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function Notifications() {
  const { api, session } = useSession();
  const theme = useTheme();
  const active = useScreenActive();
  const queryClient = useQueryClient();

  const category = 'shift' as const;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [prefBusy, setPrefBusy] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const changingPush = useRef(false);

  const summaryQuery = useQuery({
    queryKey: ['notifications', session?.user.id],
    queryFn: ({ signal }) => api!.notifications(signal),
    enabled: !!api && active,
    staleTime: 30000,
  });

  const inboxQuery = useInfiniteQuery({
    queryKey: ['notifications', 'inbox', session?.user.id, category],
    enabled: !!api && active,
    initialPageParam: null as number | null,
    queryFn: ({ pageParam, signal }) =>
      api!.notificationInbox({ category, before: pageParam }, signal),
    getNextPageParam: last => last.nextBefore ?? undefined,

  });

  const pushQuery = useQuery({
    queryKey: ['push-status', session?.user.id],
    queryFn: () => api!.pushStatus(),
    enabled: !!api && active,
    staleTime: 0,
    retry: false,
  });
  const access = useQuery({
    queryKey: ['push-permission', session?.user.id],
    queryFn: readNotificationAccess,
    enabled: nativePushConfigured && active && settingsOpen,
    staleTime: 0,
    retry: false,
  });
  const permissionBlocked = access.data?.granted === false;
  const shiftBlocked = access.data?.blocked.includes('himoto-shift') === true;
  const systemBlocked = permissionBlocked || shiftBlocked;
  const openSettings = () => {
    void Linking.openSettings().catch(() => setError('Không mở được Cài đặt điện thoại.'));
  };


  const items = useMemo(() => {
    const pages = inboxQuery.data?.pages ?? [];
    const seen = new Map<number, MobileInboxItem>();
    for (const page of pages) {
      for (const item of page.items) {
        if (item.category === 'shift' && isShiftNotification(item.kind)) seen.set(item.id, item);
      }
    }
    return [...seen.values()];
  }, [inboxQuery.data?.pages]);

  const unreadCount =
    inboxQuery.data?.pages[0]?.unreadCount ??
    summaryQuery.data?.unreadCount ??
    0;

  const pushCategories = (summaryQuery.data?.pushCategories ?? []).filter(cat => cat === 'shift');
  const prefs: MobilePushPreferences =
    pushQuery.data?.preferences ?? DEFAULT_PUSH_PREFERENCES;

  async function syncBadge(nextUnread: number) {
    if (!nativePushConfigured) return;
    try {
      const n = await notificationsModule();
      await n.setBadgeCountAsync(Math.max(0, nextUnread)).catch(() => {});
    } catch {
      // Ignore badge sync errors.
    }
  }

  async function refreshAll() {
    await Promise.all([
      summaryQuery.refetch(),
      inboxQuery.refetch(),
      pushQuery.refetch(),
      ...(settingsOpen && nativePushConfigured ? [access.refetch()] : []),
    ]);
  }

  async function openInboxItem(item: MobileInboxItem) {
    if (api && item.readAt === null) {
      void api
        .markNotificationsRead({ ids: [item.id] })
        .then(res => {
          void syncBadge(res.unreadCount);
          void queryClient.invalidateQueries({ queryKey: ['notifications'] });
        })
        .catch(() => {});
    }
    openNotificationTarget(item.targetScreen, item.targetParams, item.kind, item.id);
  }

  async function markAllRead() {
    if (!api || markingAll || unreadCount <= 0) return;
    setMarkingAll(true);
    setError('');
    try {
      const res = await api.markNotificationsRead({ all: true });
      await syncBadge(res.unreadCount);
      await queryClient.invalidateQueries({ queryKey: ['notifications'] });
      haptics.success();
      toast.success('Đã đánh dấu đọc tất cả thông báo.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Chưa cập nhật được trạng thái đã đọc.');
    } finally {
      setMarkingAll(false);
    }
  }

  async function togglePush() {
    if (!api || changingPush.current) return;
    const wasEnabled = pushQuery.data?.enabled === true;
    changingPush.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (wasEnabled) {
        await api.disablePush();
        if (nativePushConfigured) {
          await (await notificationsModule()).dismissAllNotificationsAsync().catch(() => {});
        }
      } else {
        await enableNativePush(api, true, prefs.hideLockscreenDetail);
      }
      const status = await pushQuery.refetch();
      if (status.isError || !status.data || status.data.enabled === wasEnabled) {
        throw new Error('Chưa xác nhận được thay đổi trên thiết bị. Vui lòng kiểm tra lại.');
      }
      haptics.success();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Chưa cập nhật được thông báo. Vui lòng thử lại.');
    } finally {
      void access.refetch();
      changingPush.current = false;
      setBusy(false);
    }
  }

  async function savePreferences(next: MobilePushPreferences) {
    if (!api || changingPush.current) return;
    changingPush.current = true;
    setPrefBusy(true);
    setError('');
    setNotice('');
    try {
      await api.updatePushPreferences(next);
      const status = await pushQuery.refetch();
      const saved = status.data?.preferences;
      if (status.isError || !status.data?.enabled || !saved ||
        saved.hideLockscreenDetail !== next.hideLockscreenDetail ||
        NOTIFICATION_CATEGORIES.some(key => saved.mutedCategories.includes(key) !== next.mutedCategories.includes(key))) {
        throw new Error('Chưa xác nhận được tùy chọn đã lưu. Kiểm tra lại kết nối và trạng thái thiết bị.');
      }
      if (nativePushConfigured && Platform.OS === 'android') {
        const n = await notificationsModule();
        await ensureAndroidNotificationChannels(n, saved.hideLockscreenDetail);
        void access.refetch();
      }
      haptics.selection();
      setNotice('Đã lưu tùy chọn thông báo cho thiết bị này.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Chưa lưu được tùy chọn thông báo.');
    } finally {
      changingPush.current = false;
      setPrefBusy(false);
    }
  }

  function toggleLockscreenPrivacy(value: boolean) {
    void savePreferences({
      hideLockscreenDetail: value,
      mutedCategories: prefs.mutedCategories,
    });
  }

  function toggleCategoryEnabled(cat: MobileNotificationCategory, enabled: boolean) {
    const muted = enabled
      ? prefs.mutedCategories.filter(c => c !== cat)
      : [...new Set([...prefs.mutedCategories, cat])];
    void savePreferences({
      hideLockscreenDetail: prefs.hideLockscreenDetail,
      mutedCategories: muted,
    });
  }

  const pullRefresh = usePullToRefresh(() => refreshAll());

  return (
    <SafeAreaView edges={['bottom', 'left', 'right']} style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView
        contentContainerStyle={{
          padding: 16,
          paddingBottom: 40,
          gap: 12,
          maxWidth: 760,
          width: '100%',
          alignSelf: 'center',
        }}
        refreshControl={
          <RefreshControl
            {...pullRefresh}
            tintColor={theme.primary}
          />
        }
      >
        {/* Header Card */}
        <Card style={{ gap: 10, padding: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                backgroundColor: theme.tint,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Bell size={20} color={theme.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <Text style={{ color: theme.text, fontSize: 18, fontWeight: '800', flexShrink: 1 }}>
                  Lịch và nhắc ca
                </Text>
                {unreadCount > 0 && (
                  <StatusBadge status="overdue" label={`${unreadCount} mới`} />
                )}
              </View>
              <Text style={{ color: theme.muted, fontSize: 12.5, marginTop: 2 }}>
                Thay đổi lịch, nhắc chấm công và báo cáo hết ca.
              </Text>
            </View>
          </View>

          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Button
                size="sm"
                secondary
                icon={<CheckCheck size={15} color={theme.text} />}
                label={unreadCount > 0 ? `Đọc tất cả (${unreadCount})` : 'Đã đọc tất cả'}
                disabled={unreadCount <= 0}
                loading={markingAll}
                onPress={() => { void markAllRead(); }}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                size="sm"
                secondary
                icon={<Settings2 size={15} color={theme.text} />}
                label={settingsOpen ? 'Ẩn cài đặt' : 'Cài đặt đẩy'}
                onPress={() => setSettingsOpen(v => !v)}
              />
            </View>
          </View>
        </Card>

        {!!error && <InlineError message={error} />}
        {!!notice && (
          <Card style={{ backgroundColor: theme.successBackground, borderColor: theme.success, padding: 12 }}>
            <Text accessibilityLiveRegion="polite" style={{ color: theme.success, fontSize: 13.5, lineHeight: 19 }}>
              {notice}
            </Text>
          </Card>
        )}

        {/* Collapsible Push Settings Card */}
        {settingsOpen && (
          <Card style={{ gap: 12, padding: 14 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: settingsOpen }}
              onPress={() => setSettingsOpen(v => !v)}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: theme.text, fontSize: 16, fontWeight: '800' }}>
                  Thông báo đẩy trên điện thoại
                </Text>
                <Text style={{ color: theme.muted, fontSize: 12.5 }}>
                  {pushQuery.isPending || access.isFetching ? 'Đang kiểm tra…'
                    : !nativePushConfigured || pushQuery.isError || !pushQuery.data?.configured || access.isError ? 'Chưa xác nhận được trạng thái nhận tin.'
                    : permissionBlocked ? 'Điện thoại chưa cho phép nhận thông báo.'
                    : pushQuery.data.enabled
                      ? systemBlocked ? 'Có kênh bị tắt trong cài đặt điện thoại.' : 'Đã đăng ký thiết bị. Dùng Gửi thử để kiểm tra.'
                      : 'Bật để nhận nhắc việc khi đã đóng app.'}
                </Text>
              </View>
              {settingsOpen ? <ChevronUp size={18} color={theme.muted} /> : <ChevronDown size={18} color={theme.muted} />}
            </Pressable>

            {pushQuery.isPending ? (
              <Text style={{ color: theme.muted }}>Đang kiểm tra…</Text>
            ) : pushQuery.error ? (
              <Button secondary size="sm" label="Kiểm tra lại trạng thái" onPress={() => { void pushQuery.refetch(); }} />
            ) : !pushQuery.data?.configured ? (
              <Text style={{ color: theme.muted, fontSize: 13 }}>
                Hệ thống đang chuẩn bị thông báo đẩy. Anh/chị vẫn xem được đầy đủ thông báo tại đây.
              </Text>
            ) : !nativePushConfigured ? (
              <Text style={{ color: theme.muted, fontSize: 13 }}>
                Cập nhật bản cài Himoto mới nhất để bật thông báo đẩy trên thiết bị.
              </Text>
            ) : (
              <>
                {(systemBlocked || access.isError) && <>
                  <InlineError message={access.isError ? 'Chưa đọc được cài đặt điện thoại.' :
                    permissionBlocked ? 'Cho phép thông báo của Himoto trong cài đặt điện thoại.' :
                    'Điện thoại đã tắt kênh Lịch làm việc & Chấm công.'} />
                  <Button secondary size="sm" label="Mở cài đặt điện thoại" onPress={openSettings} />
                </>}
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Button
                      size="sm"
                      label={pushQuery.data.enabled ? 'Tắt thông báo' : 'Bật thông báo ngay'}
                      secondary={pushQuery.data.enabled}
                      disabled={prefBusy || busy}
                      loading={busy}
                      onPress={() => { void togglePush(); }}
                    />
                  </View>
                </View>

                {pushQuery.data.enabled && settingsOpen && (
                  <View style={{ gap: 10, borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 10 }}>
                    {/* Lock-screen privacy toggle */}
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                      <Lock size={17} color={theme.muted} />
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={{ color: theme.text, fontSize: 14, fontWeight: '700' }}>
                          Ẩn chi tiết trên màn hình khóa
                        </Text>
                        <Text style={{ color: theme.muted, fontSize: 12, lineHeight: 17 }}>
                          Dùng tiêu đề và nội dung chung. Mở app để xem chi tiết.
                        </Text>
                      </View>
                      <Switch
                        accessibilityLabel="Ẩn chi tiết trên màn hình khóa"
                        value={prefs.hideLockscreenDetail}
                        disabled={prefBusy || busy}
                        onValueChange={toggleLockscreenPrivacy}
                        thumbColor={Platform.OS === 'ios' ? undefined : '#fff'}
                        trackColor={{ false: theme.controlBorder, true: theme.primary }}
                      />
                    </View>

                    {/* Per-category mute switches */}
                    {summaryQuery.isError && <Button size="sm" secondary label="Tải lại nhóm thông báo" onPress={() => { void summaryQuery.refetch(); }} />}
                    {!summaryQuery.isError && !summaryQuery.isPending && !pushCategories.length && (
                      <Text style={{ color: theme.muted }}>Tài khoản này chưa có hồ sơ nhân viên đang hoạt động.</Text>
                    )}
                    {!!pushCategories.length && <Text style={{ color: theme.muted, fontSize: 12, fontWeight: '700', marginTop: 4 }}>
                      NHẮC CA LÀM
                    </Text>}
                    {pushCategories.map(cat => {
                      const isOn = !prefs.mutedCategories.includes(cat);
                      const blocked = systemBlocked;
                      return (
                        <View
                          key={cat}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 10,
                            paddingVertical: 4,
                          }}
                        >
                          <View style={{ flex: 1, gap: 2 }}>
                            <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}>
                              {NOTIFICATION_CATEGORY_LABELS[cat]}
                            </Text>
                            <Text style={{ color: theme.muted, fontSize: 12, lineHeight: 16 }}>
                              {NOTIFICATION_CATEGORY_DESCRIPTIONS[cat]}
                            {blocked && isOn && <Text style={{ color: theme.warning, fontSize: 12 }}>Bị chặn trên điện thoại</Text>}
                            </Text>
                          </View>
                          <Switch
                            accessibilityLabel={`Nhận thông báo ${NOTIFICATION_CATEGORY_LABELS[cat]}`}
                            value={isOn}
                            disabled={prefBusy || busy}
                            onValueChange={v => toggleCategoryEnabled(cat, v)}
                            thumbColor={Platform.OS === 'ios' ? undefined : '#fff'}
                            trackColor={{ false: theme.controlBorder, true: theme.primary }}
                          />
                        </View>
                      );
                    })}

                    <View
                      style={{
                        backgroundColor: theme.infoBackground,
                        borderRadius: 10,
                        padding: 10,
                        gap: 6,
                      }}
                    >
                      <Text style={{ color: theme.info, fontSize: 12, lineHeight: 17 }}>
                        Khi tắt thông báo đẩy, bạn vẫn xem được lịch và lời nhắc ca trong ứng dụng.
                      </Text>
                      <Button
                        size="sm"
                        secondary
                        label="Mở Cài đặt điện thoại"
                        onPress={openSettings}
                      />
                    </View>
                  </View>
                )}
              </>
            )}
          </Card>
        )}

        {/* Rich Timeline Inbox Feed */}
        <View style={{ gap: 10 }}>
          {inboxQuery.isPending ? (
            <SkeletonList count={4} lines={2} />
          ) : inboxQuery.error ? (
            <Card style={{ gap: 10 }}>
              <InlineError message={inboxQuery.error.message} />
              <Button secondary size="sm" label="Tải lại hộp thư" onPress={() => { void inboxQuery.refetch(); }} />
            </Card>
          ) : items.length ? (
            <>
              {items.map(item => {
                const body = item.body;
                const unread = item.readAt === null;
                return (
                  <Pressable
                    key={item.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${item.title}. ${body}`}
                    onPress={() => { void openInboxItem(item); }}
                    style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1 })}
                  >
                    <Card
                      style={{
                        flexDirection: 'row',
                        gap: 12,
                        alignItems: 'flex-start',
                        padding: 13,
                        ...(unread
                          ? {
                              borderColor: theme.primary,
                              borderWidth: 1.25,
                              backgroundColor: theme.surface,
                            }
                          : {}),
                      }}
                    >
                      <View
                        style={{
                          width: 38,
                          height: 38,
                          borderRadius: 10,
                          backgroundColor: theme.infoBackground,
                          alignItems: 'center',
                          justifyContent: 'center',
                          marginTop: 2,
                        }}
                      >
                        <CalendarClock size={19} color={theme.info} />
                      </View>
                      <View style={{ flex: 1, gap: 4 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          {unread && (
                            <View
                              style={{
                                width: 8,
                                height: 8,
                                borderRadius: 4,
                                backgroundColor: theme.primary,
                              }}
                            />
                          )}
                          <Text
                            style={{
                              flex: 1,
                              color: theme.text,
                              fontSize: 15,
                              fontWeight: unread ? '800' : '600',
                              lineHeight: 20,
                            }}
                          >
                            {item.title}
                          </Text>
                        </View>
                        <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 19 }}>
                          {body}
                        </Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 2 }}>
                          <Text style={{ color: theme.muted, fontSize: 11.5 }}>
                            {NOTIFICATION_CATEGORY_LABELS[item.category]} · {formatRelativeTime(item.createdAt)}
                          </Text>
                          <Text style={{ color: theme.primary, fontSize: 12, fontWeight: '700' }}>
                            Xem chi tiết →
                          </Text>
                        </View>
                      </View>
                    </Card>
                  </Pressable>
                );
              })}

              {inboxQuery.hasNextPage && (
                <Button
                  secondary
                  label="Xem thông báo cũ hơn"
                  loading={inboxQuery.isFetchingNextPage}
                  onPress={() => { void inboxQuery.fetchNextPage(); }}
                />
              )}
            </>
          ) : (
            <StateView
              title="Chưa có thông báo mới"
              message="Lịch làm việc và lời nhắc ca của bạn sẽ hiển thị tại đây."
            />
          )}
        </View>

      </ScrollView>
    </SafeAreaView>
  );
}
