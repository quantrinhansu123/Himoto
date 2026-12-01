import { NextResponse } from 'next/server';
import { withAccessUser } from '@/lib/server/access-request';
import { handleManagerAction, handleManagerRead, mapWebCallError } from '@/lib/server/call-queue-http';

export const runtime = 'nodejs';
export const maxDuration = 35;

export const GET = withAccessUser(async (request, _context, user) => {
  try {
    const data = await handleManagerRead(user, request.nextUrl.searchParams);
    return NextResponse.json({ status: 'success', data }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return mapWebCallError(error, 'Không tải được màn hình quản lý gọi khách.');
  }
});

export const POST = withAccessUser(async (request, _context, user) => {
  try {
    const data = await handleManagerAction(user, request);
    return NextResponse.json({ status: 'success', data }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return mapWebCallError(error, 'Không thực hiện được thao tác quản lý gọi khách.');
  }
});
