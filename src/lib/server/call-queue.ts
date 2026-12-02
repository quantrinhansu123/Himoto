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
import { CollectionFollowupError, writeCollectionFollowup, readCollectionFollowups } from './collection-followups';
import { readCallDueIndex } from './management-table';
import { dataAccess } from './access-context';
import { ownerDatabase } from './himoto-database';
import type { SessionUser } from './management-session';
import { ensureCallQueueSchema } from './call-queue-schema';
import { readCloudflyObjectConfig } from './cloudfly-object-config';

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
  return user.scope_all === true || (!isRestrictedCallRole(user) && (user.scope_all_read === true || user.scope_all_contracts_read === true));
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
    throw new CallQueueError('Tài khoản chưa được gắn cơ sở.', 403, 'FORBIDDEN');
  }
  if (!/^[1-9]\d{0,14}$/.test(trimmed)) throw new CallQueueError('Cơ sở không hợp lệ.', 400);
  if (!allowAll && Number(trimmed) !== Number(user.store_id)) {
    throw new CallQueueError('Cơ sở nằm ngoài phạm vi được phân công.', 403, 'FORBIDDEN');
  }
  return trimmed;
}

function assertCallStore(user: SessionUser, storeId: unknown, manage = false) {
  if (!(manage ? canCrossStoreCallManage(user) : canCrossStoreCallRead(user)) &&
      (!user.store_id || Number(storeId) !== Number(user.store_id))) {
    throw new CallQueueError('Hồ sơ nằm ngoài cơ sở được phân công.', 403, 'FORBIDDEN');
  }
}

function assertWinbackAssignment(user: SessionUser, row: Record<string, unknown>) {
  if (Number(row.assigned_staff_id) === user.id) return;
  assertManageAccess(user);
  assertCallStore(user, row.store_id, true);
}

async function requireDueAssignment(client: Pick<PoolClient, 'query'>, user: SessionUser, orderId: number) {
  const lock = (await client.query(`SELECT l.assigned_staff_id,l.locked_by,l.locked_until,u.name AS locked_by_name
    FROM himoto.management_call_due_locks l LEFT JOIN himoto.users u ON u.id=l.locked_by WHERE l.order_id=$1 FOR UPDATE OF l`,[orderId])).rows[0];
  const assignee = Number(lock?.assigned_staff_id || 0);
  if (assignee !== user.id && (assignedDueOnly(user) || (assignee && !canManageCallQueue(user)))) {
    throw new CallQueueError('Hợp đồng không được giao cho tài khoản của bạn.',403,'FORBIDDEN');
  }
  if (lock?.locked_by && Number(lock.locked_by) !== user.id && Date.parse(String(lock.locked_until)) > Date.now()) {
    throw new CallQueueError(`Hợp đồng đang do ${lock.locked_by_name || 'nhân viên khác'} gọi.`,409,'DUE_ORDER_LOCKED');
  }
}

