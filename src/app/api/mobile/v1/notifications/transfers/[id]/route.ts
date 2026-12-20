import type { NextRequest } from 'next/server';
import { readMobileTransferNotice } from '@/lib/server/mobile-notification-transfer';
import { mobileFailure, mobileJson } from '@/lib/server/mobile-response';
import { requireMobileSession } from '@/lib/server/mobile-session';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { user } = await requireMobileSession(request);
    const { id } = await context.params;
    return mobileJson(await readMobileTransferNotice(user, id, request.nextUrl.searchParams));
  } catch (error) {
    return mobileFailure(error);
  }
}
