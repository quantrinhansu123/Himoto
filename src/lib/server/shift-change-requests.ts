import 'server-only';
import type { PoolClient } from 'pg';
import type { SessionUser } from './management-session';
import { attendanceStaff } from './attendance';
import { DutyError, validDutyDate } from './duty-roster';
import { lockedRegistrationWeeks, lockRegistrationWeekTransaction, saveRegistration } from './shift-registration';
import { vietnamDate, weekStart } from '@/lib/management/duty-roster';
import { REGISTRATION_SHIFTS, type ShiftChangeRequest, type ShiftChangeRequestList } from '@/lib/management/shift-registration';
import { canApproveShiftChange, shiftChangeApprovalScope } from '@/lib/management/permissions';

type Database = Pick<PoolClient, 'query'>;
const ID = /^[1-9]\d{0,17}$/;
const text = (value: unknown, label: string, max: number, required: boolean) => {
  if (value == null || value === '') { if (required) throw new DutyError(`${label} bắt buộc.`); return null; }
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) throw new DutyError(`${label} tối đa ${max} ký tự.`);
  return value.trim() || null;
};
function inScope(scope: 'all' | number | null, storeId: number) { return scope === 'all' || (scope !== null && scope === storeId); }

/**
 * Tạo yêu cầu đổi ca trong tuần đã khóa.
 * Nhân viên chỉ tạo cho chính mình; người quản lý có quyền (HCNS/quản lý cơ sở) có thể tạo hộ nhân viên trong phạm vi của họ.
 */
export async function createShiftChangeRequest(db: Database, user: SessionUser, raw: unknown, today = vietnamDate()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new DutyError('Yêu cầu đổi ca không hợp lệ.');
  const v = raw as Record<string, unknown>;
  if (Object.keys(v).some(key => !['staff_id','work_date','shift_code','reason'].includes(key))) throw new DutyError('Yêu cầu đổi ca có trường không hợp lệ.');
  if (typeof v.work_date !== 'string' || !validDutyDate(v.work_date)) throw new DutyError('Ngày đổi ca không hợp lệ.');
  if (v.shift_code !== null && !REGISTRATION_SHIFTS.some(shift => shift.code === v.shift_code)) throw new DutyError('Mã ca không hợp lệ.');
  const reason = text(v.reason, 'Lý do đổi ca', 1000, true)!;
  const week = weekStart(v.work_date);
  if (v.work_date < today) throw new DutyError('Không đổi ca cho ngày đã qua.');
  await lockRegistrationWeekTransaction(db, week, true);

  let staffId: number, storeId: number;
  if (v.staff_id == null) {
    const own = await attendanceStaff(db, user);
    if (!own?.store_id) throw new DutyError('Tài khoản chưa liên kết với nhân viên đang hoạt động có cơ sở. Liên hệ quản lý nhân sự.', 409);
    staffId = Number(own.id); storeId = Number(own.store_id);
  } else {
    if (!Number.isSafeInteger(v.staff_id) || Number(v.staff_id) <= 0) throw new DutyError('Nhân viên không hợp lệ.');
    const scope = shiftChangeApprovalScope(user);
    const target = (await db.query("SELECT id,store_id FROM himoto.staff_profiles WHERE id=$1 AND status='active' FOR SHARE", [v.staff_id])).rows[0];
    if (!target?.store_id || !inScope(scope, Number(target.store_id))) throw new DutyError('Nhân viên không hoạt động hoặc ngoài phạm vi quản lý.', 403);
    staffId = Number(target.id); storeId = Number(target.store_id);
  }
  if (!(await lockedRegistrationWeeks(db, v.work_date, v.work_date)).length) throw new DutyError('Tuần này đang mở. Đăng ký ca trực tiếp, không cần gửi yêu cầu.', 409);

  const current = (await db.query('SELECT shift_code FROM himoto.staff_shift_registrations WHERE staff_id=$1 AND work_date=$2::date', [staffId, v.work_date])).rows[0];
  const fromCode: string | null = current?.shift_code ?? null;
  if (fromCode === v.shift_code) throw new DutyError('Ca đề nghị trùng với ca hiện tại.');
  try {
    const result = await db.query(`INSERT INTO himoto.staff_shift_change_requests(staff_id,store_id,week_start,work_date,from_code,to_code,reason,requested_by)
      VALUES($1,$2,$3::date,$4::date,$5,$6,$7,$8) RETURNING id::text`, [staffId, storeId, week, v.work_date, fromCode, v.shift_code, reason, user.id]);
    return { id: String(result.rows[0].id), staff_id: staffId, store_id: storeId };
  } catch (error) {
    if ((error as { code?: string }).code === '23505') throw new DutyError('Ngày này đã có yêu cầu đổi ca đang chờ duyệt.', 409);
    throw error;
  }
}

