import { NextRequest } from 'next/server';
import { requireMobileSession } from '@/lib/server/mobile-session';
import { readMobileInbox } from '@/lib/server/mobile-notification-inbox';
import { mobileFailure, mobileJson } from '@/lib/server/mobile-response';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const { user } = await requireMobileSession(request);
    return mobileJson(await readMobileInbox(user, request.nextUrl.searchParams));
  } catch (error) {
    return mobileFailure(error);
  }
}
