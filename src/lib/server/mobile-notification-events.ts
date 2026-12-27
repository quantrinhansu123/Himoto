import 'server-only';
import { isShiftNotification, type MobilePushEventKind } from '../../../shared/mobile-notifications';
import { after } from 'next/server';
import type { PoolClient } from 'pg';
import { ownerDatabase } from './himoto-database';
import { createAndDispatchNotifications, type InboxNotificationDraft } from './mobile-notification-inbox';
import { REGISTRATION_SHIFTS } from '../../../shared/mobile-shift-registration';
import { dutyAddDays, dutyWeekStart } from '../../../shared/mobile-duty-roster';
import { ACCESS_PERMISSIONS, ADMIN_PERMISSIONS, hasPermission, type PermissionAccount } from '@/lib/management/permissions';
import { canApproveOwnershipContract, isOwnershipApprovalContract } from '@/lib/management/contract-approval';
import { EFFECTIVE_RENTAL_TYPE_SQL, VEHICLE_ORDER_SQL } from './contract-classification';
import { readPaymentContext } from './contract-payments';
import { VEHICLE_TRANSFER_JOIN_SQL } from './vehicle-transfers';

type Queryable = Pick<PoolClient, 'query'>;

function scheduleBackground(kind: MobilePushEventKind, task: () => Promise<unknown>) {
  // Decide before registering an after() task or loading any recipients.
  if (!isShiftNotification(kind)) return;
  try {
    after(() => task().then(() => undefined).catch(() => console.error('Mobile notification event dispatch failed.')));
  } catch {
    // Outside a Next.js request lifecycle (e.g. offline SQL tests), skip detached background queries.
  }
}

function formatDateVi(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : isoDate;
}

function formatMoneyVi(value: number): string {
  return `${Math.round(value).toLocaleString('vi-VN')} ₫`;
}

function shiftLabel(code: string | null | undefined): string {
  if (!code) return 'Đã gỡ ca';
  const found = REGISTRATION_SHIFTS.find(s => s.code === code);
  if (!found) return code;
  if (!found.start || !found.end) return found.name;
  return `${found.name} (${found.start}–${found.end})`;
}

interface ActiveUserRow {
  id: number;
  store_id: number | null;
  role: string | null;
  role_id: number | string | null;
  access_role: string | null;
  store_kind: string | null;
  scope_all: boolean | null;
  permissions: unknown;
}

function toPermissionAccount(row: ActiveUserRow): PermissionAccount & { id: number; store_id: number | null; scope_all: boolean } {
  const isAdmin = row.access_role === 'admin' || (!row.access_role && (String(row.role || '').toLowerCase() === 'admin' || Number(row.role_id) === 1));
  const ownershipManager = row.access_role === 'ownership_manager' || (row.access_role === 'branch_manager' && row.store_kind === 'lease_to_own');
  const accessRole = ownershipManager ? 'ownership_manager' : row.access_role || (isAdmin ? 'admin' : 'staff');
  const permissions = Array.isArray(row.permissions)
    ? row.permissions.map(String)
    : ownershipManager
      ? [...ACCESS_PERMISSIONS]
      : isAdmin
        ? [...ADMIN_PERMISSIONS]
        : [];
  return {
    id: Number(row.id),
    role: row.role,
    role_id: row.role_id,
    store_id: row.store_id == null ? null : Number(row.store_id),
    scope_all: row.scope_all === true || isAdmin,
    access_role: accessRole,
    store_kind: row.store_kind,
    permissions,
  };
}

