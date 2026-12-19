import { NextRequest, NextResponse } from 'next/server';
import { withAccessRequest } from '@/lib/server/access-request';
import { himotoPool, ownerDatabase } from '@/lib/server/himoto-database';
import { protectDatabaseRequest, SESSION_COOKIE, userFromSession } from '@/lib/server/management-session';
import { DutyError } from '@/lib/server/duty-roster';
import { manageRegistrationGrant, readRegistrationMonth, readRegistrationRange, setRegistrationWeekLock } from '@/lib/server/shift-registration';
import { canLockShiftRegistration, canManageShiftRegistration } from '@/lib/management/permissions';
import { vietnamDate } from '@/lib/management/duty-roster';
import { failureResponse } from '@/lib/server/public-failure';

export const runtime = 'nodejs';
async function handle(request: NextRequest) {
  const denied = await protectDatabaseRequest(request); if (denied) return denied;
  let client;
  try {
    const writing = request.method !== 'GET';
    const user = await userFromSession(request.cookies.get(SESSION_COOKIE)?.value);
    if (!user) return NextResponse.json({ status: 'error', message: 'Phiên đăng nhập đã hết hạn.' }, { status: 401 });
    if (writing && !canManageShiftRegistration(user)) throw new DutyError('Tài khoản chưa có quyền quản lý đăng ký ca.', 403);
    const branchScoped = writing && canManageShiftRegistration(user) && !canLockShiftRegistration(user) && user.scope_all !== true;
    const storeScope = branchScoped ? user.store_id : undefined;
    if (branchScoped && !storeScope) throw new DutyError('Tài khoản chưa được gắn cơ sở quản lý.', 403);
    const raw = writing ? await request.json() : null;
    const grantAction = request.method === 'PATCH' && ['grant','revoke'].includes(raw?.action);
    if (request.method === 'PATCH' && !grantAction && !canLockShiftRegistration(user)) throw new DutyError('Cần quyền quản lý toàn hệ thống để mở/khóa tuần đăng ký.', 403);
    client = await (request.method === 'PATCH' ? ownerDatabase : himotoPool).connect();
    await client.query(writing ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const params = request.nextUrl.searchParams;
    const data = request.method === 'PATCH' ? grantAction ? await manageRegistrationGrant(client, user.id, raw, storeScope ?? undefined) : await setRegistrationWeekLock(client, user.id, raw)
      : params.has('from') || params.has('to') ? await readRegistrationRange(client, params.get('from') || '', params.get('to') || '', undefined, undefined, false)
      : await readRegistrationMonth(client, params.get('month') || vietnamDate().slice(0, 7), undefined, undefined, false);
    await client.query('COMMIT');
    return NextResponse.json({ status: 'success', data }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    if (error instanceof DutyError || error instanceof SyntaxError) return NextResponse.json({ status: 'error', message: error instanceof DutyError ? error.message : 'Dữ liệu đăng ký không hợp lệ.' }, { status: error instanceof DutyError ? error.status : 400 });
    if ((error as { code?: string })?.code === '42P01') return NextResponse.json({ status: 'error', message: 'Chưa cài đặt đầy đủ dữ liệu đăng ký ca.' }, { status: 503 });
    return failureResponse('Không tải hoặc lưu được đăng ký ca. Làm mới bảng để kiểm tra.', error);
  } finally { client?.release(); }
}
export const GET = withAccessRequest(handle);
export const PATCH = withAccessRequest(handle);
