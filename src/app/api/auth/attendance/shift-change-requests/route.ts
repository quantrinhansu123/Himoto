import { NextRequest, NextResponse } from 'next/server';
import { withAccessRequest } from '@/lib/server/access-request';
import { ownerDatabase } from '@/lib/server/himoto-database';
import { SESSION_COOKIE, userFromSession } from '@/lib/server/management-session';
import { DutyError } from '@/lib/server/duty-roster';
import { createShiftChangeRequest, decideShiftChangeRequest, listShiftChangeRequests } from '@/lib/server/shift-change-requests';
import { notifyShiftRegistrationUpdated } from '@/lib/server/mobile-notification-events';
import { failureResponse } from '@/lib/server/public-failure';

export const runtime = 'nodejs';
async function handle(request: NextRequest) {
  let client;
  try {
    const user = await userFromSession(request.cookies.get(SESSION_COOKIE)?.value);
    if (!user) return NextResponse.json({ status: 'error', message: 'Phiên đăng nhập đã hết hạn.' }, { status: 401 });
    const writing = request.method !== 'GET';
    let body: unknown;
    if (writing) {
      const text = await request.text();
      if (text.length > 4096) throw new DutyError('Yêu cầu đổi ca quá dài.');
      body = JSON.parse(text);
    }
    // Quyền và phạm vi cơ sở được kiểm tra trong server module bằng danh tính phiên, không dùng dữ liệu client.
    client = await ownerDatabase.connect();
    await client.query(writing ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const params = request.nextUrl.searchParams;
    const data = request.method === 'POST' ? await createShiftChangeRequest(client, user, body)
      : request.method === 'PATCH' ? await decideShiftChangeRequest(client, user, body)
      : await listShiftChangeRequests(client, user, { status: params.get('status'), from: params.get('from'), to: params.get('to') });
    await client.query('COMMIT');
    const approved = request.method === 'PATCH' && data && 'registration' in data ? data.registration : null;
    if (approved) notifyShiftRegistrationUpdated({ staffId: approved.staff_id, storeId: approved.store_id, workDate: approved.work_date, shiftCode: approved.shift_code, revision: approved.revision, actorId: user.id });
    return NextResponse.json({ status: 'success', data }, { headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    if (error instanceof DutyError) return NextResponse.json({ status: 'error', message: error.message }, { status: error.status });
    if (error instanceof SyntaxError) return NextResponse.json({ status: 'error', message: 'Yêu cầu đổi ca không hợp lệ.' }, { status: 400 });
    if ((error as { code?: string })?.code === '42P01') return NextResponse.json({ status: 'error', message: 'Chưa cài đặt dữ liệu yêu cầu đổi ca.' }, { status: 503 });
    return failureResponse('Chưa xử lý được yêu cầu đổi ca. Tải lại để kiểm tra.', error);
  } finally { client?.release(); }
}
export const GET = withAccessRequest(handle);
export const POST = withAccessRequest(handle);
export const PATCH = withAccessRequest(handle);
