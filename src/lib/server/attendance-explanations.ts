import 'server-only';
import { createHash } from 'node:crypto';
import { EXPLANATION_CURSOR, EXPLANATION_PAGE_SIZE, EXPLANATION_REQUEST_ID } from '../../../shared/attendance-explanations';
import type { PoolClient } from 'pg';
import type { SessionUser } from './management-session';
import { attendancePhotoMime, attendanceStaff, AttendanceError } from './attendance';
import { vietnamDate } from '@/lib/management/duty-roster';
import { canApproveShiftChange, shiftChangeApprovalScope } from '@/lib/management/permissions';
import { EXPLANATION_KIND_LABELS, EXPLANATION_MAX_PHOTOS, EXPLANATION_MAX_PHOTO_BYTES, EXPLANATION_MAX_UPLOAD_BYTES, explanationNeedsPhoto, type ExplanationKind } from '../../../shared/attendance-explanations';

type Database = Pick<PoolClient, 'query'>;
export type ExplanationStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';
export interface AttendanceExplanation {
  id: string; staff_id: number; staff_name: string; home_store_id: number; home_store_name: string; store_id: number; store_name: string;
  work_date: string; kind: ExplanationKind; reason: string; has_photo: boolean; photo_count: number; status: ExplanationStatus;
  requested_by_name: string; requested_at: string; decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
  can_decide: boolean; can_cancel: boolean;
}
export interface AttendanceExplanationList { explanations: AttendanceExplanation[]; can_approve: boolean; stores: { id: number; name: string }[]; home_store_id: number | null; reasons: string[]; next_cursor: string | null }
const ID = /^[1-9]\d{0,17}$/;
const inScope = (scope: 'all' | number | null, ...storeIds: number[]) => scope === 'all' || (scope !== null && storeIds.includes(scope));
const validDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const fail = (message: string, status = 400): never => { throw new AttendanceError(message, status); };

export async function resolveExplanation(db: Database, user: SessionUser, key: string, expectedHash?: string) {
  if (!EXPLANATION_REQUEST_ID.test(key)) fail('Mã gửi giải trình không hợp lệ.');
  const row = (await db.query(`SELECT id::text,client_request_hash FROM himoto.staff_attendance_explanations
    WHERE requested_by=$1 AND client_request_id=$2::uuid`, [user.id, key])).rows[0];
  if (row && expectedHash && row.client_request_hash !== expectedHash) fail('Mã gửi đã được dùng cho nội dung khác.', 409);
  return { result: row ? { id: String(row.id) } : null };
}

