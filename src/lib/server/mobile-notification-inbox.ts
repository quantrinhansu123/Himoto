import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { ownerDatabase } from './himoto-database';
import type { SessionUser } from './management-session';
import { isAdminAccount } from '@/lib/management/permissions';
import { MobileError } from './mobile-session';
import { mobilePushConfigured, sendMobilePush, type RichPushPayload } from './mobile-push-fcm';
import {
  isMobileInboxPage,
  NOTIFICATION_CATEGORIES,
  normalizePushPreferences,
  notificationCategoryForKind,
  type MobileInboxItem,
  type MobileInboxPage,
  type MobileNotificationCategory,
  type MobileNotificationTargetScreen,
  type MobilePushEventKind,
  type MobilePushPreferences,
  type MobilePushStatus,
} from '../../../shared/mobile-notifications';

const PUSH_SESSION_ACTIVE = `(s.expires_at>now() OR EXISTS(SELECT 1 FROM himoto.management_mobile_refresh_sessions r WHERE r.session_id=s.id AND r.expires_at>now() AND r.absolute_expires_at>now()))`;

export interface InboxNotificationDraft {
  userId: number;
  kind: MobilePushEventKind;
  category?: MobileNotificationCategory;
  title: string;
  body: string;
  dedupeKey?: string;
  targetScreen?: MobileNotificationTargetScreen | null;
  targetParams?: Record<string, string>;
  priority?: 'normal' | 'high';
  sendPush?: boolean;
  ttlSeconds?: number;
}

type Queryable = Pick<PoolClient, 'query'>;
// Pending queues (due, overdue, GPS alerts) and legacy group snapshots belong in
// the dedicated "Việc cần xử lý ngay" strip, never duplicated/spammed in the inbox feed.
const INBOX_KIND_SQL = "kind NOT IN ('due','overdue','gps_alert') AND category <> 'gps' AND COALESCE(dedupe_key, '') NOT LIKE 'group:%'";

function isMissingRelation(error: unknown): boolean {
  const code = (error as { code?: string })?.code;
  return code === '42P01' || code === '42703';
}

export async function readUserUnreadCount(userId: number, db: Queryable = ownerDatabase, includeGps = true): Promise<number> {
  try {
    const res = await db.query(
      `SELECT count(*)::int AS n FROM himoto.management_mobile_notifications
       WHERE user_id=$1 AND read_at IS NULL AND ${INBOX_KIND_SQL} AND ($2::boolean OR category<>'gps')`,
      [userId, includeGps],
    );
    return Number(res.rows[0]?.n || 0);
  } catch (error) {
    if (isMissingRelation(error)) return 0;
    throw error;
  }
}

function mapInboxRow(row: Record<string, unknown>): MobileInboxItem {
  const rawParams = row.target_params && typeof row.target_params === 'object' && !Array.isArray(row.target_params)
    ? row.target_params as Record<string, unknown>
    : {};
  const targetParams: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawParams)) {
    if (typeof v === 'string') targetParams[k] = v;
  }
  return {
    id: Number(row.id),
    kind: String(row.kind) as MobilePushEventKind,
    category: String(row.category) as MobileNotificationCategory,
    title: String(row.title),
    body: String(row.body),
    targetScreen: row.target_screen ? String(row.target_screen) as MobileNotificationTargetScreen : null,
    targetParams,
    priority: row.priority === 'high' ? 'high' : 'normal',
    readAt: row.read_at ? new Date(String(row.read_at)).toISOString() : null,
    createdAt: new Date(String(row.created_at)).toISOString(),
  };
}

export async function readMobileInbox(
  user: SessionUser,
  params: URLSearchParams,
  db: Queryable = ownerDatabase,
): Promise<MobileInboxPage> {
  const allowed = new Set(['category', 'before', 'unread']);
  for (const key of params.keys()) {
    if (!allowed.has(key) || params.getAll(key).length !== 1) {
      throw new MobileError('Bộ lọc hộp thư thông báo không hợp lệ.');
    }
  }
  const category = params.get('category') || 'all';
  if (category !== 'all' && !(NOTIFICATION_CATEGORIES as readonly string[]).includes(category)) {
    throw new MobileError('Nhóm thông báo không hợp lệ.');
  }
  const beforeRaw = params.get('before');
  if (beforeRaw !== null && (!/^[1-9]\d{0,14}$/.test(beforeRaw) || !Number.isSafeInteger(Number(beforeRaw)))) {
    throw new MobileError('Con trỏ trang thông báo không hợp lệ.');
  }
  const unreadOnly = params.get('unread') === '1';
  if (params.has('unread') && !['0', '1'].includes(params.get('unread') || '')) {
    throw new MobileError('Bộ lọc chưa đọc không hợp lệ.');
  }

  try {
    const includeGps = isAdminAccount(user);
    const [feed, unreadCount] = await Promise.all([
      db.query(
        `SELECT id, kind, category, title, body, target_screen, target_params, priority, read_at, created_at
         FROM himoto.management_mobile_notifications
         WHERE user_id = $1
           AND ${INBOX_KIND_SQL}
           AND ($5::boolean OR category <> 'gps')
           AND ($2::text = 'all' OR category = $2)
           AND ($3::bigint IS NULL OR id < $3)
           AND (NOT $4::boolean OR read_at IS NULL)
         ORDER BY id DESC
         LIMIT 31`,
        [user.id, category, beforeRaw ? Number(beforeRaw) : null, unreadOnly, includeGps],
      ),
      readUserUnreadCount(user.id, db, includeGps),
    ]);
    const items = feed.rows.slice(0, 30).map(mapInboxRow);
    const page: MobileInboxPage = {
      items,
      unreadCount,
      nextBefore: feed.rows.length > 30 ? items[items.length - 1].id : null,
      observedAt: new Date().toISOString(),
    };
    if (!isMobileInboxPage(page)) throw new Error('Invalid inbox page');
    return page;
  } catch (error) {
    if (isMissingRelation(error)) {
      return { items: [], unreadCount: 0, nextBefore: null, observedAt: new Date().toISOString() };
    }
    throw error;
  }
}

