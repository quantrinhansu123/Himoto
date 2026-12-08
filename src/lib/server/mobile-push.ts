import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { ownerDatabase } from './himoto-database';
import { sessionUserById, isAdminAccount } from './management-session';
import { MobileError } from './mobile-session';
import { mobileBody } from './mobile-writes';
import { mobilePushConfigured, sendMobilePush, type RichPushPayload } from './mobile-push-fcm';
import { readNotificationState, withNotificationSnapshot, type NotificationState } from './mobile-notifications';
import { readUserUnreadCount } from './mobile-notification-inbox';
import { notificationPushPolicy } from '../../../shared/notification-push-policy';
import {
  DEFAULT_PUSH_PREFERENCES,
  normalizePushPreferences,
  notificationCategoryForKind,
  type MobileNotificationTargetScreen,
  type MobilePushPreferences,
  type MobilePushStatus,
  type MobilePushTest,
} from '../../../shared/mobile-notifications';

// Push follows the device session lifetime, while API access still requires a
// current access token. A valid refresh session keeps a closed app subscribed.
const PUSH_SESSION_ACTIVE = `(s.expires_at>now() OR EXISTS(SELECT 1 FROM himoto.management_mobile_refresh_sessions r WHERE r.session_id=s.id AND r.expires_at>now() AND r.absolute_expires_at>now()))`;

function buildGroupRichSummary(group: NotificationState): {
  title: string;
  body: string;
  targetScreen: MobileNotificationTargetScreen;
  targetParams: Record<string, string>;
  priority: 'normal' | 'high';
} {
  const rows = group.rows;
  const count = group.count;
  const first = rows[0];
  const sampleLabels = rows.slice(0, 3).map(r => r.label).join(', ');
  const more = count > 3 ? ` và ${count - 3} mục khác` : '';

  if (group.kind === 'transfer') {
    if (count === 1 && first) {
      return {
        title: `Điều chuyển xe đến · ${first.label}`,
        body: `Xe ${first.label} đang chờ xác nhận nhận điều chuyển tại cơ sở. Bấm để kiểm tra.`,
        targetScreen: 'transfer',
        targetParams: { id: String(first.id), eventId: String(first.target_id) },
        priority: 'high',
      };
    }
    return {
      title: `${count} xe điều chuyển cần nhận`,
      body: `Xe chờ nhận: ${sampleLabels}${more}. Bấm để xem danh sách.`,
      targetScreen: 'notifications',
      targetParams: { kind: 'transfer' },
      priority: 'high',
    };
  }

  if (group.kind === 'approval') {
    if (count === 1 && first) {
      return {
        title: `Chờ duyệt HĐ sở hữu · ${first.label}`,
        body: `Hợp đồng thuê sở hữu ${first.label} đang chờ duyệt. Bấm để mở hồ sơ.`,
        targetScreen: 'contract',
        targetParams: { id: String(first.id) },
        priority: 'high',
      };
    }
    return {
      title: `${count} hợp đồng thuê sở hữu chờ duyệt`,
      body: `HĐ chờ duyệt: ${sampleLabels}${more}. Bấm để kiểm tra.`,
      targetScreen: 'notifications',
      targetParams: { kind: 'approval' },
      priority: 'high',
    };
  }

  if (group.kind === 'gps_alert') {
    if (count === 1 && first) {
      const isAtt = first.target === 'attendance';
      return {
        title: 'Himoto · Cảnh báo lệch GPS',
        body: first.label,
        targetScreen: isAtt ? 'attendance_history' : 'shift_report',
        targetParams: isAtt ? {} : { id: String(first.target_id ?? Math.floor(first.id / 2)) },
        priority: 'high',
      };
    }
    return {
      title: `Cảnh báo GPS (${count} bất thường)`,
      body: `${first ? first.label : 'Phát hiện chấm công hoặc kiểm kê ca lệch phạm vi cơ sở'}${count > 1 ? ` (+${count - 1} cảnh báo khác)` : ''}.`,
      targetScreen: 'notifications',
      targetParams: { kind: 'gps_alert' },
      priority: 'high',
    };
  }

  if (group.kind === 'due') {
    if (count === 1 && first) {
      return {
        title: `HĐ ${first.label} sắp đến hạn (24h)`,
        body: `Hợp đồng ${first.label} sắp tới hạn trả xe hoặc kỳ thanh toán trong 24 giờ tới.`,
        targetScreen: 'contract',
        targetParams: { id: String(first.id) },
        priority: 'normal',
      };
    }
    return {
      title: `${count} hợp đồng sắp đến hạn (24h)`,
      body: `Sắp đến hạn: ${sampleLabels}${more}. Bấm để liên hệ và nhắc khách.`,
      targetScreen: 'notifications',
      targetParams: { kind: 'due' },
      priority: 'normal',
    };
  }

  // overdue
  if (count === 1 && first) {
    return {
      title: `HĐ ${first.label} đã quá hạn`,
      body: `Hợp đồng ${first.label} đã quá hạn trả hoặc thanh toán cần xử lý.`,
      targetScreen: 'contract',
      targetParams: { id: String(first.id) },
      priority: 'normal',
    };
  }
  return {
    title: `${count} hợp đồng quá hạn cần xử lý`,
    body: `HĐ quá hạn: ${sampleLabels}${more}. Bấm để theo dõi và xử lý.`,
    targetScreen: 'notifications',
    targetParams: { kind: 'overdue' },
    priority: 'normal',
  };
}

