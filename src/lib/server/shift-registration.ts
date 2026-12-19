import 'server-only';
import type { PoolClient } from 'pg';
import { monthDates, registrationDates, REGISTRATION_SHIFTS, type RegistrationMonth, type RegistrationRange, type ShiftRegistration } from '@/lib/management/shift-registration';
import { DutyError, validDutyDate } from './duty-roster';
import { weekStart } from '@/lib/management/duty-roster';

type Database = Pick<PoolClient, 'query'>;
export async function lockedRegistrationWeeks(db: Database, from: string, to: string): Promise<string[]> {
  return (await registrationWeekStates(db, from, to)).filter(row => row.locked).map(row => row.week);
}
export async function registrationWeekStates(db: Database, from: string, to: string) {
  const result = await db.query(`SELECT w::date::text AS week,coalesce(s.mode,'auto') AS mode,
    NOT CASE coalesce(s.mode,'auto') WHEN 'open' THEN true WHEN 'locked' THEN false ELSE
      (clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh') >= w - interval '3 days'
      AND (clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh') < w END AS locked
    FROM generate_series($1::date::timestamp,$2::date::timestamp,interval '7 days') w
    LEFT JOIN himoto.staff_shift_registration_week_states s ON s.week_start=w::date ORDER BY w`, [weekStart(from), weekStart(to)]);
  return result.rows as { week: string; mode: 'auto' | 'open' | 'locked'; locked: boolean }[];
}

export async function lockRegistrationWeekTransaction(db: Database, week: string, shared = false) {
  await db.query("SET LOCAL lock_timeout='5s'");
  await db.query(`SELECT pg_advisory_xact_lock${shared ? '_shared' : ''}(hashtext('staff-shift-registration-week'), $1::date - DATE '2000-01-01')`, [week]);
}