async function activeUsersInStoreOrGlobal(
  storeId: number | null,
  predicate: (account: ReturnType<typeof toPermissionAccount>) => boolean,
  excludeUserId?: number,
  db: Queryable = ownerDatabase,
): Promise<number[]> {
  if (storeId === null) return [];
  const res = await db.query(
    `SELECT u.id,
            COALESCE(a.store_id, u.store_id) AS store_id,
            u.role,
            u.role_id,
            a.access_role,
            a.scope_all,
            a.permissions,
            own.kind AS store_kind
     FROM himoto.users u
     LEFT JOIN himoto.management_account_access a ON a.user_id = u.id
     LEFT JOIN himoto.stores own ON own.id = COALESCE(a.store_id, u.store_id)
     WHERE COALESCE(u.status, 'active') = 'active'
       AND u.deleted_at IS NULL
       AND (a.user_id IS NULL OR a.enabled = true)
       AND (
         a.scope_all = true
         OR (a.user_id IS NULL AND (lower(COALESCE(u.role, '')) = 'admin' OR u.role_id = 1))
         OR COALESCE(a.store_id, u.store_id) = $1::bigint
       )`,
    [storeId],
  );
  const ids: number[] = [];
  for (const raw of res.rows as ActiveUserRow[]) {
    const acc = toPermissionAccount(raw);
    if (excludeUserId && acc.id === excludeUserId) continue;
    if (predicate(acc)) ids.push(acc.id);
  }
  return [...new Set(ids)];
}

/** 1. Manager/HR saved or modified a weekly shift registration for a staff member. */
export function notifyShiftRegistrationUpdated(params: {
  staffId: number;
  storeId: number;
  workDate: string;
  shiftCode: string | null;
  revision: string;
  actorId: number;
}) {
  scheduleBackground('shift_schedule', async () => {
    const row = (await ownerDatabase.query(
      `SELECT p.user_id, s.store_name
       FROM himoto.staff_profiles p
       LEFT JOIN himoto.stores s ON s.id = $2::bigint
       JOIN himoto.users u ON u.id=p.user_id AND COALESCE(u.status,'active')='active' AND u.deleted_at IS NULL
       LEFT JOIN himoto.management_account_access a ON a.user_id = u.id
       WHERE p.id = $1::bigint AND p.status='active'
         AND (a.user_id IS NULL OR a.enabled = true)
         AND a.access_role IS DISTINCT FROM 'telesale_queue'`,
      [params.staffId, params.storeId],
    )).rows[0];
    const targetUserId = row?.user_id == null ? null : Number(row.user_id);
    if (!targetUserId || targetUserId === params.actorId) return;
    const storeName = String(row.store_name || 'cơ sở');
    const dateVi = formatDateVi(params.workDate);
    const isOff = !params.shiftCode || params.shiftCode === 'O';
    const title = isOff ? `Lịch làm ngày ${dateVi} đã thay đổi` : `Lịch làm mới ngày ${dateVi}`;
    const body = isOff
      ? `Ngày ${dateVi} tại ${storeName}: ${params.shiftCode === 'O' ? 'Nghỉ' : 'Đã gỡ ca làm'}. Bấm để xem lịch tuần.`
      : `Quản lý đã xếp ${shiftLabel(params.shiftCode)} ngày ${dateVi} tại ${storeName}. Bấm để xem lịch tuần.`;
    await createAndDispatchNotifications([{
      userId: targetUserId,
      kind: 'shift_schedule',
      category: 'shift',
      title,
      body,
      dedupeKey: `shift-reg:${params.staffId}:${params.workDate}:r${params.revision}`,
      targetScreen: 'shift_registration',
      targetParams: { date: params.workDate },
      priority: 'high',
    }]);
  });
}

/** 2. Manager/HR created, updated, or removed a duty roster shift for a staff member. */
export function notifyDutyScheduleChanged(params: {
  dutyId: number;
  staffId: number | null;
  storeId: number;
  dutyDate: string;
  shiftName: string;
  startsAt?: string | null;
  endsAt?: string | null;
  action: 'created' | 'updated' | 'deleted';
  revision: string;
  actorId: number;
}) {
  if (!params.staffId) return;
  scheduleBackground('shift_schedule', async () => {
    const row = (await ownerDatabase.query(
      `SELECT p.user_id, s.store_name
       FROM himoto.staff_profiles p
       LEFT JOIN himoto.stores s ON s.id = $2::bigint
       JOIN himoto.users u ON u.id=p.user_id AND COALESCE(u.status,'active')='active' AND u.deleted_at IS NULL
       LEFT JOIN himoto.management_account_access a ON a.user_id = u.id
       WHERE p.id = $1::bigint AND p.status='active'
         AND (a.user_id IS NULL OR a.enabled = true)
         AND a.access_role IS DISTINCT FROM 'telesale_queue'`,
      [params.staffId, params.storeId],
    )).rows[0];
    const targetUserId = row?.user_id == null ? null : Number(row.user_id);
    if (!targetUserId || targetUserId === params.actorId) return;
    const storeName = String(row.store_name || 'cơ sở');
    const dateVi = formatDateVi(params.dutyDate);
    const timePart = formatDutyTimeRange(params.startsAt, params.endsAt);
    const verb = params.action === 'deleted' ? 'đã hủy' : params.action === 'updated' ? 'đã cập nhật' : 'đã phân công';
    await createAndDispatchNotifications([{
      userId: targetUserId,
      kind: 'shift_schedule',
      category: 'shift',
      title: `Lịch trực ${dateVi} · ${params.shiftName}`,
      body: `Quản lý ${verb} ${params.shiftName}${timePart ? ` (${timePart})` : ''} ngày ${dateVi} tại ${storeName}.`,
      dedupeKey: `duty:${params.dutyId}:${params.action}:r${params.revision}`,
      targetScreen: 'duty_roster',
      targetParams: { date: params.dutyDate },
      priority: 'high',
    }]);
  });
}

