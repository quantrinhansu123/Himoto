import 'server-only';
import { getVercelOidcToken } from '@vercel/oidc';
import type { MobileNotificationTargetScreen, MobilePushEventKind } from '../../../shared/mobile-notifications';

export interface FcmFederation { projectId: string; projectNumber: string; serviceAccount: string; pool: string; provider: string }

export interface RichPushPayload {
  title: string;
  body: string;
  targetScreen?: MobileNotificationTargetScreen | null;
  targetParams?: Record<string, string>;
  priority?: 'normal' | 'high';
  ttlSeconds?: number;
  badge?: number;
  hideLockscreenDetail?: boolean;
  collapseKey?: string;
  channelId?: 'himoto-urgent' | 'himoto-shift' | 'himoto-work';
  notificationId?: number;
}

let cached: { identity: string; token: string; until: number } | undefined;

function configuration(): FcmFederation | null {
  if (process.env.HIMOTO_MOBILE_ENABLED !== 'true' || process.env.HIMOTO_MOBILE_PUSH_ENABLED !== 'true') return null;
  const c = {
    projectId: process.env.GCP_PROJECT_ID || '',
    projectNumber: process.env.GCP_PROJECT_NUMBER || '',
    serviceAccount: process.env.GCP_SERVICE_ACCOUNT_EMAIL || '',
    pool: process.env.GCP_WORKLOAD_IDENTITY_POOL_ID || '',
    provider: process.env.GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID || '',
  };
  if (
    !/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(c.projectId)
    || !/^\d{6,20}$/.test(c.projectNumber)
    || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(c.serviceAccount.split('@')[0])
    || !c.serviceAccount.endsWith(`@${c.projectId}.iam.gserviceaccount.com`)
    || ![c.pool, c.provider].every(v => /^[a-z][a-z0-9-]{3,31}$/.test(v))
  ) return null;
  return c;
}

export function mobilePushConfigured() { return configuration() !== null; }

/** Google verifies Vercel's signature, issuer, audience and exact production subject.
 * Short-lived credentials stay in memory; there is no service-account private key.
 */
