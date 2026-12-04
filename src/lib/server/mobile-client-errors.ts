import 'server-only';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { ownerDatabase } from './himoto-database';
import { isAdminAccount, type SessionUser } from './management-session';
import { MobileError } from './mobile-session';
import {
  CLIENT_ERROR_PLATFORMS,
  CLIENT_ERROR_SOURCES,
  isMobileClientErrorList,
  redactClientErrorText,
  type MobileClientErrorList,
  type MobileClientErrorPlatform,
  type MobileClientErrorRecord,
  type MobileClientErrorSource,
} from '../../../shared/mobile-client-errors';

type Queryable = Pick<PoolClient, 'query'>;

function isMissingRelation(error: unknown): boolean {
  const code = (error as { code?: string })?.code;
  return code === '42P01' || code === '42703';
}

function sanitizeContext(raw: unknown): Record<string, string | number | boolean | null> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string | number | boolean | null> = {};
  let count = 0;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 12) break;
    const cleanKey = key.trim().slice(0, 48);
    if (!cleanKey || /token|password|secret|cookie|authorization/i.test(cleanKey)) continue;
    if (val === null || typeof val === 'boolean' || (typeof val === 'number' && Number.isFinite(val))) {
      out[cleanKey] = val;
      count++;
    } else if (typeof val === 'string') {
      out[cleanKey] = redactClientErrorText(val, 200);
      count++;
    }
  }
  return out;
}

export async function recordMobileClientError(
  user: SessionUser,
  body: Record<string, unknown>,
  db: Queryable = ownerDatabase,
): Promise<{ recorded: true }> {
  const platform = String(body.platform || '') as MobileClientErrorPlatform;
  const source = String(body.source || '') as MobileClientErrorSource;
  const appVersion = String(body.appVersion || '').trim().slice(0, 32);
  const message = redactClientErrorText(String(body.message || ''), 1000);
  if (
    !(CLIENT_ERROR_PLATFORMS as readonly string[]).includes(platform)
    || !(CLIENT_ERROR_SOURCES as readonly string[]).includes(source)
    || !appVersion
    || !message
  ) {
    throw new MobileError('Báo cáo lỗi ứng dụng không hợp lệ.');
  }
  const osVersion = body.osVersion ? redactClientErrorText(String(body.osVersion), 64) : null;
  const deviceModel = body.deviceModel ? redactClientErrorText(String(body.deviceModel), 128) : null;
  const screen = body.screen ? redactClientErrorText(String(body.screen), 160) : null;
  const stack = body.stack ? redactClientErrorText(String(body.stack), 4000) : null;
  const context = sanitizeContext(body.context);
  const normalizedMsg = message.replace(/\b\d+\b/g, '#').slice(0, 240);
  const fingerprint = createHash('sha256')
    .update(`${source}|${screen || ''}|${normalizedMsg}`)
    .digest('hex');

  try {
    await db.query(
      `INSERT INTO himoto.management_mobile_client_errors
         (user_id, store_id, platform, app_version, os_version, device_model, screen, source, message, stack, context, fingerprint)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)`,
      [
        user.id,
        user.store_id ?? null,
        platform,
        appVersion,
        osVersion,
        deviceModel,
        screen,
        source,
        message,
        stack,
        JSON.stringify(context),
        fingerprint,
      ],
    );
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  return { recorded: true };
}

export async function readMobileClientErrors(
  user: SessionUser,
  db: Queryable = ownerDatabase,
): Promise<MobileClientErrorList> {
  if (!isAdminAccount(user)) {
    throw new MobileError('Chỉ quản trị viên mới được xem nhật ký lỗi ứng dụng.', 403, 'FORBIDDEN');
  }
  try {
    const [rowsRes, countRes] = await Promise.all([
      db.query(
        `SELECT e.id, e.user_id, u.name AS user_name, e.store_id, e.platform, e.app_version,
                e.os_version, e.device_model, e.screen, e.source, e.message, e.stack,
                e.context, e.fingerprint, e.created_at
         FROM himoto.management_mobile_client_errors e
         LEFT JOIN himoto.users u ON u.id = e.user_id
         ORDER BY e.id DESC
         LIMIT 80`,
      ),
      db.query('SELECT count(*)::int AS n FROM himoto.management_mobile_client_errors'),
    ]);
    const rows: MobileClientErrorRecord[] = rowsRes.rows.map(r => ({
      id: Number(r.id),
      userId: r.user_id == null ? null : Number(r.user_id),
      userName: r.user_name ? String(r.user_name) : null,
      storeId: r.store_id == null ? null : Number(r.store_id),
      platform: String(r.platform) as MobileClientErrorPlatform,
      appVersion: String(r.app_version),
      osVersion: r.os_version ? String(r.os_version) : null,
      deviceModel: r.device_model ? String(r.device_model) : null,
      screen: r.screen ? String(r.screen) : null,
      source: String(r.source) as MobileClientErrorSource,
      message: String(r.message),
      stack: r.stack ? String(r.stack) : null,
      context: r.context && typeof r.context === 'object' && !Array.isArray(r.context)
        ? r.context as Record<string, string | number | boolean | null>
        : {},
      fingerprint: String(r.fingerprint),
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
    const list: MobileClientErrorList = {
      rows,
      total: Number(countRes.rows[0]?.n || rows.length),
      observedAt: new Date().toISOString(),
    };
    if (!isMobileClientErrorList(list)) throw new Error('Invalid client error list');
    return list;
  } catch (error) {
    if (isMissingRelation(error)) {
      return { rows: [], total: 0, observedAt: new Date().toISOString() };
    }
    throw error;
  }
}
