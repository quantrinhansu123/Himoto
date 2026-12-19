import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { himotoPool } from './himoto-database';
import { protectDatabaseRequest, SESSION_COOKIE, userFromSession } from './management-session';
import { deleteDuty, DutyError, listDuties, parseDutyInput, saveDuty } from './duty-roster';
import { notifyDutyScheduleChanged } from './mobile-notification-events';
import { vietnamDate } from '@/lib/management/duty-roster';
import { hasPermission } from '@/lib/management/permissions';
import { failureResponse } from './public-failure';

export async function handleDutyRequest(request:NextRequest,method:'GET'|'POST'|'PATCH'|'DELETE',rawId?:string) {
  const denied=await protectDatabaseRequest(request);if(denied)return denied;
  let client;
  try {
    const id=rawId===undefined?undefined:Number(rawId);
    if(rawId!==undefined&&(!/^\d+$/.test(rawId)||!Number.isSafeInteger(id)||Number(id)<=0))throw new DutyError('Mã ca trực không hợp lệ.');
    const user=await userFromSession(request.cookies.get(SESSION_COOKIE)?.value);
    if(!user)return NextResponse.json({status:'error',message:'Phiên đăng nhập đã hết hạn.'},{status:401});
    const raw=method==='GET'?null:await request.json();
    const input=method==='POST'||method==='PATCH'?parseDutyInput(raw,method==='PATCH'):null;
    if(method==='DELETE'&&(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(key=>key!=='revision')||typeof raw.revision!=='string'))throw new DutyError('Phiên bản ca trực không hợp lệ.');
    client=await himotoPool.connect();await client.query(method==='GET'?'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY':'BEGIN');
    const ownStoreOnly=method==='GET'&&!hasPermission(user,'hr.read');
    if(ownStoreOnly&&!user.store_id)throw new DutyError('T?i kho?n ch?a ???c g?n c? s?.',403);
    const store=ownStoreOnly?String(user.store_id):request.nextUrl.searchParams.get('store_id');
    if(method==='GET'&&store!==null&&!/^[1-9]\d*$/.test(store))throw new DutyError('Cơ sở không hợp lệ.');
    const existing = method === 'DELETE' && id
      ? (await client.query('SELECT id, store_id, staff_id, duty_date::text, shift_name, starts_at, ends_at FROM himoto.store_duty_schedules WHERE id=$1 AND deleted_at IS NULL', [id])).rows[0]
      : null;
    const data=method==='GET'?await listDuties(client,request.nextUrl.searchParams.get('week')||vietnamDate(),store===null?undefined:Number(store),true)
      :method==='DELETE'?await deleteDuty(client,id!,raw.revision,user!.id):await saveDuty(client,user!.id,input!,id);
    await client.query('COMMIT');
    if (method === 'POST' || method === 'PATCH') {
      const saved = data as { id: number; staff_id: number | null; store_id: number; duty_date: string; shift_name: string; starts_at: string | null; ends_at: string | null; revision: string };
      notifyDutyScheduleChanged({
        dutyId: saved.id,
        staffId: saved.staff_id,
        storeId: saved.store_id,
        dutyDate: saved.duty_date,
        shiftName: saved.shift_name,
        startsAt: saved.starts_at,
        endsAt: saved.ends_at,
        action: method === 'POST' ? 'created' : 'updated',
        revision: saved.revision,
        actorId: user!.id,
      });
    } else if (method === 'DELETE' && existing) {
      notifyDutyScheduleChanged({
        dutyId: Number(existing.id),
        staffId: existing.staff_id == null ? null : Number(existing.staff_id),
        storeId: Number(existing.store_id),
        dutyDate: String(existing.duty_date),
        shiftName: String(existing.shift_name || ''),
        startsAt: existing.starts_at ? new Date(existing.starts_at).toISOString() : null,
        endsAt: existing.ends_at ? new Date(existing.ends_at).toISOString() : null,
        action: 'deleted',
        revision: String(raw.revision),
        actorId: user!.id,
      });
    }
    return NextResponse.json({status:'success',data},{headers:{'Cache-Control':'no-store'}});
  } catch(error) {
    if(client)await client.query('ROLLBACK').catch(()=>{});
    if(error instanceof DutyError)return NextResponse.json({status:'error',message:error.message},{status:error.status});
    if(error instanceof SyntaxError)return NextResponse.json({status:'error',message:'Thông tin ca trực không hợp lệ.'},{status:400});
    return failureResponse('Chưa xác nhận được lịch trực.',error);
  } finally {client?.release();}
}