async function recordInboxGroupItem(
  userId: number,
  group: NotificationState,
  summary: ReturnType<typeof buildGroupRichSummary>,
): Promise<number | undefined> {
  try {
    const dedupeKey = `group:${group.kind}:${group.fingerprint.slice(0, 24)}`;
    const res = await ownerDatabase.query(
      `INSERT INTO himoto.management_mobile_notifications
         (user_id, kind, category, title, body, dedupe_key, target_screen, target_params, priority)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
       ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL
       DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, target_params = EXCLUDED.target_params
       RETURNING id`,
      [
        userId,
        group.kind,
        notificationCategoryForKind(group.kind),
        summary.title,
        summary.body,
        dedupeKey,
        summary.targetScreen,
        JSON.stringify(summary.targetParams),
        summary.priority,
      ],
    );
    return res.rows[0] ? Number(res.rows[0].id) : undefined;
  } catch {
    return undefined;
  }
}

export async function testMobilePush(request: NextRequest, userId: number, sessionId: string): Promise<MobilePushTest> {
  if (!mobilePushConfigured()) throw new MobileError('Thông báo chưa được cấu hình.', 503, 'PUSH_UNAVAILABLE');
  if (request.nextUrl.searchParams.size || Object.keys(await mobileBody(request, 256)).length) {
    throw new MobileError('Yêu cầu thử thông báo không hợp lệ.');
  }
  const device = (await ownerDatabase.query(`WITH target AS (
    SELECT d.token_hash FROM himoto.management_mobile_push_devices d JOIN himoto.management_mobile_sessions s ON s.id=d.session_id
      WHERE d.user_id=$1 AND d.session_id=$2 AND d.enabled AND s.revoked_at IS NULL AND ${PUSH_SESSION_ACTIVE}
      ORDER BY d.updated_at DESC LIMIT 1)
    UPDATE himoto.management_mobile_push_devices d SET test_sent_at=clock_timestamp() FROM target t
    WHERE d.token_hash=t.token_hash AND (d.test_sent_at IS NULL OR d.test_sent_at<now()-interval '1 minute')
    RETURNING d.token, d.token_hash`, [userId, sessionId])).rows[0];
  if (!device) throw new MobileError('Bật thông báo trên thiết bị trước; nếu vừa thử, chờ một phút rồi thử lại.', 429, 'PUSH_TEST_LIMIT');

  let prefs: MobilePushPreferences = { ...DEFAULT_PUSH_PREFERENCES, mutedCategories: [] };
  try {
    const p = (await ownerDatabase.query('SELECT preferences FROM himoto.management_mobile_push_devices WHERE token_hash=$1', [device.token_hash])).rows[0];
    if (p) prefs = normalizePushPreferences(p.preferences);
  } catch {
    // Legacy schema before preferences column migration.
  }

  const badge = await readUserUnreadCount(userId);
  const outcome = await sendMobilePush(device.token, 'test', {
    title: 'Himoto · Thông báo thử',
    body: 'Kết nối thông báo đẩy hoạt động tốt! Khi có ca làm, điều chuyển xe hoặc hồ sơ mới, máy sẽ báo ngay.',
    targetScreen: 'notifications',
    targetParams: {},
    priority: 'high',
    ttlSeconds: 300,
    badge,
    hideLockscreenDetail: prefs.hideLockscreenDetail,
  });
  if (outcome === 'invalid') {
    await ownerDatabase.query('UPDATE himoto.management_mobile_push_devices SET enabled=false WHERE token_hash=$1 AND session_id=$2', [device.token_hash, sessionId]);
  }
  if (outcome === 'invalid' || outcome === 'failed') {
    throw new MobileError('Chưa gửi được thông báo thử. Kiểm tra mạng và bật lại thông báo.', 503, 'PUSH_UNAVAILABLE');
  }
  return { outcome };
}

