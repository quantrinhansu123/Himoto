import 'server-only';
import type { PoolClient } from 'pg';
import type { SessionUser } from './management-session';
import { attendancePhotoMime, attendanceStaff, AttendanceError } from './attendance';
import { vietnamDate } from '@/lib/management/duty-roster';
import { canApproveShiftChange, shiftChangeApprovalScope } from '@/lib/management/permissions';

type Database = Pick<PoolClient, 'query'>;
export const EXPLANATION_KINDS = ['missing_log', 'forgot_clock', 'other_store'] as const;
export type ExplanationKind = typeof EXPLANATION_KINDS[number];
export type ExplanationStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';
export interface AttendanceExplanation {
  id: string; staff_id: number; staff_name: string; home_store_id: number; home_store_name: string; store_id: number; store_name: string;
  work_date: string; kind: ExplanationKind; reason: string; has_photo: boolean; status: ExplanationStatus;
  requested_by_name: string; requested_at: string; decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
  can_decide: boolean; can_cancel: boolean;
}
export interface AttendanceExplanationList { explanations: AttendanceExplanation[]; can_approve: boolean; stores: { id: number; name: string }[]; home_store_id: number | null }
const ID = /^[1-9]\d{0,17}$/;
const inScope = (scope: 'all' | number | null, ...storeIds: number[]) => scope === 'all' || (scope !== null && storeIds.includes(scope));
const validDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const fail = (message: string, status = 400): never => { throw new AttendanceError(message, status); };