export async function markMobileNotificationsRead(
  user: SessionUser,
  body: Record<string, unknown>,
  db: Queryable = ownerDatabase,
): Promise<{ unreadCount: number }> {
  const all = body.all === true;
  const idsRaw = Array.isArray(body.ids) ? body.ids : [];
  if (!all && (!idsRaw.length || idsRaw.length > 100 || !idsRaw.every(v => Number.isSafeInteger(v) && Number(v) > 0))) {
    throw new MobileError('Chọn thông báo cần đánh dấu đã đọc.');
  }
  try {
    if (all) {
      await db.query(
        'UPDATE himoto.management_mobile_notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL',
        [user.id],
      );
    } else {
      await db.query(
        'UPDATE himoto.management_mobile_notifications SET read_at = now() WHERE user_id = $1 AND id = ANY($2::bigint[]) AND read_at IS NULL',
        [user.id, idsRaw.map(Number)],
      );
    }
    const unreadCount = await readUserUnreadCount(user.id, db, isAdminAccount(user));
    return { unreadCount };
  } catch (error) {
    if (isMissingRelation(error)) return { unreadCount: 0 };
    throw error;
  }
}

export async function updateMobilePushPreferences(
  sessionId: string,
  rawBody: Record<string, unknown>,
  db: Queryable = ownerDatabase,
): Promise<MobilePushStatus> {
  const allowedKeys = new Set(['hideLockscreenDetail', 'mutedCategories']);
  if (Object.keys(rawBody).some(k => !allowedKeys.has(k))) {
    throw new MobileError('Tùy chọn thông báo không hợp lệ.');
  }
  const prefs: MobilePushPreferences = normalizePushPreferences(rawBody);
  try {
    const updated = await db.query(
      `UPDATE himoto.management_mobile_push_devices
       SET preferences = $2::jsonb, updated_at = now()
       WHERE session_id = $1 AND enabled
       RETURNING enabled, preferences`,
      [sessionId, JSON.stringify(prefs)],
    );
    if (!updated.rowCount) {
      return { configured: mobilePushConfigured(), enabled: false, preferences: prefs };
    }
    return {
      configured: mobilePushConfigured(),
      enabled: Boolean(updated.rows[0].enabled),
      preferences: normalizePushPreferences(updated.rows[0].preferences),
    };
  } catch (error) {
    if (isMissingRelation(error)) {
      return { configured: mobilePushConfigured(), enabled: false, preferences: prefs };
    }
    throw error;
  }
}