function formatDutyTimeRange(startsAt?: string | null, endsAt?: string | null): string {
  const fmt = (iso?: string | null) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return '';
    return d.toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hour12: false });
  };
  const a = fmt(startsAt);
  const b = fmt(endsAt);
  return a && b ? `${a}–${b}` : '';
}

/** 3. Vehicle transfer initiated -> notify receiving branch staff immediately. */
export function notifyVehicleTransferCreated(params: {
  vehicleId: number;
  eventId: number;
  toStoreId: number;
  fromStoreId?: number | null;
  actorId: number;
}) {
  scheduleBackground('transfer', async () => {
    const info = (await ownerDatabase.query(
      `SELECT v.license, v.name,
              fs.store_name AS from_store_name,
              ts.store_name AS to_store_name
       FROM himoto.vehicles v
       ${VEHICLE_TRANSFER_JOIN_SQL}
       LEFT JOIN himoto.stores fs ON fs.id = COALESCE($2::bigint, pending_transfer.from_store_id)
       LEFT JOIN himoto.stores ts ON ts.id = $3::bigint
       WHERE v.id = $1::bigint AND v.deleted_at IS NULL AND v.store_id=$3::bigint
         AND pending_transfer.id=$4::bigint AND pending_transfer.to_store_id=$3::bigint AND pending_transfer.receivable=1`,
      [params.vehicleId, params.fromStoreId ?? null, params.toStoreId, params.eventId],
    )).rows[0];
    if (!info) return;
    const plate = String(info.license || info.name || `Xe #${params.vehicleId}`);
    const fromName = String(info.from_store_name || 'Cơ sở gửi');
    const toName = String(info.to_store_name || 'cơ sở nhận');
    const recipients = await activeUsersInStoreOrGlobal(
      params.toStoreId,
      acc => hasPermission(acc, 'vehicles.read') && hasPermission(acc, 'vehicles.receive'),
      params.actorId,
    );
    if (!recipients.length) return;
    await createAndDispatchNotifications(recipients.map(userId => ({
      userId,
      kind: 'transfer',
      category: 'transfer',
      title: `Nhận điều chuyển xe · ${plate}`,
      body: `${fromName} vừa chuyển xe ${plate} sang ${toName}. Bấm để xác nhận nhận xe.`,
      dedupeKey: `transfer:${params.vehicleId}:${params.eventId}`,
      targetScreen: 'transfer',
      targetParams: { id: String(params.vehicleId), eventId: String(params.eventId) },
      priority: 'high',
    })));
  });
}