export async function readMobilePushStatus(sessionId: string): Promise<MobilePushStatus> {
  if (!mobilePushConfigured()) {
    return { configured: false, enabled: false, preferences: { ...DEFAULT_PUSH_PREFERENCES, mutedCategories: [] } };
  }
  try {
    const result = await ownerDatabase.query(
      'SELECT enabled, preferences FROM himoto.management_mobile_push_devices WHERE session_id=$1 ORDER BY updated_at DESC LIMIT 1',
      [sessionId],
    );
    const row = result.rows[0];
    return {
      configured: true,
      enabled: Boolean(row?.enabled),
      preferences: normalizePushPreferences(row?.preferences),
    };
  } catch {
    const result = await ownerDatabase.query('SELECT 1 FROM himoto.management_mobile_push_devices WHERE session_id=$1 AND enabled LIMIT 1', [sessionId]);
    return { configured: true, enabled: result.rowCount === 1, preferences: { ...DEFAULT_PUSH_PREFERENCES, mutedCategories: [] } };
  }
}

const isValidPushToken = (token: string) =>
  /^[A-Za-z0-9_:-]{20,4096}$/.test(token)
  || /^ExponentPushToken\[[A-Za-z0-9_:-]{10,512}\]$/.test(token);

export async function registerMobilePush(request: NextRequest, userId: number, sessionId: string) {
  if (!mobilePushConfigured()) throw new MobileError('Thông báo chưa được cấu hình. Vui lòng thử lại sau.', 503, 'PUSH_UNAVAILABLE');
  const body = await mobileBody(request, 8192);
  if (
    Object.keys(body).some(key => !['token', 'activity'].includes(key))
    || typeof body.token !== 'string'
    || !isValidPushToken(body.token)
    || (body.activity !== undefined && typeof body.activity !== 'boolean')
  ) {
    throw new MobileError('Đăng ký thông báo không hợp lệ.', 400, 'INVALID_PUSH_TOKEN');
  }
  const hash = createHash('sha256').update(body.token).digest('hex');
  await ownerDatabase.query(`INSERT INTO himoto.management_mobile_push_devices AS d(token_hash,token,user_id,session_id,activity_enabled_at)
    VALUES($1,$2,$3,$4,CASE WHEN $5::boolean THEN clock_timestamp() ELSE NULL END) ON CONFLICT(token_hash) DO UPDATE SET token=EXCLUDED.token,user_id=EXCLUDED.user_id,
    session_id=EXCLUDED.session_id,enabled=true,updated_at=now(),
    activity_enabled_at=CASE WHEN $5::boolean THEN CASE WHEN d.session_id=EXCLUDED.session_id AND d.enabled THEN COALESCE(d.activity_enabled_at,clock_timestamp()) ELSE clock_timestamp() END ELSE NULL END,
    state=CASE WHEN d.session_id=EXCLUDED.session_id THEN d.state ELSE '{}'::jsonb END,
    checked_at=CASE WHEN d.session_id=EXCLUDED.session_id THEN d.checked_at ELSE NULL END,
    lease_id=NULL,lease_until=NULL`, [hash, body.token, userId, sessionId, body.activity === true]);
  return readMobilePushStatus(sessionId);
}