export async function createAttendanceExplanation(db: Database, user: SessionUser, form: FormData) {
  const key = form.get('request_id');
  if (key !== null && (typeof key !== 'string' || !EXPLANATION_REQUEST_ID.test(key))) return fail('Mã gửi giải trình không hợp lệ.');
  const kind = String(form.get('kind') || '') as ExplanationKind;
  if (!Object.hasOwn(EXPLANATION_KIND_LABELS, kind)) fail('Chọn loại giải trình hợp lệ.');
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
  const files = [...form.getAll('photo'), ...form.getAll('images')].filter(file => !(file instanceof File && !file.size && !file.name));
  if (files.length > EXPLANATION_MAX_PHOTOS) fail('Đính kèm tối đa 4 ảnh giải trình.');
  let totalBytes = 0;
  const photos: { data: Buffer; mime: string }[] = [];
  for (const file of files) {
    if (!(file instanceof File) || !file.size || file.size > EXPLANATION_MAX_PHOTO_BYTES) return fail('Mỗi ảnh giải trình tối đa 2 MB.');
    totalBytes += file.size;
    if (totalBytes > EXPLANATION_MAX_UPLOAD_BYTES) fail('Tổng dung lượng ảnh giải trình tối đa 4 MB.');
    const data = Buffer.from(await file.arrayBuffer());
    photos.push({ data, mime: attendancePhotoMime(data) });
  }
  if (!photos.length && explanationNeedsPhoto(kind)) fail('Tải lên ít nhất một ảnh giải trình.');
  const hash = key ? createHash('sha256').update(JSON.stringify([staff.id, storeId, workDate, kind, reason,
    photos.map(photo => createHash('sha256').update(photo.data).digest('hex'))])).digest('hex') : null;
  await db.query('SELECT pg_advisory_xact_lock(73413,hashtext($1))', [String(staff.id)]);
  if (key && hash) {
    const { result } = await resolveExplanation(db, user, key, hash);
    if (result) return result;
  }
  try {
    const result = await db.query(`INSERT INTO himoto.staff_attendance_explanations(staff_id,home_store_id,store_id,work_date,kind,reason,photo,photo_mime,requested_by,client_request_id,client_request_hash)
      VALUES($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11) RETURNING id::text`, [staff.id, staff.store_id, storeId, workDate, kind, reason, photos[0]?.data ?? null, photos[0]?.mime ?? null, user.id, key, hash]);
    const id = String(result.rows[0].id);
    for (const [index, photo] of photos.slice(1).entries()) {
      await db.query('INSERT INTO himoto.staff_attendance_explanation_photos(explanation_id,slot,photo,photo_mime) VALUES($1,$2,$3,$4)',
        [id, index + 2, photo.data, photo.mime]);
    }
    return { id };
  } catch (error) {
    if ((error as { code?: string }).code === '23505') fail('Ngày này đã có giải trình cùng loại đang chờ duyệt.', 409);
    throw error;
  }
}

export async function listAttendanceExplanations(db: Database, user: SessionUser, filter: { status?: string | null; cursor?: string | null; paged?: boolean } = {}): Promise<AttendanceExplanationList> {
  const scope = shiftChangeApprovalScope(user);
  const own = await attendanceStaff(db, user);
  const status = filter.status && ['pending', 'approved', 'rejected', 'cancelled'].includes(filter.status) ? filter.status : null;
  if (filter.status && !status) fail('Trạng thái giải trình không hợp lệ.');
  const [pending, date, id] = (filter.cursor || '').split(':');
  if (filter.cursor && (!EXPLANATION_CURSOR.test(filter.cursor) || !validDate(date))) fail('Trang giải trình không hợp lệ.');
  const limit = filter.paged ? EXPLANATION_PAGE_SIZE : 300;
  const rows = (await db.query(`SELECT e.id::text,e.staff_id,p.full_name AS staff_name,e.home_store_id,hs.store_name AS home_store_name,e.store_id,s.store_name,e.work_date::text,e.kind,e.reason,
      e.photo IS NOT NULL AS has_photo,(e.photo IS NOT NULL)::int+
      (SELECT count(*) FROM himoto.staff_attendance_explanation_photos f WHERE f.explanation_id=e.id) AS photo_count,
      e.status,e.requested_by,ru.name AS requested_by_name,e.requested_at,du.name AS decided_by_name,e.decided_at,e.decision_note,p.user_id AS staff_user_id
    FROM himoto.staff_attendance_explanations e
    JOIN himoto.staff_profiles p ON p.id=e.staff_id
    LEFT JOIN himoto.stores hs ON hs.id=e.home_store_id LEFT JOIN himoto.stores s ON s.id=e.store_id
    LEFT JOIN himoto.users ru ON ru.id=e.requested_by LEFT JOIN himoto.users du ON du.id=e.decided_by
    WHERE ($1::text IS NULL OR e.status=$1)
      AND (($2::boolean AND $3::bigint IS NULL) OR ($3::bigint IS NOT NULL AND (e.store_id=$3 OR e.home_store_id=$3)) OR e.staff_id=$4::bigint OR e.requested_by=$5)
      AND ($6::boolean IS NULL OR ((e.status='pending'),e.work_date,e.id) < ($6::boolean,$7::date,$8::bigint))
    ORDER BY (e.status='pending') DESC,e.work_date DESC,e.id DESC LIMIT $9`,
    [status, scope === 'all', typeof scope === 'number' ? scope : null, own?.id ?? null, user.id,
      filter.cursor ? pending === '1' : null, date ?? null, id ?? null, limit + 1])).rows;
  const more = rows.length > limit;
  if (more) rows.pop();
  const explanations: AttendanceExplanation[] = rows.map(row => {
    const pending = row.status === 'pending';
    const mine = Number(row.requested_by) === user.id || (row.staff_user_id != null && Number(row.staff_user_id) === user.id);
    return {
      id: String(row.id), staff_id: Number(row.staff_id), staff_name: String(row.staff_name), home_store_id: Number(row.home_store_id), home_store_name: String(row.home_store_name || ''),
      store_id: Number(row.store_id), store_name: String(row.store_name || ''), work_date: String(row.work_date), kind: row.kind, reason: String(row.reason), has_photo: row.has_photo === true,
      photo_count: Number(row.photo_count), status: row.status, requested_by_name: String(row.requested_by_name || ''), requested_at: new Date(row.requested_at).toISOString(),
      decided_by_name: row.decided_by_name ?? null, decided_at: row.decided_at ? new Date(row.decided_at).toISOString() : null, decision_note: row.decision_note ?? null,
      // Không tự duyệt giải trình của chính mình; cơ sở đang chấm công hộ hoặc cơ sở gốc đều được duyệt.
      can_decide: pending && inScope(scope, Number(row.store_id), Number(row.home_store_id)) && !mine,
      can_cancel: pending && Number(row.requested_by) === user.id,
    };
  });
  const stores = (await db.query("SELECT id,store_name FROM himoto.stores WHERE status IN ('active','opening') ORDER BY store_name")).rows.map(r => ({ id: Number(r.id), name: String(r.store_name) }));
  const reasons = (await db.query(`SELECT trim(reason) AS reason FROM himoto.staff_attendance_explanations
    WHERE requested_by=$1 GROUP BY trim(reason) ORDER BY max(requested_at) DESC,trim(reason) LIMIT 30`, [user.id])).rows.map(row => String(row.reason));
  const last = explanations.at(-1);
  const next_cursor = more && last ? `${last.status === 'pending' ? 1 : 0}:${last.work_date}:${last.id}` : null;
  return { explanations, next_cursor, can_approve: canApproveShiftChange(user), stores, home_store_id: own?.store_id ? Number(own.store_id) : null, reasons };
}

