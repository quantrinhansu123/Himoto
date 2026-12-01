import { NextResponse } from 'next/server';
import { withAccessUser } from '@/lib/server/access-request';
import { handleWorkspaceRead, mapWebCallError } from '@/lib/server/call-queue-http';

export const runtime = 'nodejs';
export const maxDuration = 30;

export const GET = withAccessUser(async (request, _context, user) => {
  try {
    const data = await handleWorkspaceRead(user, request.nextUrl.searchParams);
    return NextResponse.json({ status: 'success', data }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return mapWebCallError(error, 'Không tải được danh sách gọi khách hàng.');
  }
});
