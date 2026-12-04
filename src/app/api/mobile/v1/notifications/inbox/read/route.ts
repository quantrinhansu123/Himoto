import { NextRequest } from 'next/server';
import { requireMobileSession } from '@/lib/server/mobile-session';
import { markMobileNotificationsRead } from '@/lib/server/mobile-notification-inbox';
import { mobileBody } from '@/lib/server/mobile-writes';
import { mobileFailure, mobileJson } from '@/lib/server/mobile-response';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const { user } = await requireMobileSession(request);
    const body = await mobileBody(request, 4096);
    return mobileJson(await markMobileNotificationsRead(user, body));
  } catch (error) {
    return mobileFailure(error);
  }
}
