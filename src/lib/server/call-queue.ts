import 'server-only';
import type { PoolClient } from 'pg';
import {
  canManageCallQueue,
  canWorkCallQueue,
  canWorkDueCallQueue,
  isRestrictedCallRole,
  hasPermission,
} from '@/lib/management/permissions';
import { CONTACT_STATUSES, HANDLING_STATUSES } from '../../../shared/collection-report';
import {
  DUE_CALL_OUTCOMES,
  WINBACK_OUTCOMES,
  WINBACK_RENTAL_TYPES,
  maskPhoneNumber,
  normalizeDialPhone,
  type CallAssignmentStatus,
  type CallAuditAlert,
  type CallCampaignSummary,
  type CallDialResult,
  type CallManagerDashboard,
  type CallQueueItem,
  type CallQueueTab,
  type CallQueueWorkspace,
  type CallRecentLog,
  type CallSaveInput,
  type CallSaveResult,
  type CallStaffOption,
  type CallStaffPerformance,
  type DueHandlingStatus,
  type WinbackPreviewResult,
  type WinbackRentalType,
} from '../../../shared/call-queue';
import { EFFECTIVE_RENTAL_TYPE_SQL, VEHICLE_ORDER_SQL } from './contract-classification';
import { CONTRACT_CUSTOMER_NAME_SQL, CONTRACT_CUSTOMER_PHONE_SQL } from './contract-customer-read';
import { writeCollectionFollowup, readCollectionFollowups } from './collection-followups';
import { readCollectionReport } from './collection-report';
import { readManagementTable } from './management-table';
import { dataAccess } from './access-context';
import { ownerDatabase } from './himoto-database';
import type { SessionUser } from './management-session';
import { ensureCallQueueSchema } from './call-queue-schema';

export class CallQueueError extends Error {
  constructor(message: string, public status = 400, public code = 'CALL_QUEUE_ERROR') {
    super(message);
  }
}

export const DIAL_BURST_LIMIT_10M = 15;
export const DIAL_UNLOGGED_LIMIT_30M = 8;
const DUE_SOFT_LOCK_MINUTES = 20;
const QUEUE_PAGE_LIMIT = 30;

function isoOrNull(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  const text = String(value).trim();
  if (!text) return null;
  const parsed = new Date(text);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : text;
}

function canCrossStoreCallRead(user: SessionUser) {
  return !isRestrictedCallRole(user) && (user.scope_all === true || user.scope_all_read === true || user.scope_all_contracts_read === true);
}

function canCrossStoreCallManage(user: SessionUser) {
  return !isRestrictedCallRole(user) && user.scope_all === true;
}

function resolveStoreParam(user: SessionUser, rawStore?: string | null, forManage = false): string {
  const allowAll = forManage ? canCrossStoreCallManage(user) : canCrossStoreCallRead(user);
  const trimmed = String(rawStore || '').trim();
  if (!trimmed || trimmed === 'all') {
    if (allowAll) return 'all';
    if (user.store_id) return String(user.store_id);
    return 'all';
  }
  if (!/^[1-9]\d{0,14}$/.test(trimmed)) throw new CallQueueError('Cơ sở không hợp lệ.', 400);
  if (!allowAll && user.store_id && Number(trimmed) !== Number(user.store_id)) {
    throw new CallQueueError('Cơ sở nằm ngoài phạm vi được phân công.', 403, 'FORBIDDEN');
  }
  return trimmed;
}

function rentalTypeLabel(rawType: string | null | undefined): string {
  const value = String(rawType || '').toLowerCase();
  if (value === 'ownership') return 'Thuê sở hữu';
  if (value === 'battery') return 'Thuê pin';
  return 'Thuê truyền thống';
}

function vietnamStamp(date = new Date()): string {
  const vn = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const dd = String(vn.getUTCDate()).padStart(2, '0');
  const mm = String(vn.getUTCMonth() + 1).padStart(2, '0');
  const hh = String(vn.getUTCHours()).padStart(2, '0');
  const mi = String(vn.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${mi}`;
}

function vietnamTodayStartIso(now = new Date()): string {
  const vn = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const yyyy = vn.getUTCFullYear();
  const mm = String(vn.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(vn.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T00:00:00+07:00`;
}

function assertWorkAccess(user: SessionUser) {
  if (!canWorkCallQueue(user)) {
    throw new CallQueueError('Tài khoản chưa được cấp quyền gọi khách hàng.', 403, 'FORBIDDEN');
  }
}

function assertManageAccess(user: SessionUser) {
  if (!canManageCallQueue(user)) {
    throw new CallQueueError('Tài khoản chưa có quyền quản lý danh sách gọi.', 403, 'FORBIDDEN');
  }
}

function parseOptionalIsoDateTime(raw: unknown, label: string): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const text = String(raw).trim();
  const parsed = new Date(text);
  if (!Number.isFinite(parsed.getTime())) throw new CallQueueError(`${label} không hợp lệ.`);
  return parsed.toISOString();
}

function parseOptionalDate(raw: unknown, label: string): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const text = String(raw).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new CallQueueError(`${label} phải theo định dạng YYYY-MM-DD.`);
  return text;
}