export async function listShiftChangeRequests(db: Database, user: SessionUser, filter: { status?: string | null; from?: string | null; to?: string | null } = {}): Promise<ShiftChangeRequestList> {
  const scope = shiftChangeApprovalScope(user);
  const own = await attendanceStaff(db, user);
  const status = filter.status && ['pending','approved','rejected','cancelled'].includes(filter.status) ? filter.status : null;
  for (const date of [filter.from, filter.to]) if (date && !validDutyDate(date)) throw new DutyError('Khoảng ngày không hợp lệ.');
  const rows = (await db.query(`SELECT r.id::text,r.staff_id,p.full_name AS staff_name,r.store_id,s.store_name,r.week_start::text AS week,r.work_date::text,r.from_code,r.to_code,r.reason,r.status,
      r.requested_by,ru.name AS requested_by_name,r.requested_at,du.name AS decided_by_name,r.decided_at,r.decision_note,p.user_id AS staff_user_id
    FROM himoto.staff_shift_change_requests r
    JOIN himoto.staff_profiles p ON p.id=r.staff_id LEFT JOIN himoto.stores s ON s.id=r.store_id
    LEFT JOIN himoto.users ru ON ru.id=r.requested_by LEFT JOIN himoto.users du ON du.id=r.decided_by
    WHERE ($1::text IS NULL OR r.status=$1) AND ($2::date IS NULL OR r.work_date>=$2::date) AND ($3::date IS NULL OR r.work_date<=$3::date)
      AND (($4::boolean AND $5::bigint IS NULL) OR ($5::bigint IS NOT NULL AND r.store_id=$5) OR r.staff_id=$6::bigint OR r.requested_by=$7)
    ORDER BY (r.status='pending') DESC,r.work_date DESC,r.id DESC LIMIT 300`,
    [status, filter.from ?? null, filter.to ?? null, scope === 'all', typeof scope === 'number' ? scope : null, own?.id ?? null, user.id])).rows;
  const requests: ShiftChangeRequest[] = rows.map(row => {
    const pending = row.status === 'pending';
    const mine = Number(row.requested_by) === user.id || (row.staff_user_id != null && Number(row.staff_user_id) === user.id);
    return {
      id: String(row.id), staff_id: Number(row.staff_id), staff_name: String(row.staff_name), store_id: Number(row.store_id), store_name: String(row.store_name || ''),
      week: String(row.week), work_date: String(row.work_date), from_code: row.from_code ?? null, to_code: row.to_code ?? null, reason: String(row.reason), status: row.status,
      requested_by_name: String(row.requested_by_name || ''), requested_at: new Date(row.requested_at).toISOString(),
      decided_by_name: row.decided_by_name ?? null, decided_at: row.decided_at ? new Date(row.decided_at).toISOString() : null, decision_note: row.decision_note ?? null,
      // Không tự duyệt yêu cầu của chính mình: người gửi hoặc chính nhân viên đó không được duyệt.
      can_decide: pending && inScope(scope, Number(row.store_id)) && !mine,
      can_cancel: pending && Number(row.requested_by) === user.id,
    };
  });
  return { requests, can_approve: canApproveShiftChange(user) };
}

/** Duyệt hoặc từ chối. Khi duyệt, ca được ghi cùng transaction và có lịch sử ca như một lần sửa bình thường. */
export async function decideShiftChangeRequest(db: Database, user: SessionUser, raw: unknown) {
  const v = (raw ?? {}) as Record<string, unknown>;
  if (typeof v.id !== 'string' || !ID.test(v.id) || !['approve','reject','cancel'].includes(String(v.decision))) throw new DutyError('Yêu cầu đổi ca không hợp lệ.');
  const note = text(v.note, 'Ghi chú', 1000, v.decision === 'reject');
  const request = (await db.query(`SELECT r.*,r.work_date::text AS work_date_iso,p.user_id AS staff_user_id FROM himoto.staff_shift_change_requests r JOIN himoto.staff_profiles p ON p.id=r.staff_id WHERE r.id=$1::bigint FOR UPDATE OF r`, [v.id])).rows[0];
  if (!request) throw new DutyError('Không tìm thấy yêu cầu đổi ca.', 404);
  if (request.status !== 'pending') throw new DutyError('Yêu cầu đã được xử lý.', 409);
  if (v.decision === 'cancel') {
    if (Number(request.requested_by) !== user.id) throw new DutyError('Chỉ người gửi mới hủy được yêu cầu.', 403);
    await db.query("UPDATE himoto.staff_shift_change_requests SET status='cancelled',decided_by=$2,decided_at=clock_timestamp(),decision_note=$3 WHERE id=$1::bigint", [v.id, user.id, note]);
    return { id: v.id, status: 'cancelled' };
  }
  if (!inScope(shiftChangeApprovalScope(user), Number(request.store_id))) throw new DutyError('Bạn không có quyền duyệt yêu cầu của cơ sở này.', 403);
  if (Number(request.requested_by) === user.id || (request.staff_user_id != null && Number(request.staff_user_id) === user.id)) throw new DutyError('Không thể tự duyệt yêu cầu của chính mình. Nhờ người có quyền khác duyệt.', 403);
  if (v.decision === 'reject') {
    await db.query("UPDATE himoto.staff_shift_change_requests SET status='rejected',decided_by=$2,decided_at=clock_timestamp(),decision_note=$3 WHERE id=$1::bigint", [v.id, user.id, note]);
    return { id: v.id, status: 'rejected' };
  }
  const workDate = String(request.work_date_iso);
  if (workDate < vietnamDate()) throw new DutyError('Ngày đổi ca đã qua. Từ chối yêu cầu này.', 409);
  await lockRegistrationWeekTransaction(db, weekStart(workDate), true);
  const current = (await db.query('SELECT shift_code,revision::text FROM himoto.staff_shift_registrations WHERE staff_id=$1 AND work_date=$2::date', [request.staff_id, workDate])).rows[0];
  if ((current?.shift_code ?? null) !== (request.from_code ?? null)) throw new DutyError('Ca hiện tại đã thay đổi sau khi gửi yêu cầu. Từ chối và nhờ nhân viên gửi lại.', 409);
  const saved = await saveRegistration(db, user.id, { staff_id: Number(request.staff_id), store_id: Number(request.store_id), work_date: workDate, shift_code: request.to_code ?? null, revision: current?.revision ?? null }, false, true);
  await db.query("UPDATE himoto.staff_shift_change_requests SET status='approved',decided_by=$2,decided_at=clock_timestamp(),decision_note=$3,applied_revision=$4::bigint WHERE id=$1::bigint", [v.id, user.id, note, saved.revision]);
  return { id: v.id, status: 'approved', registration: saved };
}