export async function decideAttendanceExplanation(db: Database, user: SessionUser, raw: unknown) {
  const v = (raw ?? {}) as Record<string, unknown>;
  if (typeof v.id !== 'string' || !ID.test(v.id) || typeof v.decision !== 'string' || !['approve', 'reject', 'cancel'].includes(v.decision)) return fail('Yêu cầu giải trình không hợp lệ.');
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

export async function readExplanationPhoto(db: Database, user: SessionUser, id: string, slot = '1') {
  if (!ID.test(id) || !/^[1-4]$/.test(slot)) fail('Ảnh giải trình không hợp lệ.');
  const scope = shiftChangeApprovalScope(user);
  const own = await attendanceStaff(db, user);
  const row = (await db.query(`SELECT CASE WHEN $2::smallint=1 THEN e.photo ELSE f.photo END AS photo,
      CASE WHEN $2::smallint=1 THEN e.photo_mime ELSE f.photo_mime END AS photo_mime,e.store_id,e.home_store_id,e.staff_id,e.requested_by
    FROM himoto.staff_attendance_explanations e LEFT JOIN himoto.staff_attendance_explanation_photos f ON f.explanation_id=e.id AND f.slot=$2
    WHERE e.id=$1::bigint`, [id, slot])).rows[0];
  const allowed = row && (Number(row.requested_by) === user.id || (own && Number(row.staff_id) === Number(own.id)) || inScope(scope, Number(row.store_id), Number(row.home_store_id)));
  if (!allowed || !row.photo) return fail('Không tìm thấy ảnh giải trình.', 404);
  return { photo: row.photo as Buffer, mime: String(row.photo_mime) };
}

