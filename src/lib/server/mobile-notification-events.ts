import 'server-only';
import { after } from 'next/server';
import type { PoolClient } from 'pg';
import { ownerDatabase } from './himoto-database';
import { createAndDispatchNotifications, type InboxNotificationDraft } from './mobile-notification-inbox';
import { REGISTRATION_SHIFTS } from '../../../shared/mobile-shift-registration';
import { dutyAddDays, dutyWeekStart } from '../../../shared/mobile-duty-roster';
import { hasPermission, isAdminAccount, type PermissionAccount } from '@/lib/management/permissions';
import { canApproveOwnershipContract, isOwnershipApprovalContract } from '@/lib/management/contract-approval';
import { EFFECTIVE_RENTAL_TYPE_SQL, VEHICLE_ORDER_SQL } from './contract-classification';

type Queryable = Pick<PoolClient, 'query'>;

function scheduleBackground(task: () => Promise<unknown>) {
  const run = () => { void task().catch(() => {}); };
  try {
    after(run);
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
  access_role: string | null;
  scope_all: boolean | null;
  permissions: unknown;
}

function toPermissionAccount(row: ActiveUserRow): PermissionAccount & { id: number; store_id: number | null; scope_all: boolean } {
  return {
    id: Number(row.id),
    store_id: row.store_id == null ? null : Number(row.store_id),
    scope_all: row.scope_all === true,
    access_role: row.access_role || 'staff',
    permissions: Array.isArray(row.permissions) ? row.permissions.map(String) : [],
  };
}

async function activeUsersInStoreOrGlobal(
  storeId: number | null,
  predicate: (account: ReturnType<typeof toPermissionAccount>) => boolean,
  excludeUserId?: number,
  db: Queryable = ownerDatabase,
): Promise<number[]> {
  const res = await db.query(
    `SELECT u.id, u.store_id, u.access_role, u.scope_all, u.permissions
     FROM himoto.users u
     WHERE COALESCE(u.status, 'active') = 'active'
       AND ($1::bigint IS NULL OR u.scope_all = true OR u.store_id = $1::bigint
         OR EXISTS (SELECT 1 FROM himoto.management_user_store_grants g WHERE g.user_id = u.id AND g.store_id = $1::bigint))`,
    [storeId],
  ).catch(async () => db.query(
    `SELECT u.id, u.store_id, u.access_role, u.scope_all, u.permissions
     FROM himoto.users u
     WHERE COALESCE(u.status, 'active') = 'active'
       AND ($1::bigint IS NULL OR u.scope_all = true OR u.store_id = $1::bigint)`,
    [storeId],
  ));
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
  scheduleBackground(async () => {
    const row = (await ownerDatabase.query(
      `SELECT p.user_id, s.store_name
       FROM himoto.staff_profiles p
       LEFT JOIN himoto.stores s ON s.id = $2::bigint
       WHERE p.id = $1::bigint`,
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
  scheduleBackground(async () => {
    const row = (await ownerDatabase.query(
      `SELECT p.user_id, s.store_name
       FROM himoto.staff_profiles p
       LEFT JOIN himoto.stores s ON s.id = $2::bigint
       WHERE p.id = $1::bigint`,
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
  scheduleBackground(async () => {
    const info = (await ownerDatabase.query(
      `SELECT v.license, v.name,
              fs.store_name AS from_store_name,
              ts.store_name AS to_store_name
       FROM himoto.vehicles v
       LEFT JOIN himoto.vehicle_location_events e ON e.id = $4::bigint
       LEFT JOIN himoto.stores fs ON fs.id = COALESCE($2::bigint, e.from_store_id)
       LEFT JOIN himoto.stores ts ON ts.id = $3::bigint
       WHERE v.id = $1::bigint`,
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
  eventKey: string;
  actorId: number;
}) {
  scheduleBackground(async () => {
    const row = (await ownerDatabase.query(
      `SELECT o.id, o.store_id, s.store_name,
              COALESCE(NULLIF(o.contract_number, ''), NULLIF(o.draft_reference, ''), '#' || o.id::text) AS code,
              COALESCE((
                SELECT sum(CASE WHEN t.type='in' AND t.name IN ('order:deposit','order:deposit_additional') THEN t.amount
                                WHEN t.type='out' AND t.name IN ('order:deposit_refund','order:refund_deposit') THEN -t.amount
                                ELSE 0 END)
                FROM himoto.transactions t
                WHERE t.order_id = o.id AND t.status = 'approved'
              ), 0)::numeric AS deposit_held
       FROM himoto.orders o
       LEFT JOIN himoto.stores s ON s.id = o.store_id
       WHERE o.id = $1::bigint AND o.deleted_at IS NULL`,
      [params.orderId],
    )).rows[0];
    if (!row) return;
    const depositHeld = Number(row.deposit_held || 0);
    if (depositHeld <= 0) return;
    const code = String(row.code);
    const storeId = row.store_id == null ? null : Number(row.store_id);
    const storeName = String(row.store_name || 'Cơ sở');
    const recipients = await activeUsersInStoreOrGlobal(
      storeId,
      acc => isAdminAccount(acc) || hasPermission(acc, 'finance.write'),
      params.actorId,
    );
    if (!recipients.length) return;
    await createAndDispatchNotifications(recipients.map(userId => ({
      userId,
      kind: 'deposit_refund',
      category: 'deposit_refund',
      title: `Chờ hoàn cọc · HĐ ${code}`,
      body: `HĐ ${code} (${storeName}) đã trả xe, còn giữ cọc ${formatMoneyVi(depositHeld)} chờ kế toán hoàn.`,
      dedupeKey: `dep-wait:${params.orderId}:${params.eventKey}`,
      targetScreen: 'return_correction',
      targetParams: { id: String(params.orderId) },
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
  scheduleBackground(async () => {
    const row = (await ownerDatabase.query(
      `SELECT o.store_id, s.store_name FROM himoto.orders o LEFT JOIN himoto.stores s ON s.id = o.store_id WHERE o.id = $1::bigint`,
      [params.orderId],
    )).rows[0];
    if (!row) return;
    const storeId = row.store_id == null ? null : Number(row.store_id);
    const storeName = String(row.store_name || 'Cơ sở');
    const recipients = await activeUsersInStoreOrGlobal(
      storeId,
      acc => hasPermission(acc, 'contracts.return') || hasPermission(acc, 'contracts.read'),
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
      priority: 'high',
    })));
  });
}

/** 6. Ownership contract approved -> notify branch staff / creator. */
export function notifyOwnershipApproved(params: {
  orderId: number;
  code: string;
  storeName: string;
  approverName: string;
  actorId: number;
}) {
  scheduleBackground(async () => {
    const row = (await ownerDatabase.query(
      'SELECT store_id, created_by FROM himoto.orders WHERE id = $1::bigint',
      [params.orderId],
    )).rows[0];
    if (!row) return;
    const storeId = row.store_id == null ? null : Number(row.store_id);
    const recipients = await activeUsersInStoreOrGlobal(
      storeId,
      acc => hasPermission(acc, 'contracts.draft') || hasPermission(acc, 'contracts.finalize') || hasPermission(acc, 'contracts.read'),
      params.actorId,
    );
    const creator = row.created_by == null ? null : Number(row.created_by);
    if (creator && creator !== params.actorId && !recipients.includes(creator)) recipients.push(creator);
    if (!recipients.length) return;
    await createAndDispatchNotifications(recipients.map(userId => ({
      userId,
      kind: 'approval_result',
      category: 'contract',
      title: `Đã duyệt HĐ sở hữu · ${params.code}`,
      body: `${params.approverName} đã duyệt hợp đồng ${params.code}${params.storeName ? ` (${params.storeName})` : ''}.`,
      dedupeKey: `approval-done:${params.orderId}`,
      targetScreen: 'contract',
      targetParams: { id: String(params.orderId) },
      priority: 'high',
    })));
  });
}

/** 7. Ownership contract newly issued and awaiting approval -> notify approvers immediately. */
export function notifyOwnershipApprovalNeededIfPending(params: {
  orderId: number;
  actorId: number;
}) {
  scheduleBackground(async () => {
    const row = (await ownerDatabase.query(
      `SELECT o.id, o.store_id, o.contract_number, o.draft_reference, o.order_status,
              s.kind AS store_kind, s.store_name, ${EFFECTIVE_RENTAL_TYPE_SQL} AS rental_type,
              NULLIF(o.draft_payload #>> '{management_composer,approval,at}', '') AS approved_at
       FROM himoto.orders o
       LEFT JOIN himoto.stores s ON s.id = o.store_id
       WHERE o.id = $1::bigint AND o.deleted_at IS NULL AND ${VEHICLE_ORDER_SQL}`,
      [params.orderId],
    )).rows[0];
    if (!row || row.approved_at || ['draft', 'cancelled'].includes(String(row.order_status))) return;
    if (!isOwnershipApprovalContract(row)) return;
    const code = String(row.contract_number || row.draft_reference || `#${row.id}`);
    const storeId = row.store_id == null ? null : Number(row.store_id);
    const storeName = String(row.store_name || 'Cơ sở');
    const recipients = await activeUsersInStoreOrGlobal(
      storeId,
      acc => canApproveOwnershipContract(acc),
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
 * - 07:00–07:45: Daily shift summary for staff working today
 * - 20–40 min before shift start: Pre-shift clock-in reminder (if not yet clocked in today)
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
       JOIN himoto.users u ON u.id = p.user_id AND COALESCE(u.status, 'active') = 'active'
       LEFT JOIN himoto.stores s ON s.id = r.store_id
       WHERE r.work_date = $1::date AND r.shift_code IS NOT NULL AND r.shift_code <> 'O'`,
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
  } catch {
    // Table may not exist in minimal test DBs.
  }

  try {
    const dutyRows = (await db.query(
      `SELECT d.staff_id, d.store_id, d.shift_name, d.starts_at, d.ends_at, p.user_id, s.store_name
       FROM himoto.store_duty_schedules d
       JOIN himoto.staff_profiles p ON p.id = d.staff_id AND p.status = 'active' AND p.user_id IS NOT NULL
       JOIN himoto.users u ON u.id = p.user_id AND COALESCE(u.status, 'active') = 'active'
       LEFT JOIN himoto.stores s ON s.id = d.store_id
       WHERE d.deleted_at IS NULL AND d.duty_date = $1::date`,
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
  } catch {
    // Table may not exist in minimal test DBs.
  }

  const todayShifts = [...entries.values()];
  const staffIds = [...new Set(todayShifts.map(s => s.staffId))];

  // Attendance status for today's working staff.
  const attendanceByStaff = new Map<number, { hasAny: boolean; hasOpen: boolean }>();
  if (staffIds.length) {
    try {
      const attRows = (await db.query(
        `SELECT staff_id, clock_out_at
         FROM himoto.management_staff_attendance
         WHERE staff_id = ANY($1::bigint[])
           AND (clock_in_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = $2::date`,
        [staffIds, clock.date],
      )).rows;
      for (const a of attRows) {
        const sid = Number(a.staff_id);
        const cur = attendanceByStaff.get(sid) || { hasAny: false, hasOpen: false };
        cur.hasAny = true;
        if (!a.clock_out_at) cur.hasOpen = true;
        attendanceByStaff.set(sid, cur);
      }
    } catch {
      // Optional table.
    }
  }

  // Shift reports already submitted today per store.
  const storesWithEndReport = new Set<number>();
  if (todayShifts.length) {
    try {
      const repRows = (await db.query(
        `SELECT DISTINCT store_id
         FROM himoto.management_shift_reports
         WHERE report_date = $1::date AND COALESCE(report_type, 'end_shift') = 'end_shift'`,
        [clock.date],
      )).rows;
      for (const r of repRows) storesWithEndReport.add(Number(r.store_id));
    } catch {
      // Optional table.
    }
  }

  // A. 07:00–07:45 VN: Daily shift reminder (group per staffId if multiple slots).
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
        priority: 'high',
      });
    }
  }

  // B. 20–40 minutes before shift start, if the employee has not clocked in today.
  for (const s of todayShifts) {
    const startMin = parseHmMinutes(s.startHm);
    if (startMin !== null) {
      const diffBefore = startMin - clock.minutes;
      const att = attendanceByStaff.get(s.staffId);
      if (diffBefore >= 20 && diffBefore <= 40 && !att?.hasAny) {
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
        });
      }
    }

    // C. 45 minutes after shift end (45..90 min window) -> remind clock-out if still open, or end-shift report if missing.
    const endMin = parseHmMinutes(s.endHm);
    if (endMin !== null) {
      const diffAfter = clock.minutes - endMin;
      if (diffAfter >= 45 && diffAfter <= 90) {
        const att = attendanceByStaff.get(s.staffId);
        if (att?.hasOpen) {
          drafts.push({
            userId: s.userId,
            kind: 'shift_reminder',
            category: 'shift',
            title: `Nhắc chấm công ra ca · ${s.storeName}`,
            body: `Đã quá giờ kết thúc ${s.shiftName} (${s.endHm}) nhưng bạn chưa chấm công ra ca.`,
            dedupeKey: `shift-out:${clock.date}:${s.staffId}:${s.endHm}`,
            targetScreen: 'attendance',
            targetParams: {},
            priority: 'high',
          });
        } else if (att?.hasAny && !storesWithEndReport.has(s.storeId)) {
          drafts.push({
            userId: s.userId,
            kind: 'shift_reminder',
            category: 'shift',
            title: `Nhắc nộp báo cáo hết ca · ${s.storeName}`,
            body: `Ca ${s.shiftName} (${s.endHm}) tại ${s.storeName} đã kết thúc nhưng chưa ghi nhận báo cáo hết ca hôm nay.`,
            dedupeKey: `shift-report:${clock.date}:${s.staffId}:${s.endHm}`,
            targetScreen: 'shift_report',
            targetParams: {},
            priority: 'normal',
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
         JOIN himoto.users u ON u.id = p.user_id AND COALESCE(u.status, 'active') = 'active'
         WHERE p.status = 'active' AND p.user_id IS NOT NULL AND p.store_id IS NOT NULL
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