export async function createAndDispatchNotifications(
  drafts: InboxNotificationDraft[],
  options: { db?: Queryable; send?: typeof sendMobilePush; pushEnabled?: boolean } = {},
): Promise<{ created: number; pushed: number }> {
  if (!drafts.length) return { created: 0, pushed: 0 };
  const db = options.db ?? ownerDatabase;
  const send = options.send ?? sendMobilePush;
  const pushReady = options.pushEnabled ?? mobilePushConfigured();

  const inserted: { id: number; draft: InboxNotificationDraft; category: MobileNotificationCategory }[] = [];

  for (const draft of drafts) {
    if (!Number.isSafeInteger(draft.userId) || draft.userId <= 0) continue;
    if (draft.kind === 'due' || draft.kind === 'overdue') continue;
    const category = draft.category ?? notificationCategoryForKind(draft.kind);
    const title = draft.title.trim().slice(0, 240);
    const body = draft.body.trim().slice(0, 1000);
    if (!title || !body) continue;
    const dedupeKey = draft.dedupeKey ? draft.dedupeKey.trim().slice(0, 240) : null;
    const priority = draft.priority === 'high' ? 'high' : 'normal';
    const targetParams = draft.targetParams || {};
    try {
      const res = await db.query(
        `INSERT INTO himoto.management_mobile_notifications
           (user_id, kind, category, title, body, dedupe_key, target_screen, target_params, priority)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
         ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
         RETURNING id`,
        [
          draft.userId,
          draft.kind,
          category,
          title,
          body,
          dedupeKey,
          draft.targetScreen ?? null,
          JSON.stringify(targetParams),
          priority,
        ],
      );
      if (res.rowCount) {
        inserted.push({ id: Number(res.rows[0].id), draft: { ...draft, title, body, priority, targetParams }, category });
      }
    } catch (error) {
      if (isMissingRelation(error)) return { created: 0, pushed: 0 };
      // Continue remaining notifications rather than aborting batch on one row.
    }
  }

  let pushed = 0;
  if (!inserted.length || !pushReady) return { created: inserted.length, pushed: 0 };

  const userIds = [...new Set(inserted.filter(i => i.draft.sendPush !== false).map(i => i.draft.userId))];
  if (!userIds.length) return { created: inserted.length, pushed: 0 };

  // Fetch active enabled devices & unread counts for target users in two lightweight queries.
  let devicesByUser = new Map<number, { token: string; token_hash: string; preferences: MobilePushPreferences }[]>();
  let unreadByUser = new Map<number, number>();
  try {
    const devRes = await db.query(
      `SELECT d.user_id, d.token, d.token_hash, COALESCE(d.preferences, '{}'::jsonb) AS preferences
       FROM himoto.management_mobile_push_devices d
       JOIN himoto.management_mobile_sessions s ON s.id = d.session_id
       WHERE d.user_id = ANY($1::bigint[])
         AND d.enabled
         AND s.revoked_at IS NULL
         AND ${PUSH_SESSION_ACTIVE}`,
      [userIds],
    );
    for (const row of devRes.rows) {
      const uid = Number(row.user_id);
      const list = devicesByUser.get(uid) || [];
      list.push({
        token: String(row.token),
        token_hash: String(row.token_hash),
        preferences: normalizePushPreferences(row.preferences),
      });
      devicesByUser.set(uid, list);
    }
    const cntRes = await db.query(
      `SELECT user_id, count(*)::int AS n
       FROM himoto.management_mobile_notifications
       WHERE user_id = ANY($1::bigint[]) AND read_at IS NULL AND ${INBOX_KIND_SQL}
       GROUP BY user_id`,
      [userIds],
    );
    for (const row of cntRes.rows) unreadByUser.set(Number(row.user_id), Number(row.n));
  } catch (error) {
    if (isMissingRelation(error)) return { created: inserted.length, pushed: 0 };
    return { created: inserted.length, pushed: 0 };
  }

  for (const item of inserted) {
    if (item.draft.sendPush === false) continue;
    const devices = devicesByUser.get(item.draft.userId) || [];
    if (!devices.length) continue;
    const badge = unreadByUser.get(item.draft.userId) ?? 1;
    const fingerprint = createHash('sha256')
      .update(`${item.id}:${item.draft.kind}:${item.draft.dedupeKey || item.draft.title}`)
      .digest('hex');

    for (const dev of devices) {
      if (dev.preferences.mutedCategories.includes(item.category)) continue;
      const deliveryId = randomUUID();
      try {
        await db.query(
          `INSERT INTO himoto.management_mobile_push_deliveries(id, token_hash, kind, fingerprint, outcome)
           VALUES($1, $2, $3, $4, 'sending')`,
          [deliveryId, dev.token_hash, item.draft.kind, fingerprint],
        );
      } catch {
        // If legacy delivery CHECK constraint hasn't been migrated yet, still attempt push cleanly.
      }
      const rich: RichPushPayload = {
        title: item.draft.title,
        body: item.draft.body,
        targetScreen: item.draft.targetScreen ?? 'notifications',
        targetParams: item.draft.targetParams,
        priority: item.draft.priority,
        ttlSeconds: item.draft.ttlSeconds,
        badge,
        hideLockscreenDetail: dev.preferences.hideLockscreenDetail,
        notificationId: item.id,
      };
      const outcome = await send(dev.token, item.draft.kind, rich);
      await db.query(
        'UPDATE himoto.management_mobile_push_deliveries SET outcome=$2, completed_at=now() WHERE id=$1',
        [deliveryId, outcome === 'invalid' ? 'failed' : outcome],
      ).catch(() => {});
      if (outcome === 'invalid') {
        await db.query('UPDATE himoto.management_mobile_push_devices SET enabled=false WHERE token_hash=$1', [dev.token_hash]).catch(() => {});
      } else if (outcome === 'sent') {
        pushed++;
      }
    }
  }

  return { created: inserted.length, pushed };
}
