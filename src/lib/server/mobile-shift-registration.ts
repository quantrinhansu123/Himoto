import 'server-only';
import type { NextRequest } from 'next/server';
import type { PoolClient } from 'pg';
import type { SessionUser } from './management-session';
import { canLockShiftRegistration, canManageShiftRegistration } from '@/lib/management/permissions';
import { himotoPool, ownerDatabase } from './himoto-database';
import { withMobileData } from './mobile-context';
import { MobileError } from './mobile-session';
import { mobileBody } from './mobile-writes';
import { DutyError } from './duty-roster';
import { manageRegistrationGrant, parseRegistration, readRegistrationMonth, readRegistrationRange, saveRegistration, setRegistrationWeekLock } from './shift-registration';
import { notifyShiftRegistrationUpdated } from './mobile-notification-events';
import { readSelfRegistrationWeek, saveSelfRegistrationWeek } from './self-shift-registration';
import { createShiftChangeRequest, decideShiftChangeRequest, listShiftChangeRequests } from './shift-change-requests';
import { dutyAddDays, dutyToday, dutyWeekStart } from '../../../shared/mobile-duty-roster';

async function transaction<T>(user: SessionUser, self: boolean, write: boolean, run: (db: PoolClient) => Promise<T>, updateLock = false, grantAction = false) {
  if (!self && write && !canManageShiftRegistration(user)) throw new MobileError('Tài khoản chưa có quyền quản lý đăng ký ca.', 403, 'FORBIDDEN');
  if (updateLock && !grantAction && !canLockShiftRegistration(user)) throw new MobileError('Cần quyền quản lý toàn hệ thống để khóa tuần đăng ký.', 403, 'FORBIDDEN');
  return withMobileData(!self && (canLockShiftRegistration(user) || !canManageShiftRegistration(user)) ? { ...user, store_id: null, scope_all: true } : user, self ? '' : 'duty_roster', async () => {
    const db = await (self || updateLock ? ownerDatabase : himotoPool).connect();
    try {
      await db.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await db.query("SET LOCAL statement_timeout='20s'");
      await db.query("SET LOCAL lock_timeout='5s'");
      const result = await run(db); await db.query('COMMIT'); return result;
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      if (error instanceof DutyError) throw new MobileError(error.message, error.status, error.status === 409 ? 'CONFLICT' : 'INVALID_REQUEST');
      throw error;
    } finally { db.release(); }
  });
}
function registrationStore(user: SessionUser) {
  if (!canManageShiftRegistration(user) || canLockShiftRegistration(user) || user.scope_all === true) return undefined;
  if (!user.store_id) throw new MobileError('Tài khoản chưa được gắn cơ sở quản lý.',403,'FORBIDDEN');
  return user.store_id;
}
export async function mobileShiftRegistration(user: SessionUser, request: NextRequest, self: boolean) {
  if (!self && request.method === 'PATCH') {
    if (request.nextUrl.search) throw new MobileError('Bộ lọc đăng ký ca không hợp lệ.');
    const input = await mobileBody(request, 8192);
    const grantAction = !!input && typeof input === 'object' && 'action' in input && ['grant','revoke'].includes(String(input.action));
    return transaction(user, false, true, db => grantAction ? manageRegistrationGrant(db,user.id,input,registrationStore(user)) : setRegistrationWeekLock(db, user.id, input), true, grantAction);
  }
  const write = request.method === 'PUT', params = request.nextUrl.searchParams;
  const allowed = self ? ['week'] : ['month','from','to'];
  if ([...params.keys()].some(k => write || !allowed.includes(k) || params.getAll(k).length !== 1)||!self&&(params.has('month')&&(params.has('from')||params.has('to'))||params.has('from')!==params.has('to'))) throw new MobileError('Bộ lọc đăng ký ca không hợp lệ.');
  const body = write ? await mobileBody(request, 8192) : null;
  const storeScope = self ? undefined : registrationStore(user);
  const ownUserId = canManageShiftRegistration(user) ? undefined : user.id;
  const result = await transaction(user, self, write, async db => self
    ? write ? saveSelfRegistrationWeek(db, user, body) : readSelfRegistrationWeek(db, user, params.get('week') || dutyAddDays(dutyWeekStart(dutyToday()),7))
    : write ? saveScopedRegistration(db,user,body,storeScope) : params.has('from')?readRegistrationRange(db,params.get('from')!,params.get('to')!,ownUserId,storeScope):readRegistrationMonth(db, params.get('month') || dutyToday().slice(0, 7),ownUserId,storeScope));
  if (!self && write && result && typeof result === 'object' && 'staff_id' in result && 'work_date' in result) {
    const reg = result as { staff_id: number; store_id: number; work_date: string; shift_code: string | null; revision: string };
    notifyShiftRegistrationUpdated({
      staffId: reg.staff_id,
      storeId: reg.store_id,
      workDate: reg.work_date,
      shiftCode: reg.shift_code,
      revision: reg.revision,
      actorId: user.id,
    });
  }
  return result;
}
function saveScopedRegistration(db: PoolClient,user:SessionUser,body:unknown,storeScope?:number) {
  const input = parseRegistration(body);
  if (storeScope && input.store_id !== storeScope) throw new MobileError('Cơ sở nằm ngoài phạm vi quản lý.',403,'FORBIDDEN');
  return saveRegistration(db,user.id,input,false,true);
}
export function readMobileRegistrationRange(user:SessionUser,from:string,to:string){
  return transaction(user,false,false,db=>readRegistrationRange(db,from,to,canManageShiftRegistration(user)?undefined:user.id,registrationStore(user)));
}
export async function mobileShiftChangeRequests(user: SessionUser, request: NextRequest) {
  const write = request.method !== 'GET', params = request.nextUrl.searchParams;
  if ([...params.keys()].some(k => write || !['status','from','to'].includes(k) || params.getAll(k).length !== 1)) throw new MobileError('Bộ lọc yêu cầu đổi ca không hợp lệ.');
  const body = write ? await mobileBody(request, 4096) : null;
  const applied: { registration?: { staff_id: number; store_id: number; work_date: string; shift_code: string | null; revision: string } } = {};
  const result = await transaction(user, true, write, async db => {
    if (request.method === 'POST') return createShiftChangeRequest(db, user, body);
    if (request.method === 'PATCH') {
      const decided = await decideShiftChangeRequest(db, user, body);
      if ('registration' in decided) applied.registration = decided.registration;
      return decided;
    }
    return listShiftChangeRequests(db, user, { status: params.get('status'), from: params.get('from'), to: params.get('to') });
  });
  if (applied.registration) { const reg = applied.registration; notifyShiftRegistrationUpdated({ staffId: reg.staff_id, storeId: reg.store_id, workDate: reg.work_date, shiftCode: reg.shift_code, revision: reg.revision, actorId: user.id }); }
  return result;
}