export async function setRegistrationWeekLock(db: Database, actorId: number, raw: unknown) {
  const { week, mode, reason } = (raw ?? {}) as { week?: unknown; mode?: unknown; reason?: unknown };
  if (typeof week !== 'string' || !validDutyDate(week) || weekStart(week) !== week || !['auto','open','locked'].includes(String(mode))) throw new DutyError('Chọn tuần bắt đầu vào thứ Hai và trạng thái auto/open/locked.');
  const explanation = requiredText(reason, 'Lý do thay đổi', 2000);
  if (week < weekStart('2000-01-01') || week > weekStart('2100-12-31')) throw new DutyError('Tuần đăng ký không hợp lệ.');
  await lockRegistrationWeekTransaction(db, week);
  await db.query(`INSERT INTO himoto.staff_shift_registration_week_states(week_start,mode,actor_id,reason) VALUES($1::date,$2,$3,$4)
    ON CONFLICT(week_start) DO UPDATE SET mode=$2,actor_id=$3,reason=$4,updated_at=clock_timestamp()`, [week,mode,actorId,explanation]);
  await db.query('INSERT INTO himoto.staff_shift_registration_week_audit(week_start,mode,actor_id,reason) VALUES($1::date,$2,$3,$4)', [week,mode,actorId,explanation]);
  return (await registrationWeekStates(db, week, week))[0];
}
function requiredText(value: unknown, label: string, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new DutyError(`${label} bắt buộc, tối đa ${max} ký tự.`);
  return value.trim();
}
/** Called only by authorized HCNS routes; owner connection requires explicit store scope. */
export async function manageRegistrationGrant(db: Database, actorId: number, raw: unknown, storeScope?: number) {
  const v = (raw ?? {}) as Record<string, unknown>;
  if (v.action === 'revoke') {
    if (typeof v.id !== 'string' || !/^[1-9]\d{0,17}$/.test(v.id)) throw new DutyError('Mã xác nhận không hợp lệ.');
    const result = await db.query(`UPDATE himoto.staff_shift_registration_grants SET revoked_at=clock_timestamp(),revoked_by=$2
      WHERE id=$1::bigint AND ($3::bigint IS NULL OR store_id=$3) AND used_at IS NULL AND revoked_at IS NULL RETURNING id::text`, [v.id,actorId,storeScope ?? null]);
    if (!result.rowCount) throw new DutyError('Xác nhận đã dùng, đã thu hồi hoặc ngoài phạm vi.',409);
    return result.rows[0];
  }
  if (v.action !== 'grant' || !Number.isSafeInteger(v.staff_id) || Number(v.staff_id) <= 0 ||
    typeof v.week !== 'string' || !validDutyDate(v.week) || weekStart(v.week) !== v.week ||
    v.week < weekStart('2000-01-01') || v.week > weekStart('2100-12-31')) throw new DutyError('Nhân viên hoặc tuần xác nhận không hợp lệ.');
  if (v.work_date != null && (typeof v.work_date !== 'string' || !validDutyDate(v.work_date) || weekStart(v.work_date) !== v.week)) throw new DutyError('Ngày xác nhận phải thuộc tuần đã chọn.');
  const confirmedBy = requiredText(v.confirmed_by,'Tên quản lý xác nhận',200);
  const channel = requiredText(v.channel,'Group/kênh vận hành',200), note = requiredText(v.note,'Nội dung xác nhận',2000);
  await lockRegistrationWeekTransaction(db, v.week, true);
  const staff = await db.query("SELECT store_id FROM himoto.staff_profiles WHERE id=$1 AND status='active' AND ($2::bigint IS NULL OR store_id=$2) FOR SHARE", [v.staff_id,storeScope ?? null]);
  if (!staff.rows[0]?.store_id) throw new DutyError('Nhân viên không hoạt động hoặc ngoài phạm vi cơ sở.',403);
  const result = await db.query(`INSERT INTO himoto.staff_shift_registration_grants(staff_id,store_id,week_start,work_date,confirmed_by,channel,note,granted_by)
    VALUES($1,$2,$3::date,$4::date,$5,$6,$7,$8) RETURNING id::text,expires_at`, [v.staff_id,staff.rows[0].store_id,v.week,v.work_date ?? null,confirmedBy,channel,note,actorId]);
  return result.rows[0];
}
export function parseRegistration(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new DutyError('Đăng ký ca không hợp lệ.');
  const v = raw as Record<string, unknown>;
  if (Object.keys(v).some(key => !['staff_id','store_id','work_date','shift_code','revision'].includes(key)) ||
    !Number.isSafeInteger(v.staff_id) || Number(v.staff_id) <= 0 || !Number.isSafeInteger(v.store_id) || Number(v.store_id) <= 0 ||
    typeof v.work_date !== 'string' || !validDutyDate(v.work_date) ||
    (v.shift_code !== null && !REGISTRATION_SHIFTS.some(shift => shift.code === v.shift_code)) ||
    (v.revision !== null && (typeof v.revision !== 'string' || !/^[1-9]\d{0,17}$/.test(v.revision)))) throw new DutyError('Nhân viên, cơ sở, ngày hoặc mã ca không hợp lệ.');
  try { monthDates(v.work_date.slice(0, 7)); } catch { throw new DutyError('Ngày đăng ký không hợp lệ.'); }
  return { staff_id: Number(v.staff_id), store_id: Number(v.store_id), work_date: v.work_date, shift_code: v.shift_code as string | null, revision: v.revision as string | null };
}
const columns = 'staff_id,store_id,work_date::text,shift_code,revision::text';
function map(row: Record<string, unknown>): ShiftRegistration {
  return { staff_id: Number(row.staff_id), store_id: Number(row.store_id), work_date: String(row.work_date), shift_code: row.shift_code == null ? null : String(row.shift_code), revision: String(row.revision) };
}
export async function readRegistrationMonth(db: Database, month: string, ownUserId?: number, storeId?: number, includeGrants = true): Promise<RegistrationMonth> {
  let dates: string[];
  try { dates = monthDates(month); } catch { throw new DutyError('Tháng không hợp lệ (2000–2100).'); }
  const { from: _from, to: _to, ...data } = await readRegistrationRange(db, dates[0], dates[dates.length - 1], ownUserId, storeId, includeGrants);
  void _from; void _to;
  return { month, ...data };
}
export async function readRegistrationRange(db: Database, from: string, to: string, ownUserId?: number, storeId?: number, includeGrants = true): Promise<RegistrationRange> {
  try { registrationDates(from, to); } catch (cause) { throw new DutyError(cause instanceof Error ? cause.message : 'Khoảng ngày không hợp lệ.'); }
  const ownOnly = ownUserId !== undefined;
  const own = ownOnly ? (await db.query(
    "SELECT CASE WHEN count(*)=1 THEN min(id) END AS id, CASE WHEN count(*)=1 THEN min(store_id) END AS store_id FROM himoto.staff_profiles WHERE user_id=$1 AND status='active'", [ownUserId]
  )).rows[0] : undefined;
  const args = [from, to, own?.id ?? null, storeId ?? null];
  const staff = await db.query(`SELECT p.id,p.full_name,p.position,p.store_id,s.store_name,p.status
    FROM himoto.staff_profiles p LEFT JOIN himoto.stores s ON s.id=p.store_id
    WHERE (p.status='active' OR EXISTS (SELECT 1 FROM himoto.staff_shift_registrations r WHERE r.staff_id=p.id AND r.work_date BETWEEN $1::date AND $2::date))
      AND (NOT ${ownOnly} OR p.id=$3::bigint) AND ($4::bigint IS NULL OR p.store_id=$4)
    ORDER BY s.store_name NULLS LAST,p.full_name,p.id`, args);
  const registrations = await db.query(`SELECT ${columns} FROM himoto.staff_shift_registrations WHERE work_date BETWEEN $1::date AND $2::date AND (NOT ${ownOnly} OR staff_id=$3::bigint) AND ($4::bigint IS NULL OR store_id=$4)`, args);
  const stores = await db.query(`SELECT id,store_name FROM himoto.stores WHERE ($1::bigint IS NULL OR id=$1) ${ownOnly && !own?.store_id ? 'AND false' : ''} ORDER BY store_name,id`, [ownOnly ? own?.store_id ?? null : storeId ?? null]);
  const week_states = await registrationWeekStates(db, from, to);
  const locked_weeks = week_states.filter(s => s.locked).map(s => s.week);
  const grants = ownOnly || !includeGrants ? [] : (await db.query(`SELECT id::text,staff_id,store_id,week_start::text AS week,work_date::text,confirmed_by,channel,note,expires_at,used_at,revoked_at
    FROM himoto.staff_shift_registration_grants WHERE week_start BETWEEN $1::date AND $2::date AND ($3::bigint IS NULL OR store_id=$3) ORDER BY id DESC`, [weekStart(from),weekStart(to),storeId ?? null])).rows.map(g => ({
      ...g,staff_id:Number(g.staff_id),store_id:Number(g.store_id),expires_at:new Date(g.expires_at).toISOString(),used_at:g.used_at ? new Date(g.used_at).toISOString() : null,revoked_at:g.revoked_at ? new Date(g.revoked_at).toISOString() : null
    }));
  return { from, to, locked_weeks, week_states, grants, staff: staff.rows.map(p => ({ id: Number(p.id), name: String(p.full_name), position: String(p.position || ''), store_id: p.store_id == null ? null : Number(p.store_id), store_name: String(p.store_name || 'Chưa có cơ sở'), status: String(p.status) })), registrations: registrations.rows.map(map), stores: stores.rows.map(s => ({ id: Number(s.id), name: String(s.store_name) })) };
}
/**
 * `self`: nhân viên tự sửa, bị chặn khi tuần khóa.
 * `bypassLock`: HCNS sửa trực tiếp hoặc ca được duyệt qua yêu cầu đổi ca; không cần grant. Mọi thay đổi vẫn ghi lịch sử và người thực hiện.
 */