/** Merge overdue/collection contracts + installment due contracts + traditional rentals expiring within 2 days. */
async function loadDueCandidateOrders(db: Pick<PoolClient, 'query'>, store: string) {
  const [collectionReport, dueTable, soonExpiring] = await dataAccess.exit(() => Promise.all([
    readCollectionReport(db, store),
    readManagementTable(db, 'contracts', new URLSearchParams({ scope: 'due', all: '1', store })),
    db.query(
      `SELECT o.id, COALESCE(NULLIF(o.contract_number,''), o.draft_reference, '#'||o.id::text) AS code,
        o.customer_id, ${CONTRACT_CUSTOMER_NAME_SQL} AS customer_name,
        ${CONTRACT_CUSTOMER_PHONE_SQL} AS customer_phone,
        o.store_id, s.store_name,
        COALESCE(o.return_at, ov.end_date) AS due_at,
        COALESCE(ov.license, '') AS vehicle_plate,
        GREATEST(0,
          CASE WHEN COALESCE(o.total::text, '') ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN o.total::numeric ELSE 0 END
          - COALESCE((
            SELECT SUM(CASE WHEN COALESCE(t.value::text, '') ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN t.value::numeric ELSE 0 END)
            FROM himoto.transactions t
            WHERE t.order_id = o.id AND t.status = 'approved' AND t.type IN ('in','addon')
              AND (t.name IN ('order:rental_fees','order:payment','order:renewal')
                OR t.name LIKE 'order:rental_fees:%' OR t.name LIKE 'order:payment:%' OR t.name LIKE 'order:renewal:%')
          ), 0)
        ) AS remaining_amount
      FROM himoto.orders o
      LEFT JOIN himoto.customers c ON c.id = o.customer_id
      LEFT JOIN himoto.stores s ON s.id = o.store_id
      LEFT JOIN LATERAL (
        SELECT max(d.return_at) AS end_date,
          string_agg(DISTINCT NULLIF(BTRIM(v.license), ''), ', ') AS license
        FROM himoto.order_vehicle_details d
        LEFT JOIN himoto.vehicles v ON v.id = d.vehicle_id
        WHERE d.order_id = o.id AND d.deleted_at IS NULL AND d.completed_at IS NULL
      ) ov ON true
      WHERE o.deleted_at IS NULL
        AND ${VEHICLE_ORDER_SQL}
        AND o.order_status IN ('renting', 'wait_payment')
        AND ($1 = 'all' OR o.store_id = $1::bigint)
        AND COALESCE(o.return_at, ov.end_date) IS NOT NULL
        AND COALESCE(o.return_at, ov.end_date) <= now() + interval '2 days'
        AND COALESCE(o.return_at, ov.end_date) >= now() - interval '1 day'
      ORDER BY COALESCE(o.return_at, ov.end_date) ASC
      LIMIT 250`,
      [store],
    ),
  ]));

  type Candidate = {
    order_id: number;
    customer_id: number | null;
    contract_code: string;
    customer_name: string;
    phone_raw: string;
    store_id: number;
    store_name: string;
    vehicle_plate: string;
    due_at: string | null;
    overdue_days: number;
    due_amount: number | null;
    late_fee: number | null;
    contact_status: keyof typeof CONTACT_STATUSES;
    handling_status: keyof typeof HANDLING_STATUSES;
    customer_condition: string;
    followup_notes: string;
    followup_revision: number;
    followup_updated_at: string | null;
  };

  const map = new Map<number, Candidate>();

  for (const row of collectionReport.rows) {
    map.set(row.id, {
      order_id: row.id,
      customer_id: null,
      contract_code: row.code,
      customer_name: row.customer,
      phone_raw: row.phone,
      store_id: row.store_id,
      store_name: row.store_name,
      vehicle_plate: row.vehicle,
      due_at: row.due_at || null,
      overdue_days: row.days,
      due_amount: row.amount,
      late_fee: row.late_fee,
      contact_status: row.followup.contact_status,
      handling_status: row.followup.handling_status,
      customer_condition: row.followup.customer_condition || row.customer_status,
      followup_notes: row.followup.notes || '',
      followup_revision: row.followup.revision,
      followup_updated_at: row.followup.updated_at || null,
    });
  }

  for (const row of dueTable.rows) {
    if (map.has(row.id)) continue;
    map.set(row.id, {
      order_id: row.id,
      customer_id: row.customer_id ? Number(row.customer_id) : null,
      contract_code: String(row.code || `#${row.id}`),
      customer_name: String(row.customer_name || ''),
      phone_raw: String(row.customer_phone || ''),
      store_id: Number(row.store_id || 0),
      store_name: String(row.store_name || ''),
      vehicle_plate: String(row.license || ''),
      due_at: String(row.billing_overdue_at || row.billing_next_due_at || row.end_date || '') || null,
      overdue_days: Number(row.overdue_days || 0),
      due_amount: row.billing_due_amount != null ? Number(row.billing_due_amount) : null,
      late_fee: row.overdue_fee_estimate != null ? Number(row.overdue_fee_estimate) : null,
      contact_status: 'uncontacted',
      handling_status: 'branch',
      customer_condition: 'Đến hạn đóng tiền',
      followup_notes: '',
      followup_revision: 0,
      followup_updated_at: null,
    });
  }

  for (const row of soonExpiring.rows) {
    const id = Number(row.id);
    if (map.has(id)) continue;
    map.set(id, {
      order_id: id,
      customer_id: row.customer_id ? Number(row.customer_id) : null,
      contract_code: String(row.code || `#${id}`),
      customer_name: String(row.customer_name || ''),
      phone_raw: String(row.customer_phone || ''),
      store_id: Number(row.store_id || 0),
      store_name: String(row.store_name || ''),
      vehicle_plate: String(row.vehicle_plate || ''),
      due_at: isoOrNull(row.due_at),
      overdue_days: 0,
      due_amount: row.remaining_amount != null ? Number(row.remaining_amount) : null,
      late_fee: null,
      contact_status: 'uncontacted',
      handling_status: 'branch',
      customer_condition: 'Sắp đến hạn gia hạn',
      followup_notes: '',
      followup_revision: 0,
      followup_updated_at: null,
    });
  }

  const orderIds = [...map.keys()];
  if (!orderIds.length) return [];

  // Hydrate missing followups + customer_id + locks in 2 compact queries
  const [followups, orderCustomerIds, lockRows] = await Promise.all([
    readCollectionFollowups(db, orderIds),
    db.query('SELECT id, customer_id FROM himoto.orders WHERE id = ANY($1::bigint[])', [orderIds]),
    db.query(
      `SELECT l.order_id, l.assigned_staff_id, l.locked_by, l.locked_until, l.next_call_at,
        l.last_outcome, l.last_note, l.last_called_by, l.last_called_at, l.attempt_count,
        au.name AS assigned_staff_name, lu.name AS locked_by_name
      FROM himoto.management_call_due_locks l
      LEFT JOIN himoto.users au ON au.id = l.assigned_staff_id
      LEFT JOIN himoto.users lu ON lu.id = l.locked_by
      WHERE l.order_id = ANY($1::bigint[])`,
      [orderIds],
    ),
  ]);

  const followupMap = new Map(followups.map((item) => [item.id, item.followup]));
  const customerIdMap = new Map(orderCustomerIds.rows.map((r) => [Number(r.id), r.customer_id ? Number(r.customer_id) : null]));
  const lockMap = new Map(lockRows.rows.map((r) => [Number(r.order_id), r]));

  return [...map.values()].map((item) => {
    const f = followupMap.get(item.order_id);
    const lock = lockMap.get(item.order_id);
    return {
      ...item,
      customer_id: item.customer_id ?? customerIdMap.get(item.order_id) ?? null,
      contact_status: f?.contact_status ?? item.contact_status,
      handling_status: f?.handling_status ?? item.handling_status,
      customer_condition: f?.customer_condition || item.customer_condition,
      followup_notes: f?.notes || item.followup_notes,
      followup_revision: f?.revision ?? item.followup_revision,
      followup_updated_at: f?.updated_at ?? item.followup_updated_at,
      lock: lock || null,
    };
  });
}