export async function federatedFcmToken(c: FcmFederation, subjectToken: () => Promise<string> = getVercelOidcToken): Promise<string> {
  const identity = JSON.stringify(c);
  if (cached?.identity === identity && cached.until > Date.now()) return cached.token;
  const response = await fetch('https://sts.googleapis.com/v1/token', {
    method: 'POST',
    signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grantType: 'urn:ietf:params:oauth:grant-type:token-exchange',
      audience: `//iam.googleapis.com/projects/${c.projectNumber}/locations/global/workloadIdentityPools/${c.pool}/providers/${c.provider}`,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token',
      subjectToken: await subjectToken(),
      subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt',
    }),
  });
  const external = await response.json().catch(() => null);
  if (!response.ok || typeof external?.access_token !== 'string') throw new Error('FCM federation unavailable');
  const impersonation = await fetch(
    `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(c.serviceAccount)}:generateAccessToken`,
    {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${external.access_token}` },
      body: JSON.stringify({ scope: ['https://www.googleapis.com/auth/firebase.messaging'], lifetime: '600s' }),
    },
  );
  const access = await impersonation.json().catch(() => null);
  const until = Date.parse(access?.expireTime);
  if (!impersonation.ok || typeof access?.accessToken !== 'string' || !Number.isFinite(until) || until < Date.now() + 30000) {
    throw new Error('FCM service identity unavailable');
  }
  cached = { identity, token: access.accessToken, until: Math.min(until - 30000, Date.now() + 540000) };
  return access.accessToken;
}

export type PushOutcome = 'sent' | 'invalid' | 'unknown' | 'failed';
export const isExpoPushToken = (token: string) =>
  /^Expo(?:nent)?PushToken\[[A-Za-z0-9_:-]{10,512}\]$/.test(token);

export function defaultChannelForKind(kind: MobilePushEventKind): 'himoto-urgent' | 'himoto-shift' | 'himoto-work' {
  if (kind === 'shift_schedule' || kind === 'shift_reminder') return 'himoto-shift';
  if (kind === 'gps_alert' || kind === 'transfer' || kind === 'deposit_refund' || kind === 'approval' || kind === 'approval_result' || kind === 'test') {
    return 'himoto-urgent';
  }
  return 'himoto-work';
}

export function defaultTtlSecondsForKind(kind: MobilePushEventKind): number {
  if (kind === 'test') return 300;
  if (kind === 'gps_alert') return 14400; // 4h
  if (kind === 'shift_reminder') return 43200; // 12h
  return 86400; // 24h so turned-off / offline devices still receive updates when back online
}

export function isHighPriorityKind(kind: MobilePushEventKind): boolean {
  return ['test', 'activity', 'gps_alert', 'shift_schedule', 'shift_reminder', 'transfer', 'deposit_refund', 'approval', 'approval_result'].includes(kind);
}

function fallbackCopy(kind: MobilePushEventKind): { title: string; body: string } {
  switch (kind) {
    case 'test':
      return { title: 'Himoto · Thông báo thử', body: 'Thiết bị đã kết nối dịch vụ thông báo Himoto thành công.' };
    case 'gps_alert':
      return { title: 'Himoto · Cảnh báo GPS', body: 'Phát hiện chấm công hoặc kiểm kê ca lệch phạm vi cơ sở. Mở Himoto để kiểm tra.' };
    case 'shift_schedule':
      return { title: 'Himoto · Lịch làm việc mới', body: 'Quản lý vừa cập nhật lịch ca làm của bạn. Mở Himoto để xem chi tiết.' };
    case 'shift_reminder':
      return { title: 'Himoto · Nhắc ca làm việc', body: 'Bạn có lịch làm việc cần chú ý hôm nay. Mở Himoto để kiểm tra.' };
    case 'transfer':
      return { title: 'Himoto · Điều chuyển xe', body: 'Có xe điều chuyển mới đến cơ sở cần xác nhận nhận xe.' };
    case 'deposit_refund':
      return { title: 'Himoto · Hoàn cọc hợp đồng', body: 'Có hồ sơ hoàn cọc mới cần kiểm tra trên Himoto.' };
    case 'approval':
      return { title: 'Himoto · Duyệt hợp đồng', body: 'Có hợp đồng thuê sở hữu đang chờ duyệt.' };
    case 'approval_result':
      return { title: 'Himoto · Kết quả duyệt HĐ', body: 'Hợp đồng thuê sở hữu của cơ sở đã được duyệt.' };
    case 'due':
      return { title: 'Himoto · Hợp đồng sắp đến hạn', body: 'Có hợp đồng sắp đến hạn trong 24 giờ. Mở Himoto để xem.' };
    case 'overdue':
      return { title: 'Himoto · Hợp đồng quá hạn', body: 'Có hợp đồng quá hạn cần xử lý. Mở Himoto để xem.' };
    case 'activity':
    default:
      return { title: 'Himoto', body: 'Có sự kiện mới. Mở Himoto để xem.' };
  }
}

export function resolvePushContent(kind: MobilePushEventKind, payload?: RichPushPayload, maskBody = false) {
  const fallback = fallbackCopy(kind);
  const title = (maskBody ? fallback.title : payload?.title || fallback.title).trim().slice(0, 120);
  const rawBody = (payload?.body || fallback.body).trim().slice(0, 320);
  const body = maskBody ? fallback.body : rawBody;
  const channelId = payload?.channelId || defaultChannelForKind(kind);
  const ttlSeconds = Math.max(60, Math.min(2419200, Math.round(payload?.ttlSeconds ?? defaultTtlSecondsForKind(kind))));
  const highPriority = payload?.priority === 'high' || (payload?.priority !== 'normal' && isHighPriorityKind(kind));
  const data: Record<string, string> = {
    screen: 'notifications',
    kind,
    targetScreen: payload?.targetScreen || 'notifications',
    targetParams: JSON.stringify(payload?.targetParams || {}),
    ...(payload?.notificationId ? { notificationId: String(payload.notificationId) } : {}),
  };
  return { title, body, channelId, ttlSeconds, highPriority, data };
}

async function sendExpoApnsPush(
  token: string,
  kind: MobilePushEventKind,
  payload?: RichPushPayload,
): Promise<PushOutcome> {
  if (process.env.HIMOTO_MOBILE_ENABLED !== 'true' || process.env.HIMOTO_MOBILE_PUSH_ENABLED !== 'true') {
    return 'failed';
  }
  const { title, body, channelId, ttlSeconds, highPriority, data } = resolvePushContent(
    kind,
    payload,
    payload?.hideLockscreenDetail === true,
  );
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  const expoAccessToken = process.env.EXPO_ACCESS_TOKEN?.trim();
  if (expoAccessToken) headers.Authorization = `Bearer ${expoAccessToken}`;
  try {
    const response = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      headers,
      body: JSON.stringify({
        to: token,
        title,
        body,
        sound: 'default',
        priority: highPriority ? 'high' : 'default',
        ttl: ttlSeconds,
        channelId,
        ...(typeof payload?.badge === 'number' && payload.badge >= 0 ? { badge: payload.badge } : {}),
        data,
        categoryId: channelId,
      }),
    });
    const res = await response.json().catch(() => null);
    const ticket = Array.isArray(res?.data) ? res.data[0] : res?.data;
    if (response.ok && ticket?.status === 'ok') return 'sent';
    if (ticket?.details?.error === 'DeviceNotRegistered') return 'invalid';
    return response.status >= 500 || response.status === 429 ? 'unknown' : 'failed';
  } catch {
    return 'unknown';
  }
}

export async function sendMobilePush(
  token: string,
  kind: MobilePushEventKind,
  payload?: RichPushPayload,
): Promise<PushOutcome> {
  if (isExpoPushToken(token)) return sendExpoApnsPush(token, kind, payload);
  const c = configuration();
  if (!c) return 'failed';
  let auth: string;
  try { auth = await federatedFcmToken(c); } catch { return 'failed'; }
  try {
    const { title, body, channelId, ttlSeconds, highPriority, data } = resolvePushContent(kind, payload, payload?.hideLockscreenDetail === true);
    const visibility = payload?.hideLockscreenDetail === true ? 'PRIVATE' : 'PUBLIC';
    const tag = payload?.notificationId ? `himoto-${kind}-${payload.notificationId}` : `himoto-${kind}`;
    const collapseKey = payload?.collapseKey || (payload?.notificationId ? undefined : `himoto-${kind}`);
    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${c.projectId}/messages:send`, {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          token,
          notification: { title, body },
          data,
          android: {
            priority: highPriority ? 'high' : 'normal',
            ttl: `${ttlSeconds}s`,
            ...(collapseKey ? { collapse_key: collapseKey } : {}),
            notification: {
              channel_id: channelId,
              tag,
              visibility,
              sound: 'default',
              ...(typeof payload?.badge === 'number' && payload.badge >= 0 ? { notification_count: payload.badge } : {}),
            },
          },
        },
      }),
    });
    const res = await response.json().catch(() => null);
    if (response.ok && typeof res?.name === 'string') return 'sent';
    if (res?.error?.details?.some((d: { errorCode?: string }) => d.errorCode === 'UNREGISTERED')) return 'invalid';
    return response.status >= 500 || response.status === 429 ? 'unknown' : 'failed';
  } catch {
    return 'unknown';
  }
}
