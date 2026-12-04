import { NextRequest } from 'next/server';
import { requireMobileSession } from '@/lib/server/mobile-session';
import { readMobileClientErrors, recordMobileClientError } from '@/lib/server/mobile-client-errors';
import { mobileBody } from '@/lib/server/mobile-writes';
import { mobileFailure, mobileJson } from '@/lib/server/mobile-response';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const { user } = await requireMobileSession(request);
    return mobileJson(await readMobileClientErrors(user));
  } catch (error) {
    return mobileFailure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const { user } = await requireMobileSession(request);
    const body = await mobileBody(request, 16384);
    return mobileJson(await recordMobileClientError(user, body));
  } catch (error) {
    return mobileFailure(error);
  }
}