export async function readCallQueueWorkspace(
  user: SessionUser,
  options?: { tab?: string | null; store?: string | null },
): Promise<CallQueueWorkspace> {
  assertWorkAccess(user);
  await ensureCallQueueSchema();

  const canDue = canWorkDueCallQueue(user);
  const available_tabs: CallQueueTab[] = canDue ? ['winback', 'due'] : ['winback'];
  const requestedTab = options?.tab === 'due' || options?.tab === 'winback' ? options.tab : null;
  let tab: CallQueueTab = requestedTab && available_tabs.includes(requestedTab) ? requestedTab : 'winback';

  const todayStart = vietnamTodayStartIso();

  // If user didn't force a tab and has no pending winback assignments while having due access, check winback count first.
  const winbackStatsRow = (
    await ownerDatabase.query(
      `SELECT
        count(*)::int AS assigned,
        count(*) FILTER (WHERE a.queue_status IN ('pending','callback','no_answer'))::int AS pending,
        count(*) FILTER (WHERE a.last_called_at >= $2::timestamptz)::int AS called_today,
        count(*) FILTER (WHERE a.queue_status = 'agreed')::int AS positive,
        count(*) FILTER (WHERE a.queue_status = 'callback' AND a.next_call_at IS NOT NULL AND a.next_call_at <= now())::int AS callback_due
      FROM himoto.management_call_assignments a
      JOIN himoto.management_call_campaigns cp ON cp.id = a.campaign_id
      WHERE a.assigned_staff_id = $1 AND cp.status = 'active'`,
      [user.id, todayStart],
    )
  ).rows[0];

  if (!requestedTab && canDue && Number(winbackStatsRow?.pending || 0) === 0) {
    tab = 'due';
  }

  if (tab === 'winback') {
    const rows = (
      await ownerDatabase.query(
        `SELECT a.id, a.campaign_id, cp.name AS campaign_name, a.customer_id, a.order_id,
          a.store_id, COALESCE(s.store_name, a.customer_snapshot->>'store_name', '') AS store_name,
          a.queue_status, a.last_outcome, a.last_note, a.next_call_at, a.attempt_count,
          a.last_called_at, a.customer_snapshot,
          COALESCE(NULLIF(BTRIM(c.name), ''), a.customer_snapshot->>'customer_name', 'Khách hàng #' || a.customer_id::text) AS customer_name,
          COALESCE(c.phone, '') AS raw_phone
        FROM himoto.management_call_assignments a
        JOIN himoto.management_call_campaigns cp ON cp.id = a.campaign_id
        LEFT JOIN himoto.customers c ON c.id = a.customer_id
        LEFT JOIN himoto.stores s ON s.id = COALESCE(a.store_id, c.store_id)
        WHERE a.assigned_staff_id = $1
          AND cp.status = 'active'
          AND a.queue_status IN ('pending', 'callback', 'no_answer')
        ORDER BY
          CASE
            WHEN a.queue_status = 'callback' AND a.next_call_at IS NOT NULL AND a.next_call_at <= now() THEN 0
            WHEN a.queue_status = 'pending' THEN 1
            WHEN a.queue_status = 'no_answer' AND (a.last_called_at IS NULL OR a.last_called_at <= now() - interval '2 hours') THEN 2
            WHEN a.queue_status = 'callback' THEN 3
            ELSE 4
          END ASC,
          a.next_call_at ASC NULLS LAST,
          a.id ASC
        LIMIT $2`,
        [user.id, QUEUE_PAGE_LIMIT],
      )
    ).rows;

    const queue: CallQueueItem[] = rows.map((r) => {
      const snap = (r.customer_snapshot && typeof r.customer_snapshot === 'object' ? r.customer_snapshot : {}) as Record<string, unknown>;
      return {
        id: Number(r.id),
        target_kind: 'winback',
        customer_id: Number(r.customer_id),
        order_id: r.order_id ? Number(r.order_id) : null,
        campaign_id: Number(r.campaign_id),
        campaign_name: String(r.campaign_name || ''),
        customer_name: String(r.customer_name || ''),
        phone_masked: maskPhoneNumber(String(r.raw_phone || '')),
        store_id: r.store_id ? Number(r.store_id) : null,
        store_name: String(r.store_name || ''),
        queue_status: String(r.queue_status || 'pending') as CallAssignmentStatus,
        attempt_count: Number(r.attempt_count || 0),
        last_outcome: String(r.last_outcome || ''),
        last_note: String(r.last_note || ''),
        next_call_at: isoOrNull(r.next_call_at),
        last_called_at: isoOrNull(r.last_called_at),
        rental_type_label: String(snap.rental_type_label || 'Thuê truyền thống'),
        last_rental_at: isoOrNull(snap.last_rental_at),
        contract_code: String(snap.contract_code || ''),
        vehicle_plate: '',
        due_at: null,
        overdue_days: 0,
        due_amount: null,
        late_fee: null,
        contact_status: 'uncontacted',
        handling_status: 'branch',
        customer_condition: '',
        followup_revision: 0,
        assigned_staff_name: user.name,
        locked_by_other: false,
        locked_by_name: '',
      };
    });

    return {
      tab: 'winback',
      available_tabs,
      can_manage: canManageCallQueue(user),
      restricted_role: isRestrictedCallRole(user),
      stats: {
        assigned: Number(winbackStatsRow?.assigned || 0),
        pending: Number(winbackStatsRow?.pending || 0),
        called_today: Number(winbackStatsRow?.called_today || 0),
        positive: Number(winbackStatsRow?.positive || 0),
        callback_due: Number(winbackStatsRow?.callback_due || 0),
      },
      current: queue[0] ?? null,
      queue,
      total_in_queue: Number(winbackStatsRow?.pending || 0),
      read_at: new Date().toISOString(),
    };
  }

  // Due / Overdue tab
  const store = resolveStoreParam(user, options?.store, false);
  const candidates = await loadDueCandidateOrders(ownerDatabase, store);
  const nowMs = Date.now();
  const todayStartMs = Date.parse(todayStart);

  // Filter out resolved items or items specifically assigned to someone else
  const visible = candidates.filter((item) => {
    if (item.handling_status === 'resolved') return false;
    const assignedId = item.lock?.assigned_staff_id ? Number(item.lock.assigned_staff_id) : null;
    if (assignedId && assignedId !== user.id && !canManageCallQueue(user)) return false;
    return true;
  });

  const mapped: CallQueueItem[] = visible.map((item) => {
    const lock = item.lock;
    const lockedUntilMs = lock?.locked_until ? Date.parse(String(lock.locked_until)) : 0;
    const lockedById = lock?.locked_by ? Number(lock.locked_by) : null;
    const lockedByOther = Boolean(lockedById && lockedById !== user.id && lockedUntilMs > nowMs);
    const nextCallIso = isoOrNull(lock?.next_call_at);
    const lastCalledIso = isoOrNull(lock?.last_called_at) ?? item.followup_updated_at;
    const queueStatus: CallAssignmentStatus =
      nextCallIso ? 'callback'
        : item.contact_status === 'promised' ? 'agreed'
          : item.contact_status === 'unreachable' ? 'no_answer'
            : item.contact_status === 'contacted' ? 'completed'
              : 'pending';
    return {
      id: item.order_id,
      target_kind: 'due',
      customer_id: item.customer_id,
      order_id: item.order_id,
      campaign_id: null,
      campaign_name: item.overdue_days > 0 ? `Quá hạn ${item.overdue_days} ngày` : 'Sắp đến hạn',
      customer_name: item.customer_name,
      phone_masked: maskPhoneNumber(item.phone_raw),
      store_id: item.store_id,
      store_name: item.store_name,
      queue_status: queueStatus,
      attempt_count: Number(lock?.attempt_count || 0),
      last_outcome: String(lock?.last_outcome || item.contact_status || ''),
      last_note: String(lock?.last_note || item.followup_notes || ''),
      next_call_at: nextCallIso,
      last_called_at: lastCalledIso,
      rental_type_label: item.overdue_days > 0 ? `Quá hạn ${item.overdue_days} ngày` : 'Đến hạn gia hạn',
      last_rental_at: null,
      contract_code: item.contract_code,
      vehicle_plate: item.vehicle_plate,
      due_at: item.due_at,
      overdue_days: item.overdue_days,
      due_amount: item.due_amount,
      late_fee: item.late_fee,
      contact_status: item.contact_status,
      handling_status: item.handling_status,
      customer_condition: item.customer_condition,
      followup_revision: item.followup_revision,
      assigned_staff_name: String(lock?.assigned_staff_name || ''),
      locked_by_other: lockedByOther,
      locked_by_name: lockedByOther ? String(lock?.locked_by_name || 'Nhân viên khác') : '',
    };
  });

  // Sort: due callbacks first, then unlocked items not called today by overdue_days DESC, then locked/called today last
  mapped.sort((a, b) => {
    const rank = (x: CallQueueItem) => {
      if (x.locked_by_other) return 5;
      const nextMs = x.next_call_at ? Date.parse(x.next_call_at) : 0;
      if (nextMs > 0 && nextMs <= nowMs) return 0;
      const calledToday = x.last_called_at ? Date.parse(x.last_called_at) >= todayStartMs : false;
      if (!calledToday && x.contact_status === 'uncontacted') return 1;
      if (!calledToday) return 2;
      if (nextMs > nowMs) return 3;
      return 4;
    };
    return rank(a) - rank(b) || b.overdue_days - a.overdue_days || a.id - b.id;
  });

  const calledTodayCount = (
    await ownerDatabase.query(
      `SELECT count(*)::int AS cnt FROM himoto.management_call_logs
       WHERE target_kind = 'due' AND staff_id = $1 AND dialed_at >= $2::timestamptz AND outcome_status <> ''`,
      [user.id, todayStart],
    )
  ).rows[0]?.cnt;

  const actionable = mapped.filter((item) => !item.locked_by_other);
  const pendingCount = mapped.filter((item) => {
    const calledToday = item.last_called_at ? Date.parse(item.last_called_at) >= todayStartMs : false;
    return !calledToday && item.contact_status !== 'promised';
  }).length;
  const positiveCount = mapped.filter((item) => item.contact_status === 'promised').length;
  const callbackDueCount = mapped.filter((item) => item.next_call_at && Date.parse(item.next_call_at) <= nowMs).length;

  return {
    tab: 'due',
    available_tabs,
    can_manage: canManageCallQueue(user),
    restricted_role: isRestrictedCallRole(user),
    stats: {
      assigned: mapped.length,
      pending: pendingCount,
      called_today: Number(calledTodayCount || 0),
      positive: positiveCount,
      callback_due: callbackDueCount,
    },
    current: actionable[0] ?? mapped[0] ?? null,
    queue: mapped.slice(0, QUEUE_PAGE_LIMIT),
    total_in_queue: mapped.length,
    read_at: new Date().toISOString(),
  };
}