export async function saveRegistration(db: Database, actorId: number, raw: unknown, self = false, bypassLock = false) {
  const input = parseRegistration(raw);
  if (!Number.isSafeInteger(actorId) || actorId <= 0) throw new DutyError('Người thực hiện không hợp lệ.');
  await lockRegistrationWeekTransaction(db, weekStart(input.work_date), true);
  let grantId: string | undefined;
  if (!bypassLock && (await lockedRegistrationWeeks(db, input.work_date, input.work_date)).length) {
    if (self) throw new DutyError('Tuần đã khóa. Gửi yêu cầu đổi ca để trưởng phòng giao dịch hoặc HCNS phê duyệt.',409);
    const grant = await db.query(`SELECT id::text FROM himoto.staff_shift_registration_grants
      WHERE staff_id=$1 AND store_id=$2 AND week_start=$3::date AND (work_date IS NULL OR work_date=$4::date)
      AND used_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp()
      ORDER BY work_date NULLS LAST,id LIMIT 1 FOR UPDATE`, [input.staff_id,input.store_id,weekStart(input.work_date),input.work_date]);
    grantId = grant.rows[0]?.id;
    if (!grantId) throw new DutyError('Tuần đã khóa. Cần ghi nhận xác nhận quản lý từ group vận hành trước khi đổi ca.',409);
  }
  await db.query("SET LOCAL lock_timeout='5s'");
  await db.query("SET LOCAL statement_timeout='15s'");
  const staff = await db.query("SELECT id FROM himoto.staff_profiles WHERE id=$1 AND store_id=$2 AND status='active' FOR SHARE", [input.staff_id, input.store_id]);
  if (!staff.rowCount) throw new DutyError('Nhân viên đã đổi cơ sở hoặc ngừng hoạt động. Làm mới bảng.', 409);
  // HR can read stores. PostgreSQL row locks also apply the store UPDATE policy.
  const store = await db.query("SELECT id FROM himoto.stores WHERE id=$1 AND status IN ('opening','active')", [input.store_id]);
  if (!store.rowCount) throw new DutyError('Cơ sở không còn hoạt động.', 409);
  const previous = await db.query('SELECT shift_code,revision::text FROM himoto.staff_shift_registrations WHERE staff_id=$1 AND work_date=$2::date FOR UPDATE', [input.staff_id, input.work_date]);
  if ((previous.rows[0]?.revision ?? null) !== input.revision) throw new DutyError('Ô đăng ký đã được người khác thay đổi. Làm mới để xem ca mới nhất.', 409);
  if (self && previous.rows[0]?.shift_code != null) throw new DutyError('Ca đã đăng ký cần lý do và phải được duyệt trước khi đổi.', 409);
  const args = [input.staff_id, input.work_date, input.store_id, input.shift_code, actorId];
  const saved = input.revision === null
    ? await db.query(`INSERT INTO himoto.staff_shift_registrations(staff_id,work_date,store_id,shift_code,created_by,updated_by) VALUES($1,$2::date,$3,$4,$5,$5) ON CONFLICT DO NOTHING RETURNING ${columns}`, args)
    : await db.query(`UPDATE himoto.staff_shift_registrations SET store_id=$3,shift_code=$4,updated_by=$5,updated_at=now(),revision=revision+1 WHERE staff_id=$1 AND work_date=$2::date AND revision=$6::bigint RETURNING ${columns}`, [...args, input.revision]);
  if (!saved.rowCount) throw new DutyError('Ô đăng ký vừa thay đổi. Làm mới bảng trước khi đăng ký lại.', 409);
  const row = map(saved.rows[0]);
  if (grantId) {
    const used = await db.query(`UPDATE himoto.staff_shift_registration_grants SET used_at=clock_timestamp(),used_by=$2,used_work_date=$3::date,used_revision=$4::bigint
      WHERE id=$1::bigint AND used_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp() RETURNING id`, [grantId,actorId,row.work_date,row.revision]);
    if (!used.rowCount) throw new DutyError('Xác nhận đã hết hạn. Ghi nhận xác nhận mới.',409);
  }
  await db.query(`INSERT INTO himoto.staff_shift_registration_history(staff_id,work_date,store_id,previous_code,shift_code,revision,actor_id) VALUES($1,$2::date,$3,$4,$5,$6::bigint,$7)`, [row.staff_id, row.work_date, row.store_id, previous.rows[0]?.shift_code ?? null, row.shift_code, row.revision, actorId]);
  return row;
}
