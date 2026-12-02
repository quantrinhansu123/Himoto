import { NextRequest, NextResponse } from 'next/server';
import { withAccessRequest } from '@/lib/server/access-request';
import { dataAccess } from '@/lib/server/access-context';
import { ownerDatabase } from '@/lib/server/himoto-database';
import { isAdminAccount, isOwnershipManager } from '@/lib/management/permissions';
import { MatrixError, effectivePermissionsFor, loadMatrixRules, saveMatrixChanges } from '@/lib/server/permission-matrix';
import { failureResponse } from '@/lib/server/public-failure';
export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'private, no-store' };
async function handle(request: NextRequest) {
  let client;
  try {
    const user = dataAccess.getStore()!;
    if (!isAdminAccount(user) || isOwnershipManager(user)) throw new MatrixError('Chỉ quản trị viên toàn hệ thống được xem hoặc cấu hình ma trận phân quyền.', 403);
    client = await ownerDatabase.connect();
    if (request.method === 'GET') {
      const target = request.nextUrl.searchParams.get('user_id');
      if (target !== null) {
        if (!/^[1-9]\d{0,14}$/.test(target)) throw new MatrixError('Mã tài khoản không hợp lệ.');
        return NextResponse.json({ status: 'success', data: await effectivePermissionsFor(client, Number(target)) }, { headers });
      }
      return NextResponse.json({ status: 'success', data: { rules: await loadMatrixRules(client) } }, { headers });
    }
    const body = await request.json();
    await client.query('BEGIN');
    const data = await saveMatrixChanges(client, user, body?.changes);
    await client.query('COMMIT');
    return NextResponse.json({ status: 'success', data: { ...data, rules: await loadMatrixRules(client) } }, { headers });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    if (error instanceof SyntaxError) return NextResponse.json({ status: 'error', message: 'Dữ liệu không hợp lệ.' }, { status: 400 });
    return error instanceof MatrixError ? NextResponse.json({ status: 'error', message: error.message }, { status: error.status }) : failureResponse('Không xử lý được ma trận phân quyền.', error);
  } finally { client?.release(); }
}
export const GET = withAccessRequest(handle);
export const PUT = withAccessRequest(handle);
