import { Platform } from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';

export type BiometricKind = 'face' | 'fingerprint' | 'biometric';
export interface QuickLoginInfo {
  login: string;
  displayName?: string;
}
interface StoredQuickLogin extends QuickLoginInfo {
  password: string;
  updatedAt: number;
}

const listeners = new Set<() => void>();
const passwordProof = new Map<string, number>();
const key = (origin: string, userId: number) => `himoto.biometric.v1.${encodeURIComponent(origin).replace(/%/g, '_')}.${userId}`;
const quickKey = (origin: string) => `himoto.quicklogin.v1.${encodeURIComponent(origin).replace(/%/g, '_')}`;
const notify = () => { listeners.forEach(listener => listener()); };

function parseQuickLogin(raw: string | null): StoredQuickLogin | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredQuickLogin>;
    if (typeof parsed?.login === 'string' && parsed.login.trim() && typeof parsed?.password === 'string' && parsed.password) {
      return {
        login: parsed.login.trim(),
        password: parsed.password,
        ...(typeof parsed.displayName === 'string' && parsed.displayName.trim() ? { displayName: parsed.displayName.trim() } : {}),
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      };
    }
  } catch {
    // Ignore malformed legacy/corrupted payloads.
  }
  return null;
}

export function biometricLabel(kind: BiometricKind): string {
  if (kind === 'face') return Platform.OS === 'ios' ? 'Face ID' : 'khuôn mặt';
  if (kind === 'fingerprint') return Platform.OS === 'ios' ? 'Touch ID' : 'vân tay';
  return Platform.OS === 'ios' ? 'Face ID / Touch ID' : 'vân tay / khuôn mặt';
}

export const biometricLock = {
  notePasswordLogin(origin: string, family: string) { passwordProof.set(`${origin}:${family}`, Date.now()); },
  hasPasswordProof(origin: string, family: string) {
    const at = passwordProof.get(`${origin}:${family}`);
    return at !== undefined && Date.now() - at < 5 * 60 * 1000;
  },
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  async available(): Promise<boolean> {
    if (Platform.OS === 'web') return false;
    try {
      return (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync());
    } catch {
      return false;
    }
  },
  async kind(): Promise<BiometricKind> {
    if (Platform.OS === 'web' || typeof LocalAuthentication.supportedAuthenticationTypesAsync !== 'function') {
      return 'biometric';
    }
    try {
      const types = await LocalAuthentication.supportedAuthenticationTypesAsync();
      // Expo AuthenticationType: FINGERPRINT = 1, FACIAL_RECOGNITION = 2
      const hasFace = types.includes(2);
      const hasFingerprint = types.includes(1);
      if (Platform.OS === 'ios') return hasFace ? 'face' : hasFingerprint ? 'fingerprint' : 'biometric';
      return hasFingerprint ? 'fingerprint' : hasFace ? 'face' : 'biometric';
    } catch {
      return 'biometric';
    }
  },
  async enabled(origin: string, userId: number) {
    return Platform.OS !== 'web' && await SecureStore.getItemAsync(key(origin, userId)) === 'enabled';
  },
  async authenticate(promptMessage = 'Mở khóa Himoto') {
    if (Platform.OS === 'web' || !await LocalAuthentication.hasHardwareAsync() || !await LocalAuthentication.isEnrolledAsync())
      throw new Error('Thiết bị chưa có Face ID/vân tay. Thiết lập sinh trắc học trong cài đặt thiết bị trước.');
    // Default to strong (Class 3) biometrics. On Android devices that only enroll
    // Class 2 (2D face unlock without fingerprint), gracefully allow weak biometrics
    // so staff on mid-range phones are not blocked while fingerprint phones keep strong.
    let biometricsSecurityLevel: 'strong' | 'weak' = 'strong';
    if (Platform.OS === 'android' && typeof LocalAuthentication.getEnrolledLevelAsync === 'function') {
      try {
        const level = await LocalAuthentication.getEnrolledLevelAsync();
        if (level === 1) biometricsSecurityLevel = 'weak';
      } catch {
        biometricsSecurityLevel = 'strong';
      }
    }
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage, cancelLabel: 'Hủy', fallbackLabel: 'Dùng mã khóa thiết bị',
      disableDeviceFallback: false, biometricsSecurityLevel,
    });
    if (!result.success) throw new Error(result.error === 'user_cancel' || result.error === 'system_cancel' ? 'Đã hủy mở khóa. Dữ liệu đang nhập vẫn được giữ.' : 'Chưa xác thực được. Thử lại hoặc dùng mã khóa thiết bị.');
  },
  async set(origin: string, userId: number, enabled: boolean, family: string) {
    if (enabled || !this.hasPasswordProof(origin, family)) await this.authenticate();
    if (enabled) await SecureStore.setItemAsync(key(origin, userId), 'enabled', { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
    else await SecureStore.deleteItemAsync(key(origin, userId));
    notify();
  },
  async quickLoginInfo(origin: string): Promise<QuickLoginInfo | null> {
    if (Platform.OS === 'web' || !origin) return null;
    try {
      const stored = parseQuickLogin(await SecureStore.getItemAsync(quickKey(origin)));
      return stored ? { login: stored.login, ...(stored.displayName ? { displayName: stored.displayName } : {}) } : null;
    } catch {
      return null;
    }
  },
  async saveQuickLogin(origin: string, login: string, password: string, displayName?: string) {
    if (Platform.OS === 'web' || !origin || !login.trim() || !password) return;
    const accessible = SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY ?? SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY;
    const payload: StoredQuickLogin = {
      login: login.trim(),
      password,
      ...(displayName?.trim() ? { displayName: displayName.trim() } : {}),
      updatedAt: Date.now(),
    };
    await SecureStore.setItemAsync(quickKey(origin), JSON.stringify(payload), { keychainAccessible: accessible });
    notify();
  },
  async clearQuickLogin(origin: string) {
    if (Platform.OS === 'web' || !origin) return;
    await SecureStore.deleteItemAsync(quickKey(origin));
    notify();
  },
  async authenticateQuickLogin(origin: string): Promise<{ login: string; password: string }> {
    if (Platform.OS === 'web' || !origin) throw new Error('Thiết bị không hỗ trợ đăng nhập nhanh sinh trắc học.');
    const existing = parseQuickLogin(await SecureStore.getItemAsync(quickKey(origin)));
    if (!existing) throw new Error('Chưa lưu tài khoản đăng nhập nhanh trên máy này.');
    await this.authenticate('Đăng nhập Himoto');
    const latest = parseQuickLogin(await SecureStore.getItemAsync(quickKey(origin)));
    if (!latest) throw new Error('Thông tin đăng nhập nhanh không còn trên máy này.');
    return { login: latest.login, password: latest.password };
  },
};
