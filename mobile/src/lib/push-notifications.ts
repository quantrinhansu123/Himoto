import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import type { MobileApi } from './api';

export const nativePushConfigured =
  (Platform.OS === 'android' && Constants.expoConfig?.extra?.androidPushConfigured === true) ||
  (Platform.OS === 'ios' && Constants.expoConfig?.extra?.iosPushConfigured === true);

// Lazy loading lets the existing development binary keep running until the
// owner-configured native release has been built and installed.
export const notificationsModule = () => import('expo-notifications');

const EXPO_PUSH_TOKEN_RE = /^ExponentPushToken\[[A-Za-z0-9_:-]{10,512}\]$/;

export async function enableNativePush(api: MobileApi, requestPermission: boolean) {
  if (!nativePushConfigured) throw new Error('Bản cài này chưa hỗ trợ thông báo đẩy. Vui lòng cập nhật Himoto.');
  const n = await notificationsModule();

  if (Platform.OS === 'android') {
    await n.setNotificationChannelAsync('himoto-work', {
      name: 'Công việc Himoto',
      importance: n.AndroidImportance.DEFAULT,
      lockscreenVisibility: n.AndroidNotificationVisibility.PRIVATE,
    });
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
    return api.enablePush(expoToken.data);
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
  return api.enablePush(token.data);
}