export async function disableMobilePush(sessionId: string) {
  await ownerDatabase.query(
    'UPDATE himoto.management_mobile_push_devices SET enabled=false,activity_enabled_at=NULL,updated_at=now(),lease_id=NULL,lease_until=NULL WHERE session_id=$1',
    [sessionId],
  );
  return { configured: mobilePushConfigured(), enabled: false };
}

/** Called by the existing authenticated scheduler. No changes to business records. */
export async function dispatchMobilePush(budgetMs = 45000) {
  if (!mobilePushConfigured()) return { configured: false, checked: 0, sent: 0 };
  const deadline = Date.now() + budgetMs, lease = randomUUID();
  const candidates = (await ownerDatabase.query(`WITH candidates AS (
    SELECT token_hash FROM himoto.management_mobile_push_devices WHERE enabled
      AND (checked_at IS NULL OR checked_at<now()-interval '5 minutes')
      AND (lease_until IS NULL OR lease_until<now()) ORDER BY checked_at NULLS FIRST LIMIT 25 FOR UPDATE SKIP LOCKED)
    UPDATE himoto.management_mobile_push_devices d SET lease_id=$1,lease_until=now()+interval '2 minutes'
    FROM candidates c WHERE d.token_hash=c.token_hash RETURNING d.*`, [lease])).rows;
  let checked = 0, sent = 0;
  for (const device of candidates) {
    if (Date.now() > deadline - 12000) break;
    try {
      const session = (await ownerDatabase.query(`SELECT user_id,password_version FROM himoto.management_mobile_sessions s
        WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND ${PUSH_SESSION_ACTIVE} AND s.token_hash IS NOT NULL`, [device.session_id, device.user_id])).rows[0];
      const user = session && await sessionUserById(Number(session.user_id), Number(session.password_version), ownerDatabase);
      if (!user) {
        await ownerDatabase.query('UPDATE himoto.management_mobile_push_devices SET enabled=false WHERE token_hash=$1 AND lease_id=$2', [device.token_hash, lease]);
        continue;
      }
      const prefs = normalizePushPreferences(device.preferences);
      const current = await withNotificationSnapshot(user, db => readNotificationState(db, user));
      const next: Record<string, string> = {};
      for (const group of current) {
        next[group.kind] = group.fingerprint;
        const policy = notificationPushPolicy(group, device.state || {});
        next[policy.memberKey] = policy.members;
        if (device.state?.[policy.sentKey]) next[policy.sentKey] = device.state[policy.sentKey];
        if (!group.count || device.state?.[group.kind] === group.fingerprint || !policy.added) continue;
        if (policy.throttled) {
          next[group.kind] = device.state[group.kind] || '';
          next[policy.memberKey] = device.state[policy.memberKey] || '[]';
          continue;
        }
        const summary = buildGroupRichSummary(group);
        const notificationId = await recordInboxGroupItem(user.id, group, summary);
        const category = notificationCategoryForKind(group.kind);
        if (prefs.mutedCategories.includes(category)) {
          next[policy.sentKey] = String(Date.now());
          continue;
        }
        if (Date.now() > deadline - 12000) throw new Error('Push budget exhausted');
        // Check the lease/session immediately before outbound send; concurrent
        // opt-out, actor replacement and logout stop the old worker here.
        const still = await ownerDatabase.query(`SELECT 1 FROM himoto.management_mobile_push_devices d
          JOIN himoto.management_mobile_sessions s ON s.id=d.session_id WHERE d.token_hash=$1 AND d.lease_id=$2 AND d.enabled
          AND s.revoked_at IS NULL AND ${PUSH_SESSION_ACTIVE}`, [device.token_hash, lease]);
        if (!still.rowCount) break;
        const id = randomUUID();
        let claimed = true;
        try {
          const claim = await ownerDatabase.query(`WITH claimed AS (
            UPDATE himoto.management_mobile_push_devices SET state=jsonb_set(state,ARRAY[$3::text],to_jsonb($4::text))
            WHERE token_hash=$2 AND lease_id=$5 AND enabled RETURNING token_hash)
            INSERT INTO himoto.management_mobile_push_deliveries(id,token_hash,kind,fingerprint,outcome)
            SELECT $1,token_hash,$3,$4,'sending' FROM claimed RETURNING id`, [id, device.token_hash, group.kind, group.fingerprint, lease]);
          claimed = Boolean(claim.rowCount);
        } catch {
          claimed = true;
        }
        if (!claimed) break;
        const badge = await readUserUnreadCount(user.id);
        const rich: RichPushPayload = {
          title: summary.title,
          body: summary.body,
          targetScreen: summary.targetScreen,
          targetParams: summary.targetParams,
          priority: summary.priority,
          badge,
          hideLockscreenDetail: prefs.hideLockscreenDetail,
          notificationId,
        };
        const outcome = await sendMobilePush(device.token, group.kind, rich);
        await ownerDatabase.query(
          'UPDATE himoto.management_mobile_push_deliveries SET outcome=$2,completed_at=now() WHERE id=$1',
          [id, outcome === 'invalid' ? 'failed' : outcome],
        ).catch(() => {});
        if (outcome === 'invalid') {
          await ownerDatabase.query('UPDATE himoto.management_mobile_push_devices SET enabled=false WHERE token_hash=$1 AND lease_id=$2', [device.token_hash, lease]);
          break;
        }
        if (outcome === 'sent') sent++;
        // Unknown may have reached FCM: retain the fingerprint to avoid blind replay.
        if (outcome === 'failed') {
          delete next[group.kind];
          next[policy.memberKey] = device.state?.[policy.memberKey] || '[]';
        } else {
          next[policy.sentKey] = String(Date.now());
        }
      }
      await ownerDatabase.query(`UPDATE himoto.management_mobile_push_devices SET state=$3::jsonb,checked_at=now(),lease_until=NULL,lease_id=NULL
        WHERE token_hash=$1 AND lease_id=$2`, [device.token_hash, lease, JSON.stringify(next)]);
      checked++;
    } catch {
      // No exception text can include an FCM token, credential or provider body.
      await ownerDatabase.query(
        'UPDATE himoto.management_mobile_push_devices SET checked_at=now(),lease_until=NULL,lease_id=NULL WHERE token_hash=$1 AND lease_id=$2',
        [device.token_hash, lease],
      ).catch(() => {});
    }
  }
  await ownerDatabase.query('UPDATE himoto.management_mobile_push_devices SET lease_id=NULL,lease_until=NULL WHERE lease_id=$1', [lease]);
  return { configured: true, checked, sent };
}