/** 4. Vehicle returned with unrefunded deposit held -> notify Finance/Admin to process refund. */
export function notifyReturnPendingDepositRefund(params: {
  orderId: number;
  itemId: number;
}) {
  scheduleBackground('deposit_refund', async () => {
    const row = (await ownerDatabase.query(
      `SELECT o.store_id, s.store_name
       FROM himoto.orders o
       JOIN himoto.order_vehicle_details d ON d.order_id=o.id AND d.id=$2 AND d.completed_at IS NOT NULL AND d.deleted_at IS NULL
       LEFT JOIN himoto.stores s ON s.id = o.store_id
       WHERE o.id = $1::bigint AND o.order_status='completed' AND o.deleted_at IS NULL`,
      [params.orderId, params.itemId],
    )).rows[0];
    if (!row) return;
    const context = await readPaymentContext(ownerDatabase, params.orderId, { page: 1, size: 0 });
    if (context.status !== 'completed' || !context.all_returned || context.remaining !== 0 || context.deposit_held <= 0) return;
    const code = context.code;
    const storeId = row.store_id == null ? null : Number(row.store_id);
    const storeName = String(row.store_name || 'Cơ sở');
    const recipients = await activeUsersInStoreOrGlobal(
      storeId,
      acc => hasPermission(acc, 'contracts.read') && hasPermission(acc, 'contracts.return'),
    );
    if (!recipients.length) return;
    await createAndDispatchNotifications(recipients.map(userId => ({
      userId,
      kind: 'deposit_refund',
      category: 'deposit_refund',
      title: `Chờ hoàn cọc · HĐ ${code}`,
      body: `HĐ ${code} (${storeName}) đã trả đủ xe, còn ${formatMoneyVi(context.deposit_held)} tiền cọc cần hoàn.`,
      dedupeKey: `dep-wait:${params.orderId}:${params.itemId}`,
      targetScreen: 'deposit_refund',
      targetParams: { id: String(params.orderId), itemId: String(params.itemId) },
      priority: 'high',
    })));
  });
}

/** 5. Supplemental deposit refund recorded -> notify branch staff. */
export function notifyDepositRefundCompleted(params: {
  orderId: number;
  itemId: number;
  requestId: string;
  code: string;
  amount: number;
  actorId: number;
}) {
  scheduleBackground('deposit_refund', async () => {
    const row = (await ownerDatabase.query(
      `SELECT o.store_id, s.store_name FROM himoto.orders o LEFT JOIN himoto.stores s ON s.id = o.store_id WHERE o.id = $1::bigint`,
      [params.orderId],
    )).rows[0];
    if (!row) return;
    const storeId = row.store_id == null ? null : Number(row.store_id);
    const storeName = String(row.store_name || 'Cơ sở');
    const recipients = await activeUsersInStoreOrGlobal(
      storeId,
      acc => hasPermission(acc, 'contracts.read') && hasPermission(acc, 'contracts.return'),
      params.actorId,
    );
    if (!recipients.length) return;
    await createAndDispatchNotifications(recipients.map(userId => ({
      userId,
      kind: 'deposit_refund',
      category: 'deposit_refund',
      title: `Đã hoàn cọc · HĐ ${params.code}`,
      body: `Đã ghi phiếu hoàn cọc ${formatMoneyVi(params.amount)} cho HĐ ${params.code} (${storeName}).`,
      dedupeKey: `dep-done:${params.orderId}:${params.requestId}`,
      targetScreen: 'deposit_refund',
      targetParams: { id: String(params.orderId), itemId: String(params.itemId) },
      sendPush: false,
    })));
  });
}

/** Keep a completed approval in the creator's inbox. */
export function notifyOwnershipApproved(params: {
  orderId: number;
  code: string;
  storeName: string;
  approverName: string;
  actorId: number;
}) {
  scheduleBackground('approval_result', async () => {
    const row = (await ownerDatabase.query(
      'SELECT store_id, created_by FROM himoto.orders WHERE id = $1::bigint',
      [params.orderId],
    )).rows[0];
    if (!row) return;
    const storeId = row.store_id == null ? null : Number(row.store_id);
    const recipients = await activeUsersInStoreOrGlobal(
      storeId,
      acc => hasPermission(acc, 'contracts.read'),
      params.actorId,
    );
    const creator = row.created_by == null ? null : Number(row.created_by);
    if (!creator || !recipients.includes(creator)) return;
    await createAndDispatchNotifications([{
      userId: creator,
      kind: 'approval_result',
      category: 'contract',
      title: `Đã duyệt HĐ sở hữu · ${params.code}`,
      body: `${params.approverName} đã duyệt hợp đồng ${params.code}${params.storeName ? ` (${params.storeName})` : ''}.`,
      dedupeKey: `approval-done:${params.orderId}`,
      targetScreen: 'contract',
      targetParams: { id: String(params.orderId) },
      sendPush: false,
    }]);
  });
}

