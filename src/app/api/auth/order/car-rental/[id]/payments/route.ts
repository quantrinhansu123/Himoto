import { withAccessRequest } from '@/lib/server/access-request';
import { NextRequest, NextResponse } from 'next/server';
import { himotoPool } from '@/lib/server/himoto-database';
import { canRecordContractPayment, protectDatabaseRequest, userFromSession, SESSION_COOKIE } from '@/lib/server/management-session';
import { ContractPaymentError, parseContractPayment, readPaymentContext, recordContractPayment } from '@/lib/server/contract-payments';
import { queueContractNotification } from '@/lib/server/contract-notifications';
import { hasPermission } from '@/lib/management/permissions';
import { failureResponse } from '@/lib/server/public-failure';
import { withCrossStoreOperation } from '@/lib/server/access-context';

export const runtime = 'nodejs';
type Params = { params: Promise<{ id: string }> };
async function handle(request: NextRequest, { params }: Params, writing: boolean) {
  const denied = await protectDatabaseRequest(request);
  if (denied) return denied;
  try {
    const { id } = await params;
    if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) throw new ContractPaymentError('Mã hợp đồng không hợp lệ.');
    const input = writing ? parseContractPayment(await request.json()) : null;
    const user = writing ? await userFromSession(request.cookies.get(SESSION_COOKIE)?.value) : null;
    if (writing && !user) return NextResponse.json({ status: 'error', message: 'Phiên đăng nhập đã hết hạn.' }, { status: 401 });
    const swapId = request.nextUrl.searchParams.get('swap_fee');
    if (writing && swapId !== null && (!/^[1-9]\d{0,14}$/.test(swapId) || input?.purpose !== 'extra')) throw new ContractPaymentError('Khoản thu đổi xe không hợp lệ.');
    if (writing && user && !(swapId !== null ? hasPermission(user, 'contracts.return') : canRecordContractPayment(user))) {
      return NextResponse.json({ status: 'error', message: 'Chỉ kế toán hoặc quản trị viên mới thanh toán được hợp đồng.' }, { status: 403 });
    }
    const collection = input && input.purpose !== 'deposit_refund' && input.purpose !== 'rental_refund';
    return await withCrossStoreOperation(collection ? 'finance.write' : undefined, async () => {
      const client = await himotoPool.connect();
      try {
        await client.query(writing ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        if (writing && swapId !== null && !(await client.query('SELECT 1 FROM himoto.management_contract_vehicle_swaps WHERE id=$1 AND order_id=$2', [swapId, id])).rowCount) throw new ContractPaymentError('Không tìm thấy lượt đổi xe của hợp đồng.', 404);
    const data = input && user ? await recordContractPayment(client, Number(id), user.id, input) : await readPaymentContext(client, Number(id));
        if(input?.purpose==='renewal'&&user&&'transaction_id' in data&&'replayed' in data&&!data.replayed) {
          const row=(await client.query('SELECT renewal_payload FROM himoto.management_contract_payments WHERE transaction_id=$1 AND order_id=$2',[data.transaction_id,Number(id)])).rows[0];
          await queueContractNotification(client,Number(id),'renewal',`renewal-receipt:${id}:${data.transaction_id}`,user.id,`renewal-receipt-${data.transaction_id}`,{...row.renewal_payload,transaction_id:data.transaction_id});
        }
        await client.query('COMMIT');
        return NextResponse.json({ status: 'success', data }, { headers: { 'Cache-Control': 'no-store' } });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    });
  } catch (error) {
    if (error instanceof ContractPaymentError) return NextResponse.json({ status: 'error', message: error.message }, { status: error.status });
    if (error instanceof SyntaxError) return NextResponse.json({ status: 'error', message: 'Thông tin thanh toán không hợp lệ.' }, { status: 400 });
    return failureResponse(writing ? 'Chưa xác nhận được thanh toán.' : 'Không tải được thông tin thanh toán.', error);
  }
}
const GETHandler = (request: NextRequest, params: Params) => handle(request, params, false);
const POSTHandler = (request: NextRequest, params: Params) => handle(request, params, true);

export const GET = withAccessRequest(GETHandler);
export const POST = withAccessRequest(POSTHandler);
