export const CLIENT_ERROR_SOURCES = [
  'error_boundary',
  'unhandled_js',
  'unhandled_rejection',
  'api_error',
] as const;
export type MobileClientErrorSource = typeof CLIENT_ERROR_SOURCES[number];

export const CLIENT_ERROR_PLATFORMS = ['android', 'ios', 'web'] as const;
export type MobileClientErrorPlatform = typeof CLIENT_ERROR_PLATFORMS[number];

export interface MobileClientErrorInput {
  platform: MobileClientErrorPlatform;
  appVersion: string;
  osVersion?: string;
  deviceModel?: string;
  screen?: string;
  source: MobileClientErrorSource;
  message: string;
  stack?: string;
  context?: Record<string, string | number | boolean | null>;
}

export interface MobileClientErrorRecord {
  id: number;
  userId: number | null;
  userName: string | null;
  storeId: number | null;
  platform: MobileClientErrorPlatform;
  appVersion: string;
  osVersion: string | null;
  deviceModel: string | null;
  screen: string | null;
  source: MobileClientErrorSource;
  message: string;
  stack: string | null;
  context: Record<string, string | number | boolean | null>;
  fingerprint: string;
  createdAt: string;
}

export interface MobileClientErrorList {
  rows: MobileClientErrorRecord[];
  total: number;
  observedAt: string;
}

/** Scrub bearer tokens, passwords, Vietnamese phone numbers, and 12-digit ID cards before storing telemetry. */
export function redactClientErrorText(raw: string, maxLen = 1000): string {
  const cleaned = String(raw || '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/(password|token|secret|authorization|cookie)\s*[:=]\s*["']?[^\s,"'}]+/gi, '$1=[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[JWT_REDACTED]')
    .replace(/\b0[35789]\d{8}\b/g, '[PHONE]')
    .replace(/\b\d{12}\b/g, '[ID_NUMBER]')
    .trim();
  return cleaned.slice(0, maxLen);
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function isMobileClientErrorList(value: unknown): value is MobileClientErrorList {
  if (!object(value)) return false;
  const v = value as unknown as MobileClientErrorList;
  return Array.isArray(v.rows)
    && Number.isSafeInteger(v.total) && v.total >= 0
    && typeof v.observedAt === 'string' && Number.isFinite(Date.parse(v.observedAt))
    && v.rows.every(r =>
      object(r)
      && Number.isSafeInteger(r.id) && r.id > 0
      && (CLIENT_ERROR_PLATFORMS as readonly string[]).includes(r.platform)
      && typeof r.appVersion === 'string'
      && (CLIENT_ERROR_SOURCES as readonly string[]).includes(r.source)
      && typeof r.message === 'string'
      && typeof r.fingerprint === 'string'
      && typeof r.createdAt === 'string' && Number.isFinite(Date.parse(r.createdAt)),
    );
}
