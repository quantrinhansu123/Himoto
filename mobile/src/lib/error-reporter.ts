import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Updates from 'expo-updates';
import type { MobileApi } from './api';
import {
  redactClientErrorText,
  type MobileClientErrorPlatform,
  type MobileClientErrorSource,
} from '../../../shared/mobile-client-errors';

let activeApi: MobileApi | null = null;
let currentScreen = '';
let globalInstalled = false;
const recentFingerprints = new Map<string, number>();

export function setErrorReporterApi(api: MobileApi | null) {
  activeApi = api;
}

export function setErrorReporterScreen(screen: string) {
  currentScreen = screen.slice(0, 160);
}

function appVersion(): string {
  return String(Constants.expoConfig?.version || '1.0.13').slice(0, 32);
}

function platformName(): MobileClientErrorPlatform {
  if (Platform.OS === 'android') return 'android';
  if (Platform.OS === 'ios') return 'ios';
  return 'web';
}

export function reportMobileError(
  source: MobileClientErrorSource,
  error: unknown,
  screen?: string,
  context?: Record<string, string | number | boolean | null>,
) {
  const api = activeApi;
  if (!api) return;
  const rawMessage =
    error instanceof Error
      ? error.message || error.name
      : typeof error === 'string'
        ? error
        : 'Unknown mobile error';
  const message = redactClientErrorText(rawMessage, 1000);
  if (!message) return;

  const targetScreen = (screen || currentScreen || '').slice(0, 160);
  const key = `${source}|${targetScreen}|${message.slice(0, 140)}`;
  const now = Date.now();
  const prev = recentFingerprints.get(key) || 0;
  if (now - prev < 60_000) return;
  recentFingerprints.set(key, now);
  if (recentFingerprints.size > 40) {
    for (const [k, ts] of recentFingerprints) {
      if (now - ts > 60_000) recentFingerprints.delete(k);
    }
  }

  const stack = error instanceof Error && error.stack
    ? redactClientErrorText(error.stack, 4000)
    : undefined;

  const otaId = Updates.updateId ? Updates.updateId.slice(0, 8) : null;
  const enrichedContext = otaId ? { otaId, ...(context || {}) } : context;
  void api
    .reportClientError({
      platform: platformName(),
      appVersion: appVersion(),
      osVersion: Device.osVersion ? `${Platform.OS} ${Device.osVersion}` : undefined,
      deviceModel: Device.modelName || undefined,
      screen: targetScreen || undefined,
      source,
      message,
      stack,
      context: enrichedContext,
    })
    .catch(() => {
      // Telemetry must never throw or disturb user flows.
    });
}

export function installGlobalErrorHandler() {
  if (globalInstalled || Platform.OS === 'web') return;
  const g = globalThis as unknown as {
    ErrorUtils?: {
      getGlobalHandler?: () => ((error: unknown, isFatal?: boolean) => void) | undefined;
      setGlobalHandler?: (handler: (error: unknown, isFatal?: boolean) => void) => void;
    };
  };
  if (!g.ErrorUtils?.setGlobalHandler) return;
  globalInstalled = true;
  const previous = g.ErrorUtils.getGlobalHandler?.();
  g.ErrorUtils.setGlobalHandler((error: unknown, isFatal?: boolean) => {
    reportMobileError('unhandled_js', error, undefined, { fatal: Boolean(isFatal) });
    if (previous) previous(error, isFatal);
  });
}
