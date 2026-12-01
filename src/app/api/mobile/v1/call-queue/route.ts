import type { NextRequest } from 'next/server';
import { requireMobileSession } from '@/lib/server/mobile-session';
import { mobileFailure, mobileJson } from '@/lib/server/mobile-response';
import { handleWorkspaceRead, mapMobileCallError } from '@/lib/server/call-queue-http';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  try {
    const { user } = await requireMobileSession(request);
    try {
      return mobileJson(await handleWorkspaceRead(user, request.nextUrl.searchParams));
    } catch (error) {
      mapMobileCallError(error);
    }
  } catch (error) {
    return mobileFailure(error);
  }
}
