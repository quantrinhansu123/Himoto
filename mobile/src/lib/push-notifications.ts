import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as SecureStore from 'expo-secure-store';
import type { MobileApi } from './api';

const LAST_PUSH_KEY = 'himoto.mobile.push-token.v1';

export const nativePushConfigured =
  (Platform.OS === 'android' && Constants.expoConfig?.extra?.androidPushConfigured === true) ||
  (Platform.OS === 'ios' && Constants.expoConfig?.extra?.iosPushConfigured === true);

// Lazy loading lets the existing development binary keep running until the
// owner-configured native release has been built and installed.
export const notificationsModule = () => import('expo-notifications');

const EXPO_PUSH_TOKEN_RE = /^Expo(?:nent)?PushToken\[[A-Za-z0-9_:-]{10,512}\]$/;

export async function readNotificationAccess() {
  const n = await notificationsModule();
  const permission = await n.getPermissionsAsync();
  const blocked: string[] = [];
  if (Platform.OS === 'android' && Number(Platform.Version) >= 26) {
    const channels = await n.getNotificationChannelsAsync();
    for (const channel of channels) {
      if (channel.importance === n.AndroidImportance.NONE) blocked.push(channel.id);
    }
  }
  return { granted: permission.granted, canAskAgain: permission.canAskAgain, blocked };
}

export async function ensureAndroidNotificationChannels(
  n: Awaited<ReturnType<typeof notificationsModule>>,
  hideLockscreenDetail = false,
) {
  if (Platform.OS !== 'android') return;
  const lockscreenVisibility = hideLockscreenDetail
    ? n.AndroidNotificationVisibility.PRIVATE
    : n.AndroidNotificationVisibility.PUBLIC;
  await Promise.all([
    n.setNotificationChannelAsync('himoto-urgent', {
      name: 'Khẩn cấp & Nghiệp vụ ngay',
      description: 'Điều chuyển xe, hoàn cọc, duyệt hợp đồng và cảnh báo GPS',
      importance: n.AndroidImportance.HIGH,
      sound: 'default',
      enableVibrate: true,
      showBadge: true,
      lockscreenVisibility,
    }),
    n.setNotificationChannelAsync('himoto-shift', {
      name: 'Lịch làm việc & Chấm công',
      description: 'Xếp lịch ca tuần, nhắc ca làm trong ngày và nhắc chấm công',
      importance: n.AndroidImportance.HIGH,
      sound: 'default',
      enableVibrate: true,
      showBadge: true,
      lockscreenVisibility,
    }),
    n.setNotificationChannelAsync('himoto-work', {
      name: 'Công việc Himoto',
      description: 'Hợp đồng sắp đến hạn, quá hạn và cập nhật chung',
      importance: n.AndroidImportance.HIGH,
      sound: 'default',
      enableVibrate: true,
      showBadge: true,
      lockscreenVisibility,
    }),
  ]);
}

export async function enableNativePush(api: MobileApi, requestPermission: boolean, hideLockscreenDetail = false) {
  if (!nativePushConfigured) throw new Error('Bản cài này chưa hỗ trợ thông báo đẩy. Vui lòng cập nhật Himoto.');
  const n = await notificationsModule();

  if (Platform.OS === 'android') {
    await ensureAndroidNotificationChannels(n, hideLockscreenDetail);
  } else if (Platform.OS === 'ios' && !Device.isDevice) {
    throw new Error('Thông báo đẩy iOS chỉ hoạt động trên iPhone / iPad thật.');
  }

  let permission = await n.getPermissionsAsync();
  if (!permission.granted && requestPermission && permission.canAskAgain) {
    permission = await n.requestPermissionsAsync(
      Platform.OS === 'ios'
        ? { ios: { allowAlert: true, allowBadge: true, allowSound: true } }
        : undefined,
    );
  }
  if (!permission.granted) {
    throw new Error('Chưa được phép thông báo. Mở Cài đặt điện thoại → Himoto → Thông báo để bật.');
  }

  if (Platform.OS === 'ios') {
    const projectId =
      (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ||
      Constants.easConfig?.projectId;
    if (!projectId) {
      throw new Error('Thiếu mã dự án EAS để đăng ký thông báo iOS.');
    }
    let expoToken: Awaited<ReturnType<typeof n.getExpoPushTokenAsync>>;
    try {
      expoToken = await n.getExpoPushTokenAsync({ projectId });
    } catch {
      throw new Error('Chưa kết nối được dịch vụ thông báo Apple (APNs). Kiểm tra mạng và thử lại.');
    }
    if (typeof expoToken.data !== 'string' || !EXPO_PUSH_TOKEN_RE.test(expoToken.data)) {
      throw new Error('Chưa đăng ký được thiết bị iOS. Vui lòng thử lại.');
    }
    const sig = `${api.origin}:${expoToken.data}`;
    if (!requestPermission) {
      const saved = await SecureStore.getItemAsync(LAST_PUSH_KEY).catch(() => null);
      if (saved === sig) return null;
    }
    const res = await api.enablePush(expoToken.data);
    await SecureStore.setItemAsync(LAST_PUSH_KEY, sig).catch(() => {});
    return res;
  }

  let token: Awaited<ReturnType<typeof n.getDevicePushTokenAsync>>;
  try {
    token = await n.getDevicePushTokenAsync();
  } catch {
    throw new Error('Chưa kết nối được dịch vụ thông báo. Kiểm tra mạng và thử lại.');
  }
  if (token.type !== 'android' || typeof token.data !== 'string') {
    throw new Error('Chưa đăng ký được thiết bị. Vui lòng thử lại.');
  }
  const sig = `${api.origin}:${token.data}`;
  if (!requestPermission) {
    const saved = await SecureStore.getItemAsync(LAST_PUSH_KEY).catch(() => null);
    if (saved === sig) return null;
  }
  const res = await api.enablePush(token.data);
  await SecureStore.setItemAsync(LAST_PUSH_KEY, sig).catch(() => {});
  return res;
}