export async function createAttendanceExplanation(db: Database, user: SessionUser, form: FormData) {
  const kind = String(form.get('kind') || '') as ExplanationKind;
  if (!EXPLANATION_KINDS.includes(kind)) fail('Chọn loại giải trình hợp lệ.');
  const workDate = form.get('work_date');
  const today = vietnamDate();
  if (!validDate(workDate)) return fail('Ngày giải trình không hợp lệ.');
  if (workDate > today) fail('Không giải trình cho ngày chưa tới.');
  if (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${workDate}T00:00:00Z`) > 62 * 86400000) fail('Chỉ giải trình cho ngày trong vòng 62 ngày gần nhất.');
  const rawReason = form.get('reason');
  const reason = typeof rawReason === 'string' ? rawReason.trim() : '';
  if (!reason || reason.length > 1000) fail('Nhập lý do giải trình, tối đa 1000 ký tự.');
  const staff = await attendanceStaff(db, user);
  if (!staff?.store_id) return fail('Tài khoản chưa liên kết với nhân viên đang hoạt động có cơ sở. Liên hệ quản lý nhân sự.', 409);
  let storeId = Number(staff.store_id);
  if (kind === 'other_store') {
    const raw = form.get('store_id');
    if (typeof raw !== 'string' || !ID.test(raw)) fail('Chọn cơ sở bạn đã chấm công.');
    storeId = Number(raw);
    if (storeId === Number(staff.store_id)) fail('Cơ sở chấm công trùng cơ sở làm việc. Chọn loại giải trình khác.');
    const store = (await db.query("SELECT id FROM himoto.stores WHERE id=$1 AND status IN ('active','opening')", [storeId])).rows[0];
    if (!store) fail('Cơ sở không hoạt động.');
  }
  const file = form.get('photo');
  let photo: Buffer | null = null, mime: string | null = null;
  if (file instanceof File && file.size > 0) {
    if (file.size > 2 * 1024 * 1024) fail('Ảnh giải trình tối đa 2 MB.');
    photo = Buffer.from(await file.arrayBuffer()); mime = attendancePhotoMime(photo);
  } else if (kind !== 'forgot_clock') fail('Tải lên ảnh giải trình (tối đa 2 MB).');
  await db.query('SELECT pg_advisory_xact_lock(73413,hashtext($1))', [String(staff.id)]);
  try {
    const result = await db.query(`INSERT INTO himoto.staff_attendance_explanations(staff_id,home_store_id,store_id,work_date,kind,reason,photo,photo_mime,requested_by)
      VALUES($1,$2,$3,$4::date,$5,$6,$7,$8,$9) RETURNING id::text`, [staff.id, staff.store_id, storeId, workDate, kind, reason, photo, mime, user.id]);
    return { id: String(result.rows[0].id) };
  } catch (error) {
    if ((error as { code?: string }).code === '23505') fail('Ngày này đã có giải trình cùng loại đang chờ duyệt.', 409);
    throw error;
  }
}

export async function listAttendanceExplanations(db: Database, user: SessionUser, filter: { status?: string | null } = {}): Promise<AttendanceExplanationList> {
  const scope = shiftChangeApprovalScope(user);
  const own = await attendanceStaff(db, user);
  const status = filter.status && ['pending', 'approved', 'rejected', 'cancelled'].includes(filter.status) ? filter.status : null;
  const rows = (await db.query(`SELECT e.id::text,e.staff_id,p.full_name AS staff_name,e.home_store_id,hs.store_name AS home_store_name,e.store_id,s.store_name,e.work_date::text,e.kind,e.reason,
      e.photo IS NOT NULL AS has_photo,e.status,e.requested_by,ru.name AS requested_by_name,e.requested_at,du.name AS decided_by_name,e.decided_at,e.decision_note,p.user_id AS staff_user_id
    FROM himoto.staff_attendance_explanations e
    JOIN himoto.staff_profiles p ON p.id=e.staff_id
    LEFT JOIN himoto.stores hs ON hs.id=e.home_store_id LEFT JOIN himoto.stores s ON s.id=e.store_id
    LEFT JOIN himoto.users ru ON ru.id=e.requested_by LEFT JOIN himoto.users du ON du.id=e.decided_by
    WHERE ($1::text IS NULL OR e.status=$1)
      AND (($2::boolean AND $3::bigint IS NULL) OR ($3::bigint IS NOT NULL AND (e.store_id=$3 OR e.home_store_id=$3)) OR e.staff_id=$4::bigint OR e.requested_by=$5)
    ORDER BY (e.status='pending') DESC,e.work_date DESC,e.id DESC LIMIT 300`,
    [status, scope === 'all', typeof scope === 'number' ? scope : null, own?.id ?? null, user.id])).rows;
  const explanations: AttendanceExplanation[] = rows.map(row => {
    const pending = row.status === 'pending';
    const mine = Number(row.requested_by) === user.id || (row.staff_user_id != null && Number(row.staff_user_id) === user.id);
    return {
      id: String(row.id), staff_id: Number(row.staff_id), staff_name: String(row.staff_name), home_store_id: Number(row.home_store_id), home_store_name: String(row.home_store_name || ''),
      store_id: Number(row.store_id), store_name: String(row.store_name || ''), work_date: String(row.work_date), kind: row.kind, reason: String(row.reason), has_photo: row.has_photo === true,
      status: row.status, requested_by_name: String(row.requested_by_name || ''), requested_at: new Date(row.requested_at).toISOString(),
      decided_by_name: row.decided_by_name ?? null, decided_at: row.decided_at ? new Date(row.decided_at).toISOString() : null, decision_note: row.decision_note ?? null,
      // Không tự duyệt giải trình của chính mình; cơ sở đang chấm công hộ hoặc cơ sở gốc đều được duyệt.
      can_decide: pending && inScope(scope, Number(row.store_id), Number(row.home_store_id)) && !mine,
      can_cancel: pending && Number(row.requested_by) === user.id,
    };
  });
  const stores = (await db.query("SELECT id,store_name FROM himoto.stores WHERE status IN ('active','opening') ORDER BY store_name")).rows.map(r => ({ id: Number(r.id), name: String(r.store_name) }));
  return { explanations, can_approve: canApproveShiftChange(user), stores, home_store_id: own?.store_id ? Number(own.store_id) : null };
}

export async function decideAttendanceExplanation(db: Database, user: SessionUser, raw: unknown) {
  const v = (raw ?? {}) as Record<string, unknown>;
  if (typeof v.id !== 'string' || !ID.test(v.id) || !['approve', 'reject', 'cancel'].includes(String(v.decision))) return fail('Yêu cầu giải trình không hợp lệ.');
  const note = typeof v.note === 'string' ? v.note.trim() : '';
  if (note.length > 1000) fail('Ghi chú tối đa 1000 ký tự.');
  if (v.decision === 'reject' && !note) fail('Nhập lý do từ chối.');
  const request = (await db.query(`SELECT e.status,e.requested_by,e.store_id,e.home_store_id,p.user_id AS staff_user_id FROM himoto.staff_attendance_explanations e
    JOIN himoto.staff_profiles p ON p.id=e.staff_id WHERE e.id=$1::bigint FOR UPDATE OF e`, [v.id])).rows[0];
  if (!request) return fail('Không tìm thấy giải trình.', 404);
  if (request.status !== 'pending') return fail('Giải trình đã được xử lý.', 409);
  const status = v.decision === 'approve' ? 'approved' : v.decision === 'reject' ? 'rejected' : 'cancelled';
  if (v.decision === 'cancel') {
    if (Number(request.requested_by) !== user.id) fail('Chỉ người gửi mới hủy được giải trình.', 403);
  } else {
    if (!inScope(shiftChangeApprovalScope(user), Number(request.store_id), Number(request.home_store_id))) fail('Bạn không có quyền duyệt giải trình của cơ sở này.', 403);
    if (Number(request.requested_by) === user.id || (request.staff_user_id != null && Number(request.staff_user_id) === user.id)) fail('Không thể tự duyệt giải trình của chính mình. Nhờ người có quyền khác duyệt.', 403);
  }
  await db.query('UPDATE himoto.staff_attendance_explanations SET status=$2,decided_by=$3,decided_at=clock_timestamp(),decision_note=$4 WHERE id=$1::bigint', [v.id, status, user.id, note || null]);
  return { id: v.id, status };
}

export async function readExplanationPhoto(db: Database, user: SessionUser, id: string) {
  if (!ID.test(id)) fail('Ảnh giải trình không hợp lệ.');
  const scope = shiftChangeApprovalScope(user);
  const own = await attendanceStaff(db, user);
  const row = (await db.query(`SELECT photo,photo_mime,store_id,home_store_id,staff_id,requested_by FROM himoto.staff_attendance_explanations WHERE id=$1::bigint`, [id])).rows[0];
  const allowed = row && (Number(row.requested_by) === user.id || (own && Number(row.staff_id) === Number(own.id)) || inScope(scope, Number(row.store_id), Number(row.home_store_id)));
  if (!allowed || !row.photo) return fail('Không tìm thấy ảnh giải trình.', 404);
  return { photo: row.photo as Buffer, mime: String(row.photo_mime) };
}