export async function readCallRecordingLog(user:SessionUser,id:number,db:Pick<PoolClient,'query'>=ownerDatabase,write=false) {
  assertWorkAccess(user);
  if (!Number.isSafeInteger(id)||id<1) throw new CallQueueError('Mã bản ghi không hợp lệ.',400);
  await ensureCallQueueSchema();
  const row=(await db.query(`SELECT l.id,l.staff_id,l.store_id,l.target_kind,l.outcome_status,l.recording_s3_key,
    a.assigned_staff_id AS winback_assignee,d.assigned_staff_id AS due_assignee
    FROM himoto.management_call_logs l
    LEFT JOIN himoto.management_call_assignments a ON a.id=l.assignment_id
    LEFT JOIN himoto.management_call_due_locks d ON d.order_id=l.order_id AND l.target_kind='due'
    WHERE l.id=$1 AND l.outcome_status<>'' ${write?'FOR UPDATE OF l':''}`,[id])).rows[0];
  if (!row || (write && Number(row.staff_id)!==user.id)) throw new CallQueueError('Không tìm thấy bản ghi trong phạm vi.',404,'NOT_FOUND');
  if (canManageCallQueue(user)) {
    assertCallStore(user,row.store_id,true);
  } else {
    if (Number(row.staff_id)!==user.id) throw new CallQueueError('Không tìm thấy bản ghi trong phạm vi.',404,'NOT_FOUND');
    if (row.target_kind==='due') {
      assertCallStore(user,row.store_id);
      const assignee=Number(row.due_assignee||0);
      if (!canWorkDueCallQueue(user) || (assignee!==user.id && (assignedDueOnly(user)||assignee)))
        throw new CallQueueError('Hợp đồng không còn được giao cho tài khoản của bạn.',403,'FORBIDDEN');
    } else if (Number(row.winback_assignee)!==user.id) {
      throw new CallQueueError('Khách hàng không còn được giao cho tài khoản của bạn.',403,'FORBIDDEN');
    }
  }
  return {key:typeof row.recording_s3_key==='string'?row.recording_s3_key:null};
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
  const date = new Date(`${text}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0,10)!==text) {
    throw new CallQueueError(`${label} không hợp lệ.`);
  }
  return text;
}

function queueStatusForResult(kind: CallQueueTab, outcome: string, hasCallback: boolean): CallAssignmentStatus {
  if (kind === 'due') return hasCallback ? 'callback' : outcome === 'promised' ? 'agreed' : outcome === 'unreachable' ? 'no_answer' : 'completed';
  return outcome === 'agreed' || outcome === 'callback' || outcome === 'no_answer' || outcome === 'invalid_number' ? outcome : 'rejected';
}

function assignedDueOnly(user: SessionUser) {
  return isRestrictedCallRole(user) || !hasPermission(user, 'contracts.read');
}

async function loadDueCandidateOrders(
  db: Pick<PoolClient, 'query'>,
  store: string,
  actor?: SessionUser,
  now = Date.now(),
) {
  const onlyAssigned = actor ? assignedDueOnly(actor) : false;
  const workerId = actor && (onlyAssigned || !canManageCallQueue(actor)) ? actor.id : null;
  const index = await dataAccess.exit(() => readCallDueIndex(db, store === 'all' ? null : Number(store), workerId, onlyAssigned, now));
  return index.map(({ row, meta, collection, installment, amount }) => ({
    order_id: row.id,
    customer_id: row.customer_id ? Number(row.customer_id) : null,
    contract_code: row.code,
    store_id: Number(row.store_id),
    due_at: collection || installment
      ? String((row.billing_plan_json && (row.billing_overdue_at || row.billing_next_due_at)) || row.end_date || '') || null
      : isoOrNull(meta.soon_due_at),
    overdue_days: collection ? Number(row.overdue_days || 0) : 0,
    due_amount: amount != null && Number.isFinite(Number(amount)) ? Number(amount) : null,
    late_fee: collection && row.overdue_fee_estimate != null ? Number(row.overdue_fee_estimate) : null,
    contact_status: (Date.parse(String(meta.last_called_at||''))>=(Date.parse(String(meta.followup_updated_at||''))||0)
      ? meta.last_outcome || meta.contact_status || 'uncontacted' : meta.contact_status || 'uncontacted') as keyof typeof CONTACT_STATUSES,
    handling_status: (meta.handling_status || 'branch') as keyof typeof HANDLING_STATUSES,
    customer_condition: String(meta.customer_condition || (collection
      ? row.status === 'completed' ? '?? ??ng ? c?n c?ng n?' : row.customer_status === 'blacklist' || row.status === 'bad_debt' ? 'N? x?u' : 'B?nh th??ng'
      : installment ? '??n h?n ??ng ti?n' : 'S?p ??n h?n gia h?n')),
    followup_revision: Number(meta.followup_revision || 0),
    followup_updated_at: isoOrNull(meta.followup_updated_at),
    lock: meta,
  }));
}

async function readDueLabels(db: Pick<PoolClient, 'query'>, ids: number[], actor?: SessionUser) {
  if (ids.length === 0) return new Map<number, Record<string, unknown>>();
  const result = await db.query(
    `SELECT o.id, ${CONTRACT_CUSTOMER_NAME_SQL} AS customer_name, ${CONTRACT_CUSTOMER_PHONE_SQL} AS phone,
      s.store_name, ov.vehicle_plate, au.name AS assigned_staff_name, lu.name AS locked_by_name,
      f.notes AS followup_notes, l.last_note
    FROM himoto.orders o
    LEFT JOIN himoto.customers c ON c.id=o.customer_id
    LEFT JOIN himoto.stores s ON s.id=o.store_id
    LEFT JOIN himoto.management_collection_followups f ON f.order_id=o.id
    LEFT JOIN himoto.management_call_due_locks l ON l.order_id=o.id
    LEFT JOIN himoto.users au ON au.id=l.assigned_staff_id
    LEFT JOIN himoto.users lu ON lu.id=l.locked_by
    LEFT JOIN LATERAL (
      SELECT string_agg(DISTINCT NULLIF(BTRIM(v.license), ''), ', ') AS vehicle_plate
      FROM himoto.order_vehicle_details d LEFT JOIN himoto.vehicles v ON v.id=d.vehicle_id
      WHERE d.order_id=o.id AND d.deleted_at IS NULL
    ) ov ON true
    WHERE o.id=ANY($1::bigint[]) AND o.deleted_at IS NULL
      AND ($2::bigint IS NULL OR l.assigned_staff_id=$2 OR (NOT $3::boolean AND l.assigned_staff_id IS NULL))`,
    [ids, actor && (assignedDueOnly(actor) || !canManageCallQueue(actor)) ? actor.id : null, Boolean(actor && assignedDueOnly(actor))],
  );
  return new Map(result.rows.map(row => [Number(row.id), row]));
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
  if (requestedTab==='due' && !canDue) throw new CallQueueError('Tài khoản chưa được cấp quyền gọi đến hạn.',403,'FORBIDDEN');
  let tab: CallQueueTab = requestedTab && available_tabs.includes(requestedTab) ? requestedTab : 'winback';

  const todayStart = vietnamTodayStartIso();

  // If user didn't force a tab and has no pending winback assignments while having due access, check winback count first.
  const readWinbackStats = async () => (await ownerDatabase.query(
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
    )).rows[0];
  const initialWinbackStats = !requestedTab && canDue ? await readWinbackStats() : null;

  if (!requestedTab && canDue && Number(initialWinbackStats?.pending || 0) === 0) {
    tab = 'due';
  }

  if (tab === 'winback') {
    const [winbackStatsRow, assignmentRows] = await Promise.all([
      initialWinbackStats ?? readWinbackStats(),
      ownerDatabase.query(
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
      ),
    ]);

    const queue: CallQueueItem[] = assignmentRows.rows.map((r) => {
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
      can_attach_recording: Boolean(readCloudflyObjectConfig()),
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
  const nowMs = Date.now();
  const todayStartMs = Date.parse(todayStart);
  const [candidates, counts] = await Promise.all([
    loadDueCandidateOrders(ownerDatabase, store, user, nowMs),
    ownerDatabase.query(`SELECT count(*)::int AS cnt FROM himoto.management_call_logs
      WHERE target_kind='due' AND staff_id=$1 AND dialed_at >= $2::timestamptz AND outcome_status<>''`,[user.id,todayStart]),
  ]);

  const mapped: CallQueueItem[] = candidates.map((item) => {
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
      customer_name: '',
      phone_masked: '',
      store_id: item.store_id,
      store_name: '',
      queue_status: queueStatus,
      attempt_count: Number(lock?.attempt_count || 0),
      last_outcome: String(lock?.last_outcome || item.contact_status || ''),
      last_note: '',
      next_call_at: nextCallIso,
      last_called_at: lastCalledIso,
      rental_type_label: item.overdue_days > 0 ? `Quá hạn ${item.overdue_days} ngày` : 'Đến hạn gia hạn',
      last_rental_at: null,
      contract_code: item.contract_code,
      vehicle_plate: '',
      due_at: item.due_at,
      overdue_days: item.overdue_days,
      due_amount: item.due_amount,
      late_fee: item.late_fee,
      contact_status: item.contact_status,
      handling_status: item.handling_status,
      customer_condition: item.customer_condition,
      followup_revision: item.followup_revision,
      assigned_staff_name: '',
      locked_by_other: lockedByOther,
      locked_by_name: '',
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

  const firstPage = mapped.slice(0, QUEUE_PAGE_LIMIT);
  const labels = await readDueLabels(ownerDatabase, firstPage.map(item => item.id), user);
  const queue = firstPage.flatMap(item => {
    const row = labels.get(item.id);
    if (!row) return [];
    return [{...item,customer_name:String(row.customer_name||''),phone_masked:maskPhoneNumber(String(row.phone||'')),
      store_name:String(row.store_name||''),vehicle_plate:String(row.vehicle_plate||''),
      assigned_staff_name:String(row.assigned_staff_name||''),last_note:String(row.last_note||row.followup_notes||''),
      locked_by_name:item.locked_by_other?String(row.locked_by_name||'Nhân viên khác'):''}];
  });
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
    can_attach_recording: Boolean(readCloudflyObjectConfig()),
    stats: {
      assigned: mapped.length,
      pending: pendingCount,
      called_today: Number(counts.rows[0]?.cnt || 0),
      positive: positiveCount,
      callback_due: callbackDueCount,
    },
    current: queue[0] ?? null,
    queue,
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
      assertWinbackAssignment(user, row);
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
          WHERE o.id = $1 AND o.deleted_at IS NULL AND ${VEHICLE_ORDER_SQL} FOR UPDATE OF o`,
          [targetId],
        )
      ).rows[0];
      if (!orderRow) throw new CallQueueError('Không tìm thấy hợp đồng cần gọi.', 404, 'NOT_FOUND');
      assertCallStore(user, orderRow.store_id);
      await requireDueAssignment(client, user, targetId);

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
  const dialId = raw.dial_id == null ? null : Number(raw.dial_id);
  if (dialId !== null && (!Number.isSafeInteger(dialId) || dialId < 1)) {
    throw new CallQueueError('Mã lần gọi không hợp lệ.');
  }
  const requestId = raw.request_id ?? null;
  if (requestId!==null && (typeof requestId!=='string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId))) {
    throw new CallQueueError('Mã lưu kết quả không hợp lệ.');
  }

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
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`call-dial-staff:${user.id}`]);

    if (requestId) {
      const saved=(await client.query(`SELECT id,target_kind,order_id,assignment_id,outcome_status,staff_note,next_call_at,updated_at
        FROM himoto.management_call_logs WHERE staff_id=$1 AND result_request_id=$2`,[user.id,requestId])).rows[0];
      if (saved) {
        if (saved.target_kind!==kind || Number(kind==='due'?saved.order_id:saved.assignment_id)!==targetId || saved.outcome_status!==outcome || saved.staff_note!==note) {
          throw new CallQueueError('Kết quả đã được lưu trước đó. Kiểm tra lịch sử trước khi sửa.',409,'CALL_ALREADY_SAVED');
        }
        await client.query('COMMIT');
        return {log_id:Number(saved.id),target_kind:kind,target_id:targetId,queue_status:queueStatusForResult(kind,outcome,Boolean(saved.next_call_at)),saved_at:isoOrNull(saved.updated_at)!};
      }
    }

    if (dialId !== null) {
      const dial = (await client.query(`SELECT id,outcome_status,staff_note,updated_at,next_call_at FROM himoto.management_call_logs
        WHERE id=$1 AND staff_id=$2 AND target_kind=$3
        AND (CASE WHEN target_kind='due' THEN order_id ELSE assignment_id END)=$4`,[dialId,user.id,kind,targetId])).rows[0];
      if (!dial) throw new CallQueueError('Lần gọi không thuộc hồ sơ này. Mở lại hồ sơ rồi thử lại.',409,'DIAL_TARGET_MISMATCH');
      if (dial.outcome_status) {
        if (dial.outcome_status !== outcome || dial.staff_note !== note) throw new CallQueueError('Lần gọi đã lưu kết quả. Mở lại hồ sơ để ghi nhận lần gọi mới.',409,'CALL_ALREADY_SAVED');
        await client.query('COMMIT');
        return {log_id:dialId,target_kind:kind,target_id:targetId,queue_status:queueStatusForResult(kind,outcome,Boolean(dial.next_call_at)),saved_at:isoOrNull(dial.updated_at)!};
      }
    }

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
      assertWinbackAssignment(user, row);
      assignmentId = Number(row.id);
      customerId = Number(row.customer_id);
      orderId = row.order_id ? Number(row.order_id) : null;
      storeId = row.store_id ? Number(row.store_id) : null;

      queueStatus = queueStatusForResult(kind, outcome, Boolean(nextCallAt));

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
          `SELECT o.id,o.customer_id,o.store_id FROM himoto.orders o WHERE o.id=$1 AND o.deleted_at IS NULL AND ${VEHICLE_ORDER_SQL} FOR UPDATE OF o`,
          [targetId],
        )
      ).rows[0];
      if (!orderRow) throw new CallQueueError('Không tìm thấy hợp đồng.', 404, 'NOT_FOUND');
      assertCallStore(user, orderRow.store_id);
      await requireDueAssignment(client, user, targetId);
      orderId = Number(orderRow.id);
      customerId = orderRow.customer_id ? Number(orderRow.customer_id) : null;
      storeId = Number(orderRow.store_id);

      queueStatus = queueStatusForResult(kind, outcome, Boolean(nextCallAt));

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
        if (raw.followup_revision!==undefined && raw.followup_revision!==existing.revision) {
          throw new CallQueueError('Tình trạng hợp đồng đã thay đổi. Làm mới để đối chiếu trước khi lưu.',409,'CALL_FOLLOWUP_CHANGED');
        }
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
          result_request_id=$11,
          updated_at = now()
        WHERE id = $1 AND staff_id = $8 AND target_kind = $9 AND outcome_status=''
          AND (CASE WHEN target_kind='due' THEN order_id ELSE assignment_id END)=$10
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
          targetId,
          requestId,
        ],
      );
      if (!updated.rowCount) throw new CallQueueError('Lần gọi đã thay đổi. Tải lại trước khi lưu.',409,'CALL_ALREADY_SAVED');
      logId = Number(updated.rows[0].id);
    }

    if (!logId) {
      const inserted = await client.query(
        `INSERT INTO himoto.management_call_logs(
          target_kind, assignment_id, customer_id, order_id, store_id, staff_id,
          call_mode, disposition, outcome_status, promised_date, next_call_at,
          staff_note, ai_status, ai_summary, ai_suggested_json, result_request_id
        ) VALUES($1, $2, $3, $4, $5, $6, 'sim', 'logged_manual', $7, $8, $9, $10, $11, $12, $13::jsonb,$14)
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
          requestId,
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
    if (error instanceof CollectionFollowupError) throw new CallQueueError(error.message,error.status,'CALL_FOLLOWUP_CHANGED');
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

  const client = await ownerDatabase.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout='5s'");
    const order = (await client.query(`SELECT o.id,o.store_id FROM himoto.orders o WHERE o.id=$1
      AND o.deleted_at IS NULL AND ${VEHICLE_ORDER_SQL} FOR UPDATE OF o`,[orderId])).rows[0];
    if (!order) throw new CallQueueError('Không tìm thấy hợp đồng.',404,'NOT_FOUND');
    assertCallStore(user,order.store_id,true);
    if (staffId !== null) {
      const staff = (await client.query(`SELECT a.access_role,a.permissions,a.scope_all,a.store_id,u.role_id
        FROM himoto.users u LEFT JOIN himoto.management_account_access a ON a.user_id=u.id
        WHERE u.id=$1 AND u.status='active' AND u.deleted_at IS NULL AND COALESCE(a.enabled,true)`,[staffId])).rows[0];
      if (!staff || !canWorkDueCallQueue(staff) || (!staff.scope_all && Number(staff.role_id)!==1 && Number(staff.store_id)!==Number(order.store_id))) {
        throw new CallQueueError('Chọn nhân viên có quyền gọi đến hạn tại cơ sở của hợp đồng.',403,'FORBIDDEN');
      }
    }
    const updated = await client.query(`INSERT INTO himoto.management_call_due_locks(order_id,store_id,assigned_staff_id,updated_at)
      VALUES($1,$2,$3,now()) ON CONFLICT(order_id) DO UPDATE SET assigned_staff_id=EXCLUDED.assigned_staff_id,updated_at=now()
      WHERE himoto.management_call_due_locks.locked_until IS NULL OR himoto.management_call_due_locks.locked_until<=now()
        OR himoto.management_call_due_locks.assigned_staff_id IS NOT DISTINCT FROM EXCLUDED.assigned_staff_id
      RETURNING order_id`,[orderId,order.store_id,staffId]);
    if (!updated.rowCount) throw new CallQueueError('Hồ sơ đang có lượt gọi. Chờ lưu kết quả trước khi chuyển giao.',409,'DUE_ORDER_LOCKED');
    await client.query('COMMIT');
    return {order_id:orderId,assigned_staff_id:staffId};
  } catch (error) {
    await client.query('ROLLBACK').catch(()=>{});
    throw error;
  } finally {
    client.release();
  }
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
        ac.permissions, ac.scope_all, u.role_id,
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
        (l.recording_s3_key IS NOT NULL) AS has_recording,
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
    can_call_due: canWorkDueCallQueue(r),
    all_stores: r.scope_all === true || Number(r.role_id)===1,
  }));

  const recent_logs: CallRecentLog[] = logRows.rows.map((r) => ({
    id: Number(r.id),
    target_kind: (r.target_kind === 'due' ? 'due' : 'winback') as CallQueueTab,
    target_id: Number(r.target_id || 0),
    customer_name: String(r.customer_name || ''),
    contract_code: String(r.contract_code || ''),
    phone_masked: maskPhoneNumber(String(r.raw_phone || '')),
    has_recording: r.has_recording === true,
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
  const assignable = activeDue.sort((a,b) => Number(Boolean(a.lock.assigned_staff_id))-Number(Boolean(b.lock.assigned_staff_id))||b.overdue_days-a.overdue_days||a.order_id-b.order_id).slice(0,QUEUE_PAGE_LIMIT);
  const dueLabels = await readDueLabels(ownerDatabase,assignable.map(item=>item.order_id));

  return {
    campaigns,
    staff_stats,
    staff_options,
    recent_logs,
    audit_alerts,
    due_assignments: assignable.flatMap(item=>{
      const label=dueLabels.get(item.order_id);
      return label?[{id:item.order_id,code:item.contract_code,customer_name:String(label.customer_name||''),store_id:item.store_id,
        assigned_staff_id:Number(item.lock.assigned_staff_id)||null,assigned_staff_name:String(label.assigned_staff_name||'')}]:[];
    }),
    due_summary: {
      total_due: activeDue.length,
      called_today: activeDue.filter((i) => i.lock?.last_called_at && Date.parse(String(i.lock.last_called_at)) >= todayStartMs).length,
      promised: activeDue.filter((i) => i.contact_status === 'promised').length,
      uncontacted: activeDue.filter((i) => i.contact_status === 'uncontacted').length,
    },
    read_at: new Date().toISOString(),
  };
}