/** Controlled dial with anti-scraping burst rate limit, unlogged-dial guard, due soft-lock & audit log. */
export async function dialCallTarget(
  user: SessionUser,
  input: { target_kind: CallQueueTab; target_id: number; device_info?: string },
): Promise<CallDialResult> {
  assertWorkAccess(user);
  await ensureCallQueueSchema();

  const kind = input.target_kind;
  const targetId = Number(input.target_id);
  if ((kind !== 'winback' && kind !== 'due') || !Number.isSafeInteger(targetId) || targetId < 1) {
    throw new CallQueueError('Thông tin cuộc gọi không hợp lệ.', 400);
  }
  if (kind === 'due' && !canWorkDueCallQueue(user)) {
    throw new CallQueueError('Tài khoản không có quyền gọi hợp đồng đến hạn.', 403, 'FORBIDDEN');
  }

  const client = await ownerDatabase.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`call-dial-staff:${user.id}`]);

    // DB-backed anti-scraping limits (consistent across serverless instances)
    const rateRow = (
      await client.query(
        `SELECT
          count(*) FILTER (WHERE dialed_at >= now() - interval '10 minutes')::int AS dials_10m,
          count(*) FILTER (WHERE dialed_at >= now() - interval '30 minutes' AND outcome_status = '')::int AS unlogged_30m
        FROM himoto.management_call_logs
        WHERE staff_id = $1 AND dialed_at >= now() - interval '30 minutes'`,
        [user.id],
      )
    ).rows[0];

    const dials10m = Number(rateRow?.dials_10m || 0);
    const unlogged30m = Number(rateRow?.unlogged_30m || 0);

    if (dials10m >= DIAL_BURST_LIMIT_10M) {
      throw new CallQueueError(
        `Bạn đã mở ${dials10m} số trong 10 phút gần nhất. Vui lòng đợi vài phút rồi tiếp tục để bảo vệ dữ liệu.`,
        429,
        'DIAL_RATE_LIMITED',
      );
    }
    if (unlogged30m >= DIAL_UNLOGGED_LIMIT_30M) {
      throw new CallQueueError(
        `Bạn còn ${unlogged30m} cuộc gọi gần đây chưa ghi nhận kết quả. Vui lòng lưu kết quả trước khi mở số tiếp theo.`,
        429,
        'UNLOGGED_DIALS_LIMIT',
      );
    }

    let rawPhone = '';
    let customerId: number | null = null;
    let orderId: number | null = null;
    let storeId: number | null = null;
    let assignmentId: number | null = null;

    if (kind === 'winback') {
      const row = (
        await client.query(
          `SELECT a.id, a.assigned_staff_id, a.customer_id, a.order_id, a.store_id, cp.status AS campaign_status,
            COALESCE(c.phone, '') AS phone
          FROM himoto.management_call_assignments a
          JOIN himoto.management_call_campaigns cp ON cp.id = a.campaign_id
          LEFT JOIN himoto.customers c ON c.id = a.customer_id
          WHERE a.id = $1 FOR UPDATE OF a`,
          [targetId],
        )
      ).rows[0];
      if (!row) throw new CallQueueError('Không tìm thấy khách hàng trong danh sách gọi.', 404, 'NOT_FOUND');
      if (Number(row.assigned_staff_id) !== user.id && !canManageCallQueue(user)) {
        throw new CallQueueError('Khách hàng này không được giao cho tài khoản của bạn.', 403, 'FORBIDDEN');
      }
      if (row.campaign_status !== 'active' && !canManageCallQueue(user)) {
        throw new CallQueueError('Đợt gọi này đã tạm dừng hoặc kết thúc.', 409, 'CAMPAIGN_INACTIVE');
      }
      rawPhone = String(row.phone || '');
      customerId = Number(row.customer_id);
      orderId = row.order_id ? Number(row.order_id) : null;
      storeId = row.store_id ? Number(row.store_id) : null;
      assignmentId = Number(row.id);

      await client.query(
        'UPDATE himoto.management_call_assignments SET last_dialed_at = now(), updated_at = now() WHERE id = $1',
        [assignmentId],
      );
    } else {
      const orderRow = (
        await client.query(
          `SELECT o.id, o.customer_id, o.store_id, ${CONTRACT_CUSTOMER_PHONE_SQL} AS phone
          FROM himoto.orders o
          LEFT JOIN himoto.customers c ON c.id = o.customer_id
          WHERE o.id = $1 AND o.deleted_at IS NULL AND ${VEHICLE_ORDER_SQL}`,
          [targetId],
        )
      ).rows[0];
      if (!orderRow) throw new CallQueueError('Không tìm thấy hợp đồng cần gọi.', 404, 'NOT_FOUND');
      if (!canCrossStoreCallRead(user) && user.store_id && Number(orderRow.store_id) !== Number(user.store_id)) {
        throw new CallQueueError('Hợp đồng nằm ngoài cơ sở được phân công.', 403, 'FORBIDDEN');
      }

      // Check soft-lock to avoid duplicate concurrent calling
      const lockRow = (
        await client.query(
          `SELECT l.order_id, l.assigned_staff_id, l.locked_by, l.locked_until, u.name AS locked_by_name
          FROM himoto.management_call_due_locks l
          LEFT JOIN himoto.users u ON u.id = l.locked_by
          WHERE l.order_id = $1 FOR UPDATE OF l`,
          [targetId],
        )
      ).rows[0];
      if (
        lockRow &&
        lockRow.locked_by &&
        Number(lockRow.locked_by) !== user.id &&
        lockRow.locked_until &&
        Date.parse(String(lockRow.locked_until)) > Date.now()
      ) {
        throw new CallQueueError(
          `Hợp đồng này đang được ${lockRow.locked_by_name || 'nhân viên khác'} gọi. Vui lòng chọn khách tiếp theo.`,
          409,
          'DUE_ORDER_LOCKED',
        );
      }

      await client.query(
        `INSERT INTO himoto.management_call_due_locks(order_id, store_id, locked_by, locked_until, updated_at)
        VALUES($1, $2, $3, now() + ($4 || ' minutes')::interval, now())
        ON CONFLICT(order_id) DO UPDATE SET
          store_id = EXCLUDED.store_id,
          locked_by = EXCLUDED.locked_by,
          locked_until = EXCLUDED.locked_until,
          updated_at = now()`,
        [targetId, orderRow.store_id, user.id, String(DUE_SOFT_LOCK_MINUTES)],
      );

      rawPhone = String(orderRow.phone || '');
      customerId = orderRow.customer_id ? Number(orderRow.customer_id) : null;
      orderId = Number(orderRow.id);
      storeId = orderRow.store_id ? Number(orderRow.store_id) : null;
    }

    const dialPhone = normalizeDialPhone(rawPhone);
    if (!dialPhone) {
      throw new CallQueueError('Khách hàng chưa có số điện thoại hợp lệ để gọi.', 409, 'INVALID_PHONE');
    }

    const deviceInfo = String(input.device_info || '').trim().slice(0, 200);
    const log = (
      await client.query(
        `INSERT INTO himoto.management_call_logs(
          target_kind, assignment_id, customer_id, order_id, store_id, staff_id,
          call_mode, disposition, device_info
        ) VALUES($1, $2, $3, $4, $5, $6, 'sim', 'dialed_sim', $7)
        RETURNING id, dialed_at`,
        [kind, assignmentId, customerId, orderId, storeId, user.id, deviceInfo],
      )
    ).rows[0];

    await client.query('COMMIT');

    return {
      dial_id: Number(log.id),
      target_kind: kind,
      target_id: targetId,
      phone: dialPhone,
      phone_masked: maskPhoneNumber(dialPhone),
      dialed_at: isoOrNull(log.dialed_at) || new Date().toISOString(),
      remaining_burst: Math.max(0, DIAL_BURST_LIMIT_10M - (dials10m + 1)),
      call_mode: 'sim',
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function saveCallResult(user: SessionUser, raw: CallSaveInput): Promise<CallSaveResult> {
  assertWorkAccess(user);
  await ensureCallQueueSchema();

  const kind = raw.target_kind;
  const targetId = Number(raw.target_id);
  const outcome = String(raw.outcome_status || '').trim();
  const note = String(raw.note || '').trim().slice(0, 2000);
  const customerCondition = String(raw.customer_condition || '').trim().slice(0, 300);
  const promisedDate = parseOptionalDate(raw.promised_date, 'Ngày hẹn thanh toán');
  const nextCallAt = parseOptionalIsoDateTime(raw.next_call_at, 'Lịch hẹn gọi lại');
  const aiSummary = raw.ai_summary ? String(raw.ai_summary).trim().slice(0, 500) : null;
  const aiSuggestedJson =
    raw.ai_suggested_json && typeof raw.ai_suggested_json === 'object' && !Array.isArray(raw.ai_suggested_json)
      ? raw.ai_suggested_json
      : null;

  if ((kind !== 'winback' && kind !== 'due') || !Number.isSafeInteger(targetId) || targetId < 1) {
    throw new CallQueueError('Thông tin lưu kết quả không hợp lệ.');
  }
  if (kind === 'winback' && !Object.hasOwn(WINBACK_OUTCOMES, outcome)) {
    throw new CallQueueError('Chọn kết quả cuộc gọi chăm khách cũ hợp lệ.');
  }
  if (kind === 'due') {
    if (!canWorkDueCallQueue(user)) throw new CallQueueError('Tài khoản không có quyền lưu kết quả gọi đến hạn.', 403, 'FORBIDDEN');
    if (!Object.hasOwn(DUE_CALL_OUTCOMES, outcome)) throw new CallQueueError('Chọn trạng thái liên hệ hợp lệ.');
  }

  const handlingStatus: DueHandlingStatus =
    raw.handling_status && Object.hasOwn(HANDLING_STATUSES, raw.handling_status)
      ? raw.handling_status
      : 'branch';

  const client = await ownerDatabase.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout='5s'");

    let customerId: number | null = null;
    let orderId: number | null = null;
    let storeId: number | null = null;
    let assignmentId: number | null = null;
    let queueStatus: CallAssignmentStatus = 'completed';
    let followupRevision: number | undefined;

    if (kind === 'winback') {
      const row = (
        await client.query(
          `SELECT id, assigned_staff_id, customer_id, order_id, store_id
          FROM himoto.management_call_assignments WHERE id = $1 FOR UPDATE`,
          [targetId],
        )
      ).rows[0];
      if (!row) throw new CallQueueError('Không tìm thấy khách hàng trong hàng đợi.', 404, 'NOT_FOUND');
      if (Number(row.assigned_staff_id) !== user.id && !canManageCallQueue(user)) {
        throw new CallQueueError('Khách hàng không được giao cho tài khoản của bạn.', 403, 'FORBIDDEN');
      }
      assignmentId = Number(row.id);
      customerId = Number(row.customer_id);
      orderId = row.order_id ? Number(row.order_id) : null;
      storeId = row.store_id ? Number(row.store_id) : null;

      queueStatus = (
        outcome === 'agreed' ? 'agreed'
          : outcome === 'callback' ? 'callback'
            : outcome === 'no_answer' ? 'no_answer'
              : outcome === 'invalid_number' ? 'invalid_number'
                : 'rejected'
      ) as CallAssignmentStatus;

      const resolvedNextCall =
        queueStatus === 'callback'
          ? nextCallAt || new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString()
          : queueStatus === 'no_answer'
            ? nextCallAt
            : null;

      await client.query(
        `UPDATE himoto.management_call_assignments
        SET queue_status = $2,
          last_outcome = $3,
          last_note = $4,
          next_call_at = $5,
          attempt_count = attempt_count + 1,
          last_called_at = now(),
          updated_at = now()
        WHERE id = $1`,
        [assignmentId, queueStatus, outcome, note, resolvedNextCall],
      );
    } else {
      const orderRow = (
        await client.query(
          `SELECT id, customer_id, store_id FROM himoto.orders WHERE id = $1 AND deleted_at IS NULL AND ${VEHICLE_ORDER_SQL} FOR UPDATE`,
          [targetId],
        )
      ).rows[0];
      if (!orderRow) throw new CallQueueError('Không tìm thấy hợp đồng.', 404, 'NOT_FOUND');
      if (!canCrossStoreCallRead(user) && user.store_id && Number(orderRow.store_id) !== Number(user.store_id)) {
        throw new CallQueueError('Hợp đồng ngoài cơ sở được phân công.', 403, 'FORBIDDEN');
      }
      orderId = Number(orderRow.id);
      customerId = orderRow.customer_id ? Number(orderRow.customer_id) : null;
      storeId = Number(orderRow.store_id);

      queueStatus = nextCallAt
        ? 'callback'
        : outcome === 'promised'
          ? 'agreed'
          : outcome === 'unreachable'
            ? 'no_answer'
            : 'completed';

      await client.query(
        `INSERT INTO himoto.management_call_due_locks(
          order_id, store_id, locked_by, locked_until, next_call_at,
          last_outcome, last_note, last_called_by, last_called_at, attempt_count, updated_at
        ) VALUES($1, $2, NULL, NULL, $3, $4, $5, $6, now(), 1, now())
        ON CONFLICT(order_id) DO UPDATE SET
          store_id = EXCLUDED.store_id,
          locked_by = NULL,
          locked_until = NULL,
          next_call_at = EXCLUDED.next_call_at,
          last_outcome = EXCLUDED.last_outcome,
          last_note = EXCLUDED.last_note,
          last_called_by = EXCLUDED.last_called_by,
          last_called_at = now(),
          attempt_count = himoto.management_call_due_locks.attempt_count + 1,
          updated_at = now()`,
        [orderId, storeId, nextCallAt, outcome, note, user.id],
      );

      // Sync seamlessly into himoto.management_collection_followups when user can write followup notes
      const canUpdateFullStatus =
        hasPermission(user, 'contracts.draft') &&
        (user.scope_all === true || Number(user.store_id) === storeId);
      const canAppendNote = hasPermission(user, 'contracts.draft') || canManageCallQueue(user);
      if (canAppendNote) {
        const [{ followup: existing }] = await readCollectionFollowups(client, [orderId]);
        const linePrefix = `[${vietnamStamp()} · ${user.name}] ${DUE_CALL_OUTCOMES[outcome as keyof typeof DUE_CALL_OUTCOMES]}${promisedDate ? ` (hẹn ${promisedDate.split('-').reverse().join('/')})` : ''}`;
        const entryLine = note ? `${linePrefix}: ${note}` : linePrefix;
        const mergedNotes = existing.notes
          ? `${entryLine}\n${existing.notes}`.slice(0, 3000)
          : entryLine.slice(0, 3000);
        const condition =
          customerCondition ||
          existing.customer_condition ||
          (promisedDate ? `Hẹn thanh toán ${promisedDate.split('-').reverse().join('/')}` : '');
        const synced = await writeCollectionFollowup(
          client,
          {
            id: user.id,
            store_id: user.store_id ?? null,
            scope_all: true, // owner transaction; explicit branch check enforced above
            ...(canUpdateFullStatus ? {} : { operation: 'collection_note' }),
          },
          {
            order_id: orderId,
            revision: existing.revision,
            contact_status: canUpdateFullStatus ? (outcome as keyof typeof CONTACT_STATUSES) : existing.contact_status,
            handling_status: canUpdateFullStatus ? handlingStatus : existing.handling_status,
            customer_condition: condition.slice(0, 300),
            notes: mergedNotes,
          },
        );
        followupRevision = synced.revision;
      }
    }

    // Update matching dial log or insert a fresh call log
    let logId: number | null = null;
    const dialId = raw.dial_id && Number.isSafeInteger(Number(raw.dial_id)) ? Number(raw.dial_id) : null;
    if (dialId) {
      const updated = await client.query(
        `UPDATE himoto.management_call_logs
        SET outcome_status = $2,
          promised_date = $3,
          next_call_at = $4,
          staff_note = $5,
          ai_status = CASE WHEN $6::text IS NOT NULL THEN 'done' ELSE ai_status END,
          ai_summary = COALESCE($6, ai_summary),
          ai_suggested_json = COALESCE($7::jsonb, ai_suggested_json),
          updated_at = now()
        WHERE id = $1 AND staff_id = $8 AND target_kind = $9
        RETURNING id`,
        [
          dialId,
          outcome,
          promisedDate,
          nextCallAt,
          note,
          aiSummary,
          aiSuggestedJson ? JSON.stringify(aiSuggestedJson) : null,
          user.id,
          kind,
        ],
      );
      if (updated.rowCount) logId = Number(updated.rows[0].id);
    }

    if (!logId) {
      const inserted = await client.query(
        `INSERT INTO himoto.management_call_logs(
          target_kind, assignment_id, customer_id, order_id, store_id, staff_id,
          call_mode, disposition, outcome_status, promised_date, next_call_at,
          staff_note, ai_status, ai_summary, ai_suggested_json
        ) VALUES($1, $2, $3, $4, $5, $6, 'sim', 'logged_manual', $7, $8, $9, $10, $11, $12, $13::jsonb)
        RETURNING id`,
        [
          kind,
          assignmentId,
          customerId,
          orderId,
          storeId,
          user.id,
          outcome,
          promisedDate,
          nextCallAt,
          note,
          aiSummary ? 'done' : 'skipped',
          aiSummary,
          aiSuggestedJson ? JSON.stringify(aiSuggestedJson) : null,
        ],
      );
      logId = Number(inserted.rows[0].id);
    }

    await client.query('COMMIT');
    return {
      log_id: logId,
      target_kind: kind,
      target_id: targetId,
      queue_status: queueStatus,
      ...(followupRevision !== undefined ? { followup_revision: followupRevision } : {}),
      saved_at: new Date().toISOString(),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export interface WinbackFilterInput {
  store_id?: number | null;
  rental_type?: WinbackRentalType;
  min_days_since_return?: number;
  max_days_since_return?: number | null;
}

function normalizeWinbackFilter(user: SessionUser, raw?: WinbackFilterInput) {
  const rentalType: WinbackRentalType =
    raw?.rental_type && Object.hasOwn(WINBACK_RENTAL_TYPES, raw.rental_type)
      ? raw.rental_type
      : 'traditional';
  const minDays = Number.isFinite(Number(raw?.min_days_since_return))
    ? Math.max(0, Math.min(3650, Math.floor(Number(raw!.min_days_since_return))))
    : 30;
  const maxDays =
    raw?.max_days_since_return != null && String(raw.max_days_since_return) !== ''
      ? Math.max(minDays, Math.min(3650, Math.floor(Number(raw.max_days_since_return))))
      : null;

  let storeId: number | null =
    raw?.store_id != null && Number.isSafeInteger(Number(raw.store_id)) && Number(raw.store_id) > 0
      ? Number(raw.store_id)
      : null;
  if (!canCrossStoreCallManage(user)) {
    if (!user.store_id) throw new CallQueueError('Tài khoản quản lý chưa gắn cơ sở.', 403, 'FORBIDDEN');
    if (storeId && storeId !== Number(user.store_id)) {
      throw new CallQueueError('Chỉ được lọc khách trong cơ sở của bạn.', 403, 'FORBIDDEN');
    }
    storeId = Number(user.store_id);
  }
  return { rentalType, minDays, maxDays, storeId };
}

function winbackCandidatesBaseSql() {
  return `
  WITH latest_orders AS (
    SELECT DISTINCT ON (o.customer_id)
      o.customer_id,
      o.id AS order_id,
      COALESCE(NULLIF(o.contract_number,''), o.draft_reference, '#'||o.id::text) AS contract_code,
      o.store_id AS order_store_id,
      ${EFFECTIVE_RENTAL_TYPE_SQL} AS rental_type,
      COALESCE(o.return_at, ov.end_date, o.updated_at, o.created_at) AS last_rental_at
    FROM himoto.orders o
    LEFT JOIN LATERAL (
      SELECT max(COALESCE(d.completed_at, d.return_at)) AS end_date
      FROM himoto.order_vehicle_details d
      WHERE d.order_id = o.id AND d.deleted_at IS NULL
    ) ov ON true
    WHERE o.deleted_at IS NULL
      AND o.customer_id IS NOT NULL
      AND ${VEHICLE_ORDER_SQL}
      AND o.order_status = 'completed'
    ORDER BY o.customer_id, COALESCE(o.return_at, ov.end_date, o.updated_at, o.created_at) DESC NULLS LAST, o.id DESC
  )
  SELECT
    c.id AS customer_id,
    COALESCE(NULLIF(BTRIM(c.name), ''), 'Khách hàng #' || c.id::text) AS customer_name,
    c.phone AS raw_phone,
    COALESCE(lo.order_store_id, c.store_id) AS store_id,
    COALESCE(s.store_name, '') AS store_name,
    lo.order_id,
    lo.contract_code,
    lo.rental_type,
    lo.last_rental_at
  FROM latest_orders lo
  JOIN himoto.customers c ON c.id = lo.customer_id
  LEFT JOIN himoto.stores s ON s.id = COALESCE(lo.order_store_id, c.store_id)
  WHERE COALESCE(c.status, 1) <> 2
    AND regexp_replace(COALESCE(c.phone, ''), '\\D', '', 'g') ~ '^[0-9]{8,15}$'
    AND NOT EXISTS (
      SELECT 1 FROM himoto.orders ao
      WHERE ao.customer_id = c.id
        AND ao.deleted_at IS NULL
        AND ao.order_status IN ('renting', 'overdue', 'wait_payment', 'bad_debt', 'reserved', 'draft')
    )
    AND NOT EXISTS (
      SELECT 1 FROM himoto.management_call_assignments ma
      WHERE ma.customer_id = c.id
        AND ma.queue_status IN ('pending', 'callback', 'no_answer')
    )
    AND ($1::bigint IS NULL OR COALESCE(lo.order_store_id, c.store_id) = $1)
    AND (
      $2 = 'all'
      OR ($2 = 'ownership' AND lo.rental_type = 'ownership')
      OR ($2 = 'traditional' AND COALESCE(lo.rental_type, '') <> 'ownership')
    )
    AND lo.last_rental_at <= now() - ($3::int || ' days')::interval
    AND ($4::int IS NULL OR lo.last_rental_at >= now() - ($4::int || ' days')::interval)
  `;
}

export async function previewWinbackCandidates(
  user: SessionUser,
  rawFilter?: WinbackFilterInput,
): Promise<WinbackPreviewResult> {
  assertManageAccess(user);
  await ensureCallQueueSchema();
  const filter = normalizeWinbackFilter(user, rawFilter);
  const params = [filter.storeId, filter.rentalType, filter.minDays, filter.maxDays];
  const baseSql = winbackCandidatesBaseSql();

  const [countRes, sampleRes] = await Promise.all([
    ownerDatabase.query(`SELECT count(*)::int AS total FROM (${baseSql}) eligible`, params),
    ownerDatabase.query(`SELECT * FROM (${baseSql}) eligible ORDER BY last_rental_at DESC NULLS LAST LIMIT 12`, params),
  ]);

  return {
    eligible_count: Number(countRes.rows[0]?.total || 0),
    sample: sampleRes.rows.map((r) => ({
      customer_id: Number(r.customer_id),
      customer_name: String(r.customer_name || ''),
      phone_masked: maskPhoneNumber(String(r.raw_phone || '')),
      store_name: String(r.store_name || ''),
      rental_type_label: rentalTypeLabel(String(r.rental_type || '')),
      last_rental_at: isoOrNull(r.last_rental_at),
    })),
  };
}

export async function createWinbackCampaign(
  user: SessionUser,
  input: {
    name: string;
    staff_ids: number[];
    per_staff_limit: number;
    store_id?: number | null;
    rental_type?: WinbackRentalType;
    min_days_since_return?: number;
    max_days_since_return?: number | null;
  },
) {
  assertManageAccess(user);
  await ensureCallQueueSchema();

  const name = String(input.name || '').trim().slice(0, 160);
  if (!name) throw new CallQueueError('Nhập tên đợt gọi chăm khách cũ.');
  const staffIds = [...new Set((input.staff_ids || []).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (!staffIds.length) throw new CallQueueError('Chọn ít nhất 1 nhân viên sale để giao danh sách.');
  const perStaff = Math.max(1, Math.min(500, Math.floor(Number(input.per_staff_limit || 100))));
  const filter = normalizeWinbackFilter(user, input);
  const totalWanted = Math.min(2000, staffIds.length * perStaff);

  const client = await ownerDatabase.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout='8s'");
    await client.query('SELECT pg_advisory_xact_lock(73412, 601209)');

    // Validate selected staff accounts exist and are active within manager scope
    const validStaff = (
      await client.query(
        `SELECT u.id, a.store_id, a.scope_all
        FROM himoto.users u
        LEFT JOIN himoto.management_account_access a ON a.user_id = u.id
        WHERE u.id = ANY($1::bigint[]) AND u.deleted_at IS NULL AND u.status = 'active'`,
        [staffIds],
      )
    ).rows;
    if (validStaff.length !== staffIds.length) {
      throw new CallQueueError('Có tài khoản nhân viên không hợp lệ hoặc đã khóa.');
    }
    if (!canCrossStoreCallManage(user) && user.store_id) {
      const outside = validStaff.some((s) => !s.scope_all && s.store_id != null && Number(s.store_id) !== Number(user.store_id));
      if (outside) throw new CallQueueError('Chỉ được giao danh sách cho nhân viên thuộc cơ sở của bạn.', 403, 'FORBIDDEN');
    }

    const candidates = (
      await client.query(
        `SELECT * FROM (${winbackCandidatesBaseSql()}) eligible ORDER BY last_rental_at DESC NULLS LAST LIMIT $5`,
        [filter.storeId, filter.rentalType, filter.minDays, filter.maxDays, totalWanted],
      )
    ).rows;

    if (!candidates.length) {
      throw new CallQueueError('Không còn khách cũ nào phù hợp bộ lọc (hoặc tất cả đã được chia cho sale khác).', 409, 'NO_CANDIDATES');
    }

    const campaignRow = (
      await client.query(
        `INSERT INTO himoto.management_call_campaigns(kind, name, store_id, filter_json, status, created_by)
        VALUES('winback', $1, $2, $3::jsonb, 'active', $4)
        RETURNING id`,
        [
          name,
          filter.storeId,
          JSON.stringify({
            rental_type: filter.rentalType,
            min_days_since_return: filter.minDays,
            max_days_since_return: filter.maxDays,
          }),
          user.id,
        ],
      )
    ).rows[0];
    const campaignId = Number(campaignRow.id);

    let assignedCount = 0;
    const perStaffCounts = new Map<number, number>(staffIds.map((id) => [id, 0]));

    for (let i = 0; i < candidates.length; i += 1) {
      const staffId = staffIds[i % staffIds.length];
      const c = candidates[i];
      const snapshot = {
        customer_name: String(c.customer_name || ''),
        store_name: String(c.store_name || ''),
        contract_code: String(c.contract_code || ''),
        rental_type_label: rentalTypeLabel(String(c.rental_type || '')),
        last_rental_at: isoOrNull(c.last_rental_at),
      };
      const ins = await client.query(
        `INSERT INTO himoto.management_call_assignments(
          campaign_id, customer_id, order_id, store_id, assigned_staff_id,
          queue_status, customer_snapshot, created_by
        ) VALUES($1, $2, $3, $4, $5, 'pending', $6::jsonb, $7)
        ON CONFLICT DO NOTHING
        RETURNING id`,
        [
          campaignId,
          Number(c.customer_id),
          c.order_id ? Number(c.order_id) : null,
          c.store_id ? Number(c.store_id) : null,
          staffId,
          JSON.stringify(snapshot),
          user.id,
        ],
      );
      if (ins.rowCount) {
        assignedCount += 1;
        perStaffCounts.set(staffId, (perStaffCounts.get(staffId) || 0) + 1);
      }
    }

    await client.query('COMMIT');
    return {
      campaign_id: campaignId,
      assigned_count: assignedCount,
      per_staff: [...perStaffCounts.entries()].map(([staff_id, count]) => ({ staff_id, count })),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function reassignCallAssignments(
  user: SessionUser,
  input: { campaign_id?: number | null; from_staff_id: number; to_staff_id?: number | null; limit?: number },
) {
  assertManageAccess(user);
  await ensureCallQueueSchema();
  const fromId = Number(input.from_staff_id);
  const toId = input.to_staff_id ? Number(input.to_staff_id) : null;
  const campaignId = input.campaign_id ? Number(input.campaign_id) : null;
  const limit = Math.max(1, Math.min(500, Math.floor(Number(input.limit || 200))));
  if (!Number.isSafeInteger(fromId) || fromId < 1) throw new CallQueueError('Chọn nhân viên cần thu hồi.');
  if (toId && (!Number.isSafeInteger(toId) || toId < 1 || toId === fromId)) {
    throw new CallQueueError('Chọn nhân viên nhận bàn giao hợp lệ.');
  }

  const storeScope = canCrossStoreCallManage(user) ? null : user.store_id ?? null;
  const client = await ownerDatabase.connect();
  try {
    await client.query('BEGIN');
    const targetIds = (
      await client.query(
        `SELECT a.id FROM himoto.management_call_assignments a
        WHERE a.assigned_staff_id = $1
          AND a.queue_status IN ('pending', 'no_answer')
          AND ($2::bigint IS NULL OR a.campaign_id = $2)
          AND ($3::bigint IS NULL OR a.store_id = $3)
        ORDER BY a.id ASC
        LIMIT $4
        FOR UPDATE`,
        [fromId, campaignId, storeScope, limit],
      )
    ).rows.map((r) => Number(r.id));

    if (!targetIds.length) {
      await client.query('COMMIT');
      return { moved: 0 };
    }

    if (toId) {
      await client.query(
        `UPDATE himoto.management_call_assignments
        SET assigned_staff_id = $2, updated_at = now()
        WHERE id = ANY($1::bigint[])`,
        [targetIds, toId],
      );
    } else {
      // Return customers back to eligible pool
      await client.query('DELETE FROM himoto.management_call_assignments WHERE id = ANY($1::bigint[])', [targetIds]);
    }

    await client.query('COMMIT');
    return { moved: targetIds.length };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function updateCampaignStatus(user: SessionUser, campaignId: number, status: 'active' | 'paused' | 'archived') {
  assertManageAccess(user);
  await ensureCallQueueSchema();
  if (!Number.isSafeInteger(campaignId) || campaignId < 1 || !['active', 'paused', 'archived'].includes(status)) {
    throw new CallQueueError('Trạng thái đợt gọi không hợp lệ.');
  }
  const storeScope = canCrossStoreCallManage(user) ? null : user.store_id ?? null;
  const updated = await ownerDatabase.query(
    `UPDATE himoto.management_call_campaigns
    SET status = $2, updated_at = now()
    WHERE id = $1 AND ($3::bigint IS NULL OR store_id = $3)
    RETURNING id, status`,
    [campaignId, status, storeScope],
  );
  if (!updated.rowCount) throw new CallQueueError('Không tìm thấy đợt gọi trong phạm vi quản lý.', 404, 'NOT_FOUND');
  if (status === 'archived') {
    await ownerDatabase.query(
      `UPDATE himoto.management_call_assignments
      SET queue_status = 'completed', updated_at = now()
      WHERE campaign_id = $1 AND queue_status IN ('pending','callback','no_answer')`,
      [campaignId],
    );
  }
  return { id: campaignId, status };
}

export async function assignDueOrderToStaff(user: SessionUser, orderId: number, staffId: number | null) {
  assertManageAccess(user);
  await ensureCallQueueSchema();
  if (!Number.isSafeInteger(orderId) || orderId < 1) throw new CallQueueError('Mã hợp đồng không hợp lệ.');
  if (staffId !== null && (!Number.isSafeInteger(staffId) || staffId < 1)) throw new CallQueueError('Nhân viên được giao không hợp lệ.');

  const order = (
    await ownerDatabase.query('SELECT id, store_id FROM himoto.orders WHERE id = $1 AND deleted_at IS NULL', [orderId])
  ).rows[0];
  if (!order) throw new CallQueueError('Không tìm thấy hợp đồng.', 404, 'NOT_FOUND');
  if (!canCrossStoreCallManage(user) && user.store_id && Number(order.store_id) !== Number(user.store_id)) {
    throw new CallQueueError('Hợp đồng ngoài phạm vi cơ sở.', 403, 'FORBIDDEN');
  }

  await ownerDatabase.query(
    `INSERT INTO himoto.management_call_due_locks(order_id, store_id, assigned_staff_id, updated_at)
    VALUES($1, $2, $3, now())
    ON CONFLICT(order_id) DO UPDATE SET assigned_staff_id = EXCLUDED.assigned_staff_id, updated_at = now()`,
    [orderId, order.store_id, staffId],
  );
  return { order_id: orderId, assigned_staff_id: staffId };
}

export async function readCallManagerDashboard(
  user: SessionUser,
  options?: { store?: string | null; staff_id?: number | null },
): Promise<CallManagerDashboard> {
  assertManageAccess(user);
  await ensureCallQueueSchema();

  const storeParam = resolveStoreParam(user, options?.store, true);
  const storeId = storeParam === 'all' ? null : Number(storeParam);
  const staffFilter = options?.staff_id && Number.isSafeInteger(Number(options.staff_id)) ? Number(options.staff_id) : null;
  const todayStart = vietnamTodayStartIso();

  const [campaignRows, staffPerfRows, staffOptionRows, logRows, alertRows, dueCandidates] = await Promise.all([
    ownerDatabase.query(
      `SELECT cp.id, cp.kind, cp.name, cp.store_id, COALESCE(s.store_name, 'Tất cả cơ sở') AS store_name,
        cp.status, cp.filter_json, cp.created_at, COALESCE(u.name, '') AS created_by_name,
        count(a.id)::int AS total,
        count(a.id) FILTER (WHERE a.queue_status IN ('pending','callback','no_answer'))::int AS pending,
        count(a.id) FILTER (WHERE a.attempt_count > 0)::int AS called,
        count(a.id) FILTER (WHERE a.queue_status = 'agreed')::int AS agreed,
        count(a.id) FILTER (WHERE a.queue_status = 'callback')::int AS callback,
        count(a.id) FILTER (WHERE a.queue_status = 'no_answer')::int AS no_answer,
        count(a.id) FILTER (WHERE a.queue_status IN ('rejected','invalid_number'))::int AS rejected
      FROM himoto.management_call_campaigns cp
      LEFT JOIN himoto.stores s ON s.id = cp.store_id
      LEFT JOIN himoto.users u ON u.id = cp.created_by
      LEFT JOIN himoto.management_call_assignments a ON a.campaign_id = cp.id
      WHERE ($1::bigint IS NULL OR cp.store_id = $1 OR cp.store_id IS NULL)
      GROUP BY cp.id, s.store_name, u.name
      ORDER BY CASE WHEN cp.status = 'active' THEN 0 WHEN cp.status = 'paused' THEN 1 ELSE 2 END, cp.created_at DESC
      LIMIT 30`,
      [storeId],
    ),
    ownerDatabase.query(
      `SELECT u.id AS staff_id, u.name AS staff_name, COALESCE(ac.login_name, u.email) AS login_name,
        COALESCE(ac.access_role, u.role, '') AS access_role,
        COALESCE(s.store_name, CASE WHEN ac.scope_all THEN 'Toàn hệ thống' ELSE '' END) AS store_name,
        COALESCE(a_stats.assigned, 0)::int AS assigned,
        COALESCE(a_stats.pending, 0)::int AS pending,
        COALESCE(a_stats.agreed, 0)::int AS agreed,
        COALESCE(a_stats.callback, 0)::int AS callback,
        COALESCE(l_stats.called_today, 0)::int AS called_today,
        COALESCE(l_stats.total_called, 0)::int AS total_called,
        COALESCE(l_stats.dials_today, 0)::int AS dials_today,
        COALESCE(l_stats.unlogged_recent, 0)::int AS unlogged_dials_recent
      FROM himoto.users u
      LEFT JOIN himoto.management_account_access ac ON ac.user_id = u.id
      LEFT JOIN himoto.stores s ON s.id = COALESCE(ac.store_id, u.store_id)
      LEFT JOIN (
        SELECT a.assigned_staff_id,
          count(*)::int AS assigned,
          count(*) FILTER (WHERE a.queue_status IN ('pending','callback','no_answer'))::int AS pending,
          count(*) FILTER (WHERE a.queue_status = 'agreed')::int AS agreed,
          count(*) FILTER (WHERE a.queue_status = 'callback')::int AS callback
        FROM himoto.management_call_assignments a
        JOIN himoto.management_call_campaigns cp ON cp.id = a.campaign_id AND cp.status = 'active'
        GROUP BY a.assigned_staff_id
      ) a_stats ON a_stats.assigned_staff_id = u.id
      LEFT JOIN (
        SELECT staff_id,
          count(*) FILTER (WHERE dialed_at >= $2::timestamptz AND outcome_status <> '')::int AS called_today,
          count(*) FILTER (WHERE outcome_status <> '')::int AS total_called,
          count(*) FILTER (WHERE dialed_at >= $2::timestamptz)::int AS dials_today,
          count(*) FILTER (WHERE dialed_at >= now() - interval '30 minutes' AND outcome_status = '')::int AS unlogged_recent
        FROM himoto.management_call_logs
        GROUP BY staff_id
      ) l_stats ON l_stats.staff_id = u.id
      WHERE u.deleted_at IS NULL
        AND (COALESCE(a_stats.assigned, 0) > 0 OR COALESCE(l_stats.dials_today, 0) > 0 OR COALESCE(l_stats.total_called, 0) > 0)
        AND ($1::bigint IS NULL OR COALESCE(ac.store_id, u.store_id) = $1 OR ac.scope_all = true)
      ORDER BY COALESCE(l_stats.called_today, 0) DESC, COALESCE(a_stats.assigned, 0) DESC, u.name ASC
      LIMIT 60`,
      [storeId, todayStart],
    ),
    ownerDatabase.query(
      `SELECT u.id, u.name, COALESCE(ac.login_name, u.email) AS login_name,
        COALESCE(ac.access_role, u.role, '') AS access_role,
        COALESCE(ac.store_id, u.store_id) AS store_id,
        COALESCE(s.store_name, CASE WHEN ac.scope_all THEN 'Toàn hệ thống' ELSE '' END) AS store_name
      FROM himoto.users u
      LEFT JOIN himoto.management_account_access ac ON ac.user_id = u.id
      LEFT JOIN himoto.stores s ON s.id = COALESCE(ac.store_id, u.store_id)
      WHERE u.deleted_at IS NULL AND u.status = 'active'
        AND COALESCE(ac.login_name, '') <> 'system.sepay'
        AND (ac.user_id IS NULL OR ac.enabled = true)
        AND (
          ac.access_role IN ('telesale_queue', 'headquarters_sales', 'headquarters_debt', 'branch_staff', 'branch_manager', 'ownership_staff', 'ownership_manager', 'admin')
          OR ac.permissions ? 'calls.work'
          OR ac.permissions ? 'contracts.read'
          OR u.role_id = 1
        )
        AND ($1::bigint IS NULL OR COALESCE(ac.store_id, u.store_id) = $1 OR ac.scope_all = true)
      ORDER BY CASE WHEN ac.access_role = 'telesale_queue' THEN 0 WHEN ac.access_role = 'headquarters_sales' THEN 1 ELSE 2 END, u.name ASC
      LIMIT 120`,
      [storeId],
    ),
    ownerDatabase.query(
      `SELECT l.id, l.target_kind, COALESCE(l.assignment_id, l.order_id, l.id) AS target_id,
        COALESCE(NULLIF(BTRIM(c.name), ''), o.customer_name, 'Khách hàng') AS customer_name,
        COALESCE(NULLIF(o.contract_number, ''), o.draft_reference, '') AS contract_code,
        COALESCE(c.phone, o.customer_phone, '') AS raw_phone,
        l.staff_id, COALESCE(u.name, '') AS staff_name, COALESCE(s.store_name, '') AS store_name,
        l.call_mode, l.disposition, l.outcome_status, l.staff_note, COALESCE(l.ai_summary, '') AS ai_summary,
        l.next_call_at, l.promised_date, l.dialed_at
      FROM himoto.management_call_logs l
      LEFT JOIN himoto.customers c ON c.id = l.customer_id
      LEFT JOIN himoto.orders o ON o.id = l.order_id
      LEFT JOIN himoto.users u ON u.id = l.staff_id
      LEFT JOIN himoto.stores s ON s.id = l.store_id
      WHERE ($1::bigint IS NULL OR l.store_id = $1)
        AND ($2::bigint IS NULL OR l.staff_id = $2)
      ORDER BY l.dialed_at DESC, l.id DESC
      LIMIT 50`,
      [storeId, staffFilter],
    ),
    ownerDatabase.query(
      `SELECT l.staff_id, COALESCE(u.name, 'Nhân viên #' || l.staff_id::text) AS staff_name,
        count(*) FILTER (WHERE l.dialed_at >= now() - interval '30 minutes')::int AS dials_30m,
        count(*) FILTER (WHERE l.dialed_at >= now() - interval '30 minutes' AND l.outcome_status = '')::int AS unlogged_30m,
        count(*) FILTER (WHERE l.dialed_at >= $2::timestamptz)::int AS dials_today,
        max(l.dialed_at) AS last_dialed_at
      FROM himoto.management_call_logs l
      LEFT JOIN himoto.users u ON u.id = l.staff_id
      WHERE l.dialed_at >= $2::timestamptz
        AND ($1::bigint IS NULL OR l.store_id = $1)
      GROUP BY l.staff_id, u.name
      HAVING count(*) FILTER (WHERE l.dialed_at >= now() - interval '30 minutes' AND l.outcome_status = '') >= 4
         OR count(*) FILTER (WHERE l.dialed_at >= now() - interval '30 minutes') >= 12
      ORDER BY unlogged_30m DESC, dials_30m DESC
      LIMIT 20`,
      [storeId, todayStart],
    ),
    loadDueCandidateOrders(ownerDatabase, storeParam),
  ]);

  const campaigns: CallCampaignSummary[] = campaignRows.rows.map((r) => {
    const f = (r.filter_json && typeof r.filter_json === 'object' ? r.filter_json : {}) as Record<string, unknown>;
    return {
      id: Number(r.id),
      kind: (r.kind === 'due' ? 'due' : 'winback') as CallQueueTab,
      name: String(r.name || ''),
      store_id: r.store_id ? Number(r.store_id) : null,
      store_name: String(r.store_name || 'Tất cả cơ sở'),
      status: String(r.status || 'active'),
      rental_type: (Object.hasOwn(WINBACK_RENTAL_TYPES, String(f.rental_type || '')) ? f.rental_type : 'traditional') as WinbackRentalType,
      min_days_since_return: Number(f.min_days_since_return ?? 30),
      total: Number(r.total || 0),
      pending: Number(r.pending || 0),
      called: Number(r.called || 0),
      agreed: Number(r.agreed || 0),
      callback: Number(r.callback || 0),
      no_answer: Number(r.no_answer || 0),
      rejected: Number(r.rejected || 0),
      created_by_name: String(r.created_by_name || ''),
      created_at: isoOrNull(r.created_at) || '',
    };
  });

  const staff_stats: CallStaffPerformance[] = staffPerfRows.rows.map((r) => ({
    staff_id: Number(r.staff_id),
    staff_name: String(r.staff_name || ''),
    login_name: String(r.login_name || ''),
    access_role: String(r.access_role || ''),
    store_name: String(r.store_name || ''),
    assigned: Number(r.assigned || 0),
    pending: Number(r.pending || 0),
    called_today: Number(r.called_today || 0),
    total_called: Number(r.total_called || 0),
    agreed: Number(r.agreed || 0),
    callback: Number(r.callback || 0),
    dials_today: Number(r.dials_today || 0),
    unlogged_dials_recent: Number(r.unlogged_dials_recent || 0),
  }));

  const staff_options: CallStaffOption[] = staffOptionRows.rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name || ''),
    login_name: String(r.login_name || ''),
    access_role: String(r.access_role || ''),
    store_id: r.store_id ? Number(r.store_id) : null,
    store_name: String(r.store_name || ''),
  }));

  const recent_logs: CallRecentLog[] = logRows.rows.map((r) => ({
    id: Number(r.id),
    target_kind: (r.target_kind === 'due' ? 'due' : 'winback') as CallQueueTab,
    target_id: Number(r.target_id || 0),
    customer_name: String(r.customer_name || ''),
    contract_code: String(r.contract_code || ''),
    phone_masked: maskPhoneNumber(String(r.raw_phone || '')),
    staff_id: Number(r.staff_id),
    staff_name: String(r.staff_name || ''),
    store_name: String(r.store_name || ''),
    call_mode: String(r.call_mode || 'sim'),
    disposition: String(r.disposition || ''),
    outcome_status: String(r.outcome_status || ''),
    staff_note: String(r.staff_note || ''),
    ai_summary: String(r.ai_summary || ''),
    next_call_at: isoOrNull(r.next_call_at),
    promised_date: r.promised_date ? String(r.promised_date).slice(0, 10) : null,
    dialed_at: isoOrNull(r.dialed_at) || '',
  }));

  const audit_alerts: CallAuditAlert[] = alertRows.rows.map((r) => {
    const unlogged = Number(r.unlogged_30m || 0);
    const dials30 = Number(r.dials_30m || 0);
    return {
      staff_id: Number(r.staff_id),
      staff_name: String(r.staff_name || ''),
      dials_last_30m: dials30,
      unlogged_dials_30m: unlogged,
      dials_today: Number(r.dials_today || 0),
      last_dialed_at: isoOrNull(r.last_dialed_at) || '',
      reason:
        unlogged >= 4
          ? `Mở ${unlogged} số trong 30 phút nhưng chưa lưu kết quả`
          : `Tần suất mở số cao (${dials30} lượt / 30 phút)`,
    };
  });

  const todayStartMs = Date.parse(todayStart);
  const activeDue = dueCandidates.filter((item) => item.handling_status !== 'resolved');

  return {
    campaigns,
    staff_stats,
    staff_options,
    recent_logs,
    audit_alerts,
    due_summary: {
      total_due: activeDue.length,
      called_today: activeDue.filter((i) => i.lock?.last_called_at && Date.parse(String(i.lock.last_called_at)) >= todayStartMs).length,
      promised: activeDue.filter((i) => i.contact_status === 'promised').length,
      uncontacted: activeDue.filter((i) => i.contact_status === 'uncontacted').length,
    },
    read_at: new Date().toISOString(),
  };
}