/** 7. Ownership contract newly issued and awaiting approval -> notify approvers immediately. */
export function notifyOwnershipApprovalNeededIfPending(params: {
  orderId: number;
  actorId: number;
}) {
  scheduleBackground('approval', async () => {
    const row = (await ownerDatabase.query(
      `SELECT o.id, o.store_id, o.contract_number, o.draft_reference, o.order_status,
              s.kind AS store_kind, s.store_name, ${EFFECTIVE_RENTAL_TYPE_SQL} AS rental_type,
              NULLIF(o.draft_payload #>> '{management_composer,approval,at}', '') AS approved_at
       FROM himoto.orders o
       LEFT JOIN himoto.stores s ON s.id = o.store_id
       WHERE o.id = $1::bigint AND o.deleted_at IS NULL AND ${VEHICLE_ORDER_SQL}
         AND o.order_status IN ('renting','overdue','wait_payment','reserved','pending','deposit_contract')`,
      [params.orderId],
    )).rows[0];
    if (!row || row.approved_at) return;
    if (!isOwnershipApprovalContract(row)) return;
    const code = String(row.contract_number || row.draft_reference || `#${row.id}`);
    const storeId = row.store_id == null ? null : Number(row.store_id);
    const storeName = String(row.store_name || 'Cơ sở');
    const recipients = await activeUsersInStoreOrGlobal(
      storeId,
      acc => hasPermission(acc, 'contracts.read') && canApproveOwnershipContract(acc),
      params.actorId,
    );
    if (!recipients.length) return;
    await createAndDispatchNotifications(recipients.map(userId => ({
      userId,
      kind: 'approval',
      category: 'contract',
      title: `HĐ thuê sở hữu chờ duyệt · ${code}`,
      body: `Hợp đồng ${code} (${storeName}) đang chờ quản lý kiểm tra và duyệt.`,
      dedupeKey: `approval-wait:${params.orderId}`,
      targetScreen: 'contract',
      targetParams: { id: String(params.orderId) },
      priority: 'high',
    })));
  });
}

// ---------- Scheduled Shift & Attendance Reminders (Vietnam UTC+7) ----------

interface VietnamClock {
  date: string;       // YYYY-MM-DD
  dayOfWeek: number;  // 0=Sun, 1=Mon, ..., 4=Thu, 5=Fri, 6=Sat
  minutes: number;    // minutes since 00:00 (0..1439)
}

export function vietnamClock(nowMs = Date.now()): VietnamClock {
  const vn = new Date(nowMs + 7 * 3600_000);
  const date = vn.toISOString().slice(0, 10);
  const dayOfWeek = vn.getUTCDay();
  const minutes = vn.getUTCHours() * 60 + vn.getUTCMinutes();
  return { date, dayOfWeek, minutes };
}