/** Immediate GPS alert push exclusively for Admin devices (bypasses 5-minute poll). */
export async function dispatchAdminGpsPush(budgetMs = 15000) {
  if (!mobilePushConfigured()) return { configured: false, checked: 0, sent: 0 };
  const deadline = Date.now() + budgetMs, lease = randomUUID();
  const candidates = (await ownerDatabase.query(`WITH candidates AS (
    SELECT token_hash FROM himoto.management_mobile_push_devices WHERE enabled
      AND (lease_until IS NULL OR lease_until<now()) ORDER BY updated_at DESC LIMIT 25 FOR UPDATE SKIP LOCKED)
    UPDATE himoto.management_mobile_push_devices d SET lease_id=$1,lease_until=now()+interval '1 minute'
    FROM candidates c WHERE d.token_hash=c.token_hash RETURNING d.*`, [lease])).rows;
  let checked = 0, sent = 0;
  for (const device of candidates) {
    if (Date.now() > deadline - 4000) break;
    try {
      const session = (await ownerDatabase.query(`SELECT user_id,password_version FROM himoto.management_mobile_sessions s
        WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND ${PUSH_SESSION_ACTIVE} AND s.token_hash IS NOT NULL`, [device.session_id, device.user_id])).rows[0];
      const user = session && await sessionUserById(Number(session.user_id), Number(session.password_version), ownerDatabase);
      if (!user) {
        await ownerDatabase.query('UPDATE himoto.management_mobile_push_devices SET enabled=false,lease_id=NULL,lease_until=NULL WHERE token_hash=$1 AND lease_id=$2', [device.token_hash, lease]);
        continue;
      }
      if (!isAdminAccount(user)) {
        await ownerDatabase.query('UPDATE himoto.management_mobile_push_devices SET lease_id=NULL,lease_until=NULL WHERE token_hash=$1 AND lease_id=$2', [device.token_hash, lease]);
        continue;
      }
      const prefs = normalizePushPreferences(device.preferences);
      const current = await withNotificationSnapshot(user, db => readNotificationState(db, user, ['gps_alert']));
      const group = current.find(g => g.kind === 'gps_alert');
      const next: Record<string, string> = { ...(device.state || {}) };
      if (group) {
        const policy = notificationPushPolicy(group, device.state || {});
        next[group.kind] = group.fingerprint;
        next[policy.memberKey] = policy.members;
        if (group.count > 0 && device.state?.[group.kind] !== group.fingerprint && policy.added) {
          const summary = buildGroupRichSummary(group);
          const notificationId = await recordInboxGroupItem(user.id, group, summary);
          if (!prefs.mutedCategories.includes('gps')) {
            const still = await ownerDatabase.query(`SELECT 1 FROM himoto.management_mobile_push_devices d
              JOIN himoto.management_mobile_sessions s ON s.id=d.session_id WHERE d.token_hash=$1 AND d.lease_id=$2 AND d.enabled
              AND s.revoked_at IS NULL AND ${PUSH_SESSION_ACTIVE}`, [device.token_hash, lease]);
            if (still.rowCount) {
              const id = randomUUID();
              let claimed = true;
              try {
                const claim = await ownerDatabase.query(`WITH claimed AS (
                  UPDATE himoto.management_mobile_push_devices SET state=jsonb_set(state,ARRAY[$3::text],to_jsonb($4::text))
                  WHERE token_hash=$2 AND lease_id=$5 AND enabled RETURNING token_hash)
                  INSERT INTO himoto.management_mobile_push_deliveries(id,token_hash,kind,fingerprint,outcome)
                  SELECT $1,token_hash,$3,$4,'sending' FROM claimed RETURNING id`, [id, device.token_hash, group.kind, group.fingerprint, lease]);
                claimed = Boolean(claim.rowCount);
              } catch {
                claimed = true;
              }
              if (claimed) {
                const badge = await readUserUnreadCount(user.id);
                const outcome = await sendMobilePush(device.token, group.kind, {
                  title: summary.title,
                  body: summary.body,
                  targetScreen: summary.targetScreen,
                  targetParams: summary.targetParams,
                  priority: 'high',
                  badge,
                  hideLockscreenDetail: prefs.hideLockscreenDetail,
                  notificationId,
                });
                await ownerDatabase.query(
                  'UPDATE himoto.management_mobile_push_deliveries SET outcome=$2,completed_at=now() WHERE id=$1',
                  [id, outcome === 'invalid' ? 'failed' : outcome],
                ).catch(() => {});
                if (outcome === 'invalid') {
                  await ownerDatabase.query('UPDATE himoto.management_mobile_push_devices SET enabled=false,lease_id=NULL,lease_until=NULL WHERE token_hash=$1 AND lease_id=$2', [device.token_hash, lease]);
                  continue;
                }
                if (outcome === 'sent') sent++;
                if (outcome === 'failed') {
                  delete next[group.kind];
                  next[policy.memberKey] = device.state?.[policy.memberKey] || '[]';
                } else {
                  next[policy.sentKey] = String(Date.now());
                }
              }
            }
          } else {
            next[policy.sentKey] = String(Date.now());
          }
        }
      }
      await ownerDatabase.query(`UPDATE himoto.management_mobile_push_devices SET state=$3::jsonb,lease_until=NULL,lease_id=NULL
        WHERE token_hash=$1 AND lease_id=$2`, [device.token_hash, lease, JSON.stringify(next)]);
      checked++;
    } catch {
      await ownerDatabase.query(
        'UPDATE himoto.management_mobile_push_devices SET lease_until=NULL,lease_id=NULL WHERE token_hash=$1 AND lease_id=$2',
        [device.token_hash, lease],
      ).catch(() => {});
    }
  }
  await ownerDatabase.query('UPDATE himoto.management_mobile_push_devices SET lease_id=NULL,lease_until=NULL WHERE lease_id=$1', [lease]);
  return { configured: true, checked, sent };
}
