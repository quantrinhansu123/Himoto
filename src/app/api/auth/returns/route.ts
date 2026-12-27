import { withAccessRequest } from '@/lib/server/access-request';
import { NextRequest, NextResponse } from 'next/server';
import { queueContractNotification } from '@/lib/server/contract-notifications';
import { himotoPool } from '@/lib/server/himoto-database';
import { protectDatabaseRequest, SESSION_COOKIE, userFromSession } from '@/lib/server/management-session';
import { ContractReturnError, loadContractReturnableItems, parseReturnBatch, searchReturnableItems } from '@/lib/server/contract-returns';
import { parseReturnSettlements,completeReturnBatch } from '@/lib/server/return-settlements';
import { ContractPaymentError } from '@/lib/server/contract-payments';
import { notifyReturnPendingDepositRefund } from '@/lib/server/mobile-notification-events';
import { idempotentMobileWrite } from '@/lib/server/mobile-writes';
import { MobileError } from '@/lib/server/mobile-session';
import { failureResponse } from '@/lib/server/public-failure';
import type { ReturnResult } from '@/lib/management/contract-returns';

export const runtime = 'nodejs';
export const maxDuration=300;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function GETHandler(request: NextRequest) {
  const denied = await protectDatabaseRequest(request);
  if (denied) return denied;
  let client;
  try {
    const query = request.nextUrl.searchParams.get('query') || '';
    const rawOrderId = request.nextUrl.searchParams.get('order_id');
    client=await himotoPool.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout='20s'; SET LOCAL lock_timeout='3s'");
    const data = rawOrderId ? await loadContractReturnableItems(client, Number(rawOrderId),request.nextUrl.searchParams.get('recovery')==='1') : await searchReturnableItems(client, query);
    await client.query('COMMIT');
    return NextResponse.json({ status: 'success', data }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if(client)await client.query('ROLLBACK').catch(()=>{});
    return failureResponse('Không tải được danh sách xe cần trả.', error);
  } finally {client?.release();}
}

async function POSTHandler(request: NextRequest) {
  const denied = await protectDatabaseRequest(request);
  if (denied) return denied;
  const user = await userFromSession(request.cookies.get(SESSION_COOKIE)?.value);
  if (!user) return NextResponse.json({ status: 'error', message: 'Phiên đăng nhập đã hết hạn.' }, { status: 401 });
  let client;
  try {
    const body = await request.json();
    const rawRequestId = body && typeof body === 'object' && 'request_id' in body ? body.request_id : undefined;
    if (rawRequestId !== undefined && (typeof rawRequestId !== 'string' || !UUID_V4.test(rawRequestId))) {
      throw new ContractReturnError('Mã yêu cầu trả xe không hợp lệ.', 400);
    }
    const requestId = typeof rawRequestId === 'string' ? rawRequestId.toLowerCase() : undefined;
    const inputs = parseReturnBatch(body);
    const settlements=parseReturnSettlements(body?.settlements);
    client = await himotoPool.connect();
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout='20s'; SET LOCAL lock_timeout='3s'");
    let results: ReturnResult[] = [];
    let replayed = false;
    const byOrder = new Map<number, number[]>();
    const executeReturn = async () => {
      results = await completeReturnBatch(client!, user.id, inputs, settlements);
      const returned = (await client!.query('SELECT id,order_id FROM himoto.order_vehicle_details WHERE id=ANY($1::bigint[])', [inputs.map(input => input.item_id)])).rows;
      for (const row of returned) {
        const orderId = Number(row.order_id);
        byOrder.set(orderId, [...(byOrder.get(orderId) || []), Number(row.id)]);
      }
      for (const [orderId, items] of byOrder) {
        items.sort((a, b) => a - b);
        await queueContractNotification(client!, orderId, 'return', `return:${orderId}:${items.join(',')}`, user.id, items.map(item => `return-${item}`));
      }
      const primaryOrderId = Math.min(...byOrder.keys());
      const revRow = (await client!.query('SELECT xmin::text AS revision FROM himoto.orders WHERE id=$1', [primaryOrderId])).rows[0];
      return { id: primaryOrderId, revision: String(revRow?.revision || '1') };
    };
    if (requestId) {
      const saved = await idempotentMobileWrite(client, user.id, requestId, 'web.return.record', { inputs, settlements }, async () => {
        const meta = await executeReturn();
        await client!.query(
          'INSERT INTO himoto.management_mobile_returns(user_id,request_id,order_id,proof) VALUES($1,$2,$3,$4::jsonb)',
          [user.id, requestId, meta.id, JSON.stringify({ kind: 'web_return', results })],
        );
        return meta;
      });
      replayed = saved.replayed;
      if (replayed) {
        const stored = (await client.query(
          'SELECT proof FROM himoto.management_mobile_returns WHERE user_id=$1 AND request_id=$2',
          [user.id, requestId],
        )).rows[0];
        if (!stored?.proof || stored.proof.kind !== 'web_return' || !Array.isArray(stored.proof.results)) {
          throw new ContractReturnError('Không đọc được kết quả trả xe đã lưu trước đó. Tải lại hợp đồng để kiểm tra.', 409);
        }
        results = stored.proof.results as ReturnResult[];
      }
    } else {
      await executeReturn();
    }
    await client.query('COMMIT');
    if (!replayed) {
      for (const [orderId, items] of byOrder) {
        notifyReturnPendingDepositRefund({ orderId, itemId: items[0] });
      }
    }
    const data = body && typeof body === 'object' && 'items' in body ? results : results[0];
    return NextResponse.json({ status: 'success', data, ...(replayed ? { replayed: true } : {}) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    if (error instanceof ContractReturnError||error instanceof ContractPaymentError||error instanceof MobileError) return NextResponse.json({ status: 'error', message: error.message }, { status: error.status });
    if (error instanceof SyntaxError) return NextResponse.json({ status: 'error', message: 'Thông tin trả xe không hợp lệ.' }, { status: 400 });
    return failureResponse('Chưa ghi nhận được lần trả xe.', error);
  } finally { client?.release(); }
}

export const GET = withAccessRequest(GETHandler);
export const POST = withAccessRequest(POSTHandler);