function parseHmMinutes(hm: string | null | undefined): number | null {
  if (!hm) return null;
  const m = /^(\d{2}):(\d{2})$/.exec(hm.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function isoToVnHm(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  const vn = new Date(d.getTime() + 7 * 3600_000);
  return `${String(vn.getUTCHours()).padStart(2, '0')}:${String(vn.getUTCMinutes()).padStart(2, '0')}`;
}

export interface TodayShiftEntry {
  staffId: number;
  userId: number;
  storeId: number;
  storeName: string;
  shiftName: string;
  startHm: string | null;
  endHm: string | null;
  source: 'registration' | 'duty';
}

let lastReminderSweepAt = 0;

/**
 * Runs inside the integration cron worker (safe to invoke frequently — throttled to once per 60s
 * and every notification is deduplicated per user + date + reminder slot via dedupe_key).
 *
 * Confirmed schedule (Asia/Ho_Chi_Minh):
 * - 07:00–07:45: In-app summary for assignments without a start time
 * - 20–40 min before shift start: Pre-shift clock-in reminder
 * - 45–90 min after shift end: Post-shift clock-out reminder (if still open clock-in) & shift report reminder
 * - Thursday 18:00–19:00: Weekly shift registration reminder before Friday auto-lock (for staff with 0 next-week shifts)
 */
export async function dispatchShiftReminders(
  options: { nowMs?: number; db?: Queryable; force?: boolean; send?: typeof import('./mobile-push-fcm').sendMobilePush; pushEnabled?: boolean } = {},
): Promise<{ checked: number; created: number; pushed: number }> {
  const nowMs = options.nowMs ?? Date.now();
  if (!options.force && nowMs - lastReminderSweepAt < 55_000) {
    return { checked: 0, created: 0, pushed: 0 };
  }
  lastReminderSweepAt = nowMs;

  const db = options.db ?? ownerDatabase;
  const clock = vietnamClock(nowMs);
  const drafts: InboxNotificationDraft[] = [];

  // Load today's shifts from both staff_shift_registrations and store_duty_schedules.
  const entries = new Map<string, TodayShiftEntry>();
  try {
    const regRows = (await db.query(
      `SELECT r.staff_id, r.store_id, r.shift_code, p.user_id, s.store_name
       FROM himoto.staff_shift_registrations r
       JOIN himoto.staff_profiles p ON p.id = r.staff_id AND p.status = 'active' AND p.user_id IS NOT NULL
       JOIN himoto.users u ON u.id = p.user_id AND COALESCE(u.status, 'active') = 'active' AND u.deleted_at IS NULL
       LEFT JOIN himoto.management_account_access a ON a.user_id = u.id
       LEFT JOIN himoto.stores s ON s.id = r.store_id
       WHERE r.work_date = $1::date AND r.shift_code IS NOT NULL AND r.shift_code <> 'O'
         AND (a.user_id IS NULL OR a.enabled = true)
         AND a.access_role IS DISTINCT FROM 'telesale_queue'`,
      [clock.date],
    )).rows;
    for (const r of regRows) {
      const def = REGISTRATION_SHIFTS.find(x => x.code === String(r.shift_code));
      if (!def || !def.start || !def.end) continue;
      const key = `${r.staff_id}:${def.start}:${def.end}`;
      entries.set(key, {
        staffId: Number(r.staff_id),
        userId: Number(r.user_id),
        storeId: Number(r.store_id),
        storeName: String(r.store_name || 'Cơ sở'),
        shiftName: def.name,
        startHm: def.start,
        endHm: def.end,
        source: 'registration',
      });
    }
  } catch (error) {
    if ((error as { code?: string })?.code !== '42P01') console.error('Shift registration reminder query failed:', (error as { code?: string })?.code || error);
  }

  try {
    const dutyRows = (await db.query(
      `SELECT d.staff_id, d.store_id, d.shift_name, d.starts_at, d.ends_at, p.user_id, s.store_name
       FROM himoto.store_duty_schedules d
       JOIN himoto.staff_profiles p ON p.id = d.staff_id AND p.status = 'active' AND p.user_id IS NOT NULL
       JOIN himoto.users u ON u.id = p.user_id AND COALESCE(u.status, 'active') = 'active' AND u.deleted_at IS NULL
       LEFT JOIN himoto.management_account_access a ON a.user_id = u.id
       LEFT JOIN himoto.stores s ON s.id = d.store_id
       WHERE d.deleted_at IS NULL AND d.duty_date = $1::date
         AND (a.user_id IS NULL OR a.enabled = true)
         AND a.access_role IS DISTINCT FROM 'telesale_queue'`,
      [clock.date],
    )).rows;
    for (const d of dutyRows) {
      const startHm = isoToVnHm(d.starts_at ? String(d.starts_at) : null);
      const endHm = isoToVnHm(d.ends_at ? String(d.ends_at) : null);
      const key = `${d.staff_id}:${startHm || 'any'}:${endHm || 'any'}`;
      if (!entries.has(key)) {
        entries.set(key, {
          staffId: Number(d.staff_id),
          userId: Number(d.user_id),
          storeId: Number(d.store_id),
          storeName: String(d.store_name || 'Cơ sở'),
          shiftName: String(d.shift_name || 'Ca trực'),
          startHm,
          endHm,
          source: 'duty',
        });
      }
    }
  } catch (error) {
    if ((error as { code?: string })?.code !== '42P01') console.error('Duty schedule reminder query failed:', (error as { code?: string })?.code || error);
  }

  const todayShifts = [...entries.values()];
  const staffIds = [...new Set(todayShifts.map(s => s.staffId))];

  const attendanceByStaff = new Map<number, { storeId: number; clockIn: number; open: boolean }[]>();
  let attendanceLoaded = false;
  if (staffIds.length) {
    try {
      const attRows = (await db.query(
        `SELECT a.staff_id, COALESCE(a.store_id,p.store_id) AS store_id, a.clock_out_at,
           to_char(a.clock_in_at AT TIME ZONE 'Asia/Ho_Chi_Minh','HH24:MI') AS clock_in
         FROM himoto.management_staff_attendance a JOIN himoto.staff_profiles p ON p.id=a.staff_id
         WHERE a.staff_id = ANY($1::bigint[])
           AND (a.clock_in_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = $2::date`,
        [staffIds, clock.date],
      )).rows;
      for (const a of attRows) {
        const sid = Number(a.staff_id);
        const cur = attendanceByStaff.get(sid) || [];
        cur.push({ storeId: Number(a.store_id), clockIn: parseHmMinutes(a.clock_in)!, open: !a.clock_out_at });
        attendanceByStaff.set(sid, cur);
      }
      attendanceLoaded = true;
    } catch {
      // Optional table.
    }
  }

  // Shift reports already submitted today per store.
  const storesWithEndReport = new Set<number>();
  let endReportsLoaded = false;
  if (todayShifts.length) {
    try {
      const repRows = (await db.query(
        `SELECT DISTINCT store_id
         FROM himoto.management_shift_reports
         WHERE report_date = $1::date AND status = 'submitted'
           AND COALESCE(payload->>'report_type', 'end_shift') = 'end_shift'`,
        [clock.date],
      )).rows;
      for (const r of repRows) storesWithEndReport.add(Number(r.store_id));
      endReportsLoaded = true;
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code !== '42P01') console.error('End-of-shift report lookup failed:', code || 'UNKNOWN');
    }
  }

  // A. 07:00–07:45 VN -> in-app daily work schedule summary for all staff with shifts today.
  if (clock.minutes >= 7 * 60 && clock.minutes <= 7 * 60 + 45 && todayShifts.length) {
    const byStaff = new Map<number, TodayShiftEntry[]>();
    for (const s of todayShifts) {
      const list = byStaff.get(s.staffId) || [];
      list.push(s);
      byStaff.set(s.staffId, list);
    }
    for (const [staffId, list] of byStaff) {
      const first = list[0];
      const summary = list
        .map(s => (s.startHm && s.endHm ? `${s.shiftName} (${s.startHm}–${s.endHm})` : s.shiftName))
        .join(', ');
      drafts.push({
        userId: first.userId,
        kind: 'shift_reminder',
        category: 'shift',
        title: `Lịch làm việc hôm nay (${formatDateVi(clock.date)})`,
        body: `Hôm nay bạn có ${summary} tại ${first.storeName}. Nhớ chấm công đúng giờ nhé!`,
        dedupeKey: `shift-daily:${clock.date}:${staffId}`,
        targetScreen: 'attendance',
        targetParams: {},
        sendPush: false,
      });
    }
  }

  const notifiedOpenPunches = new Set<string>();
  for (const s of todayShifts) {
    const startMin = parseHmMinutes(s.startHm);
    const endMin = parseHmMinutes(s.endHm);
    const attendance = (attendanceByStaff.get(s.staffId) || []).filter(punch => punch.storeId === s.storeId);
    if (attendanceLoaded && startMin !== null) {
      const diffBefore = startMin - clock.minutes;
      if (diffBefore >= 20 && diffBefore <= 40 && !attendance.some(punch => punch.open)) {
        drafts.push({
          userId: s.userId,
          kind: 'shift_reminder',
          category: 'shift',
          title: `Sắp vào ca ${s.startHm} · ${s.storeName}`,
          body: `Còn khoảng ${diffBefore} phút tới ${s.shiftName} (${s.startHm}–${s.endHm}) tại ${s.storeName}. Bấm để mở màn chấm công.`,
          dedupeKey: `shift-pre:${clock.date}:${s.staffId}:${s.startHm}`,
          targetScreen: 'attendance',
          targetParams: {},
          priority: 'high',
          ttlSeconds: diffBefore * 60,
        });
      }
    }

    // C. 45 minutes after shift end (45..90 min window) -> remind clock-out if still open, or end-shift report if missing.
    if (attendanceLoaded && endMin !== null) {
      const diffAfter = clock.minutes - endMin;
      if (diffAfter >= 45 && diffAfter <= 90) {
        const openPunch = attendance.find(punch => punch.open && punch.clockIn < endMin);
        const punchKey = openPunch ? `shift-out:${clock.date}:${s.staffId}:${s.storeId}:${openPunch.clockIn}` : '';
        if (punchKey && !notifiedOpenPunches.has(punchKey)) {
          notifiedOpenPunches.add(punchKey);
          drafts.push({
            userId: s.userId,
            kind: 'shift_reminder',
            category: 'shift',
            title: `Nhắc chấm công ra ca · ${s.storeName}`,
            body: `Đã quá giờ kết thúc ${s.shiftName} (${s.endHm}) nhưng bạn chưa chấm công ra ca.`,
            dedupeKey: punchKey,
            targetScreen: 'attendance',
            targetParams: {},
            priority: 'high',
          });
        } else if (endReportsLoaded && !openPunch && attendance.some(p => p.clockIn <= endMin) && !storesWithEndReport.has(s.storeId)) {
          const shiftTitle = /^ca\b/i.test(s.shiftName.trim()) ? s.shiftName.trim() : `Ca ${s.shiftName.trim()}`;
          drafts.push({
            userId: s.userId,
            kind: 'shift_reminder',
            category: 'shift',
            title: `Nhắc nộp báo cáo hết ca · ${s.storeName}`,
            body: `${shiftTitle} (${s.endHm}) tại ${s.storeName} đã kết thúc nhưng chưa ghi nhận báo cáo hết ca hôm nay.`,
            dedupeKey: `shift-report:${clock.date}:${s.staffId}:${s.endHm}`,
            targetScreen: 'shift_report',
            targetParams: {},
            priority: 'normal',
            sendPush: false,
          });
        }
      }
    }
  }

  // D. Thursday 18:00–19:00 VN: Remind active staff with 0 registrations for next week before Friday auto-lock.
  if (clock.dayOfWeek === 4 && clock.minutes >= 18 * 60 && clock.minutes <= 19 * 60) {
    const nextWeekStart = dutyAddDays(dutyWeekStart(clock.date), 7);
    const nextWeekEnd = dutyAddDays(nextWeekStart, 6);
    try {
      const unregistered = (await db.query(
        `SELECT p.id AS staff_id, p.user_id
         FROM himoto.staff_profiles p
         JOIN himoto.users u ON u.id = p.user_id AND COALESCE(u.status, 'active') = 'active' AND u.deleted_at IS NULL
         LEFT JOIN himoto.management_account_access a ON a.user_id = u.id
         WHERE p.status = 'active' AND p.user_id IS NOT NULL AND p.store_id IS NOT NULL
           AND (a.user_id IS NULL OR a.enabled = true)
           AND a.access_role IS DISTINCT FROM 'telesale_queue'
           AND NOT EXISTS (
             SELECT 1 FROM himoto.staff_shift_registrations r
             WHERE r.staff_id = p.id
               AND r.work_date BETWEEN $1::date AND $2::date
               AND r.shift_code IS NOT NULL
           )`,
        [nextWeekStart, nextWeekEnd],
      )).rows;
      for (const row of unregistered) {
        drafts.push({
          userId: Number(row.user_id),
          kind: 'shift_reminder',
          category: 'shift',
          title: `Nhắc đăng ký ca tuần ${formatDateVi(nextWeekStart).slice(0, 5)}–${formatDateVi(nextWeekEnd).slice(0, 5)}`,
          body: `Cổng đăng ký ca tuần tới sắp tự động khóa. Hãy đăng ký lịch làm của bạn ngay trên Himoto.`,
          dedupeKey: `shift-reg-window:${nextWeekStart}:${row.staff_id}`,
          targetScreen: 'shift_registration',
          targetParams: { week: nextWeekStart },
          priority: 'normal',
          sendPush: false,
        });
      }
    } catch {
      // Optional table.
    }
  }

  const res = await createAndDispatchNotifications(drafts, {
    db,
    send: options.send,
    pushEnabled: options.pushEnabled,
  });
  return { checked: todayShifts.length, ...res };
}
