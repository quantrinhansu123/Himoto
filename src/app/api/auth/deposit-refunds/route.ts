import { NextRequest, NextResponse } from 'next/server';
import { withAccessRequest } from '@/lib/server/access-request';
import { dataAccess } from '@/lib/server/access-context';
import { himotoPool } from '@/lib/server/himoto-database';
import { ContractPaymentError } from '@/lib/server/contract-payments';
import {
  closedDepositRefundQueue, DEPOSIT_REFUND_APPROVAL_RETIRED, readDepositRefundEvidence, readDepositRefundState,
  refundItemId, refundRequestId, submitDepositRefund,
} from '@/lib/server/deposit-refunds';
import { failureResponse } from '@/lib/server/public-failure';
import { readDepositRefundSubmission } from '@/lib/server/deposit-refund-input';
import { notifyDepositRefundCompleted } from '@/lib/server/mobile-notification-events';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

async function handle(request: NextRequest) {
  const actor = dataAccess.getStore()!;
  const params = request.nextUrl.searchParams;
  const read = request.method === 'GET';
  let client;
  try {
    if (request.method === 'PATCH') throw new ContractPaymentError(DEPOSIT_REFUND_APPROVAL_RETIRED, 410);
    const input = request.method === 'POST' ? await readDepositRefundSubmission(request) : null;
    const evidenceId = read ? params.get('evidence') : null;
    if (read && evidenceId === null && !params.has('item_id')) {
      const page = Number(params.get('page') ?? '1');
      if (!Number.isSafeInteger(page) || page < 1 || page > 10_000) throw new ContractPaymentError('Trang yêu cầu hoàn cọc không hợp lệ.');
      return NextResponse.json({ status: 'success', data: closedDepositRefundQueue(actor) }, { headers });
    }
    client = await himotoPool.connect();
    await client.query(read ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL statement_timeout='20s'");
    if (evidenceId !== null) {
      const proof = await readDepositRefundEvidence(client, actor, refundRequestId(evidenceId));
      await client.query('COMMIT');
      return new NextResponse(new Uint8Array(proof), { headers: { ...headers, 'Content-Type': 'image/jpeg' } });
    }
    const data = input ? await submitDepositRefund(client, actor, input)
      : await readDepositRefundState(client, actor, refundItemId(params.get('item_id')));
    await client.query('COMMIT');
    if (input && data && typeof data === 'object' && 'order_id' in data && 'amount' in data) {
      const reqRow = data as { id: string; order_id: number; item_id: number; code: string; amount: number };
      notifyDepositRefundCompleted({
        orderId: reqRow.order_id,
        itemId: reqRow.item_id,
        requestId: reqRow.id,
        code: reqRow.code,
        amount: reqRow.amount,
        actorId: actor.id,
      });
    }
    return NextResponse.json({ status: 'success', data }, { headers });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    if (error instanceof ContractPaymentError) return NextResponse.json({ status: 'error', message: error.message }, { status: error.status, headers });
    if (error instanceof SyntaxError || error instanceof TypeError && /formdata/i.test(error.message)) {
      return NextResponse.json({ status: 'error', message: 'Thông tin hoàn cọc hoặc ảnh chứng từ không hợp lệ.' }, { status: 400, headers });
    }
    return failureResponse('Chưa xử lý được yêu cầu hoàn cọc. Tải lại để đối chiếu trước khi thử lại.', error);
  } finally {
    client?.release();
  }
}

export const GET = withAccessRequest(handle);
export const POST = withAccessRequest(handle);
export const PATCH = withAccessRequest(handle);
