import { NextResponse } from 'next/server';
import { withAccessUser } from '@/lib/server/access-request';
import { handleDial, mapWebCallError } from '@/lib/server/call-queue-http';

export const runtime = 'nodejs';
export const maxDuration = 20;

export const POST = withAccessUser(async (request, _context, user) => {
  try {
    const data = await handleDial(user, request);
    return NextResponse.json({ status: 'success', data }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return mapWebCallError(error, 'Không mở được cuộc gọi khách hàng.');
  }
});
