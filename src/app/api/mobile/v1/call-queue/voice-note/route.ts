import type { NextRequest } from 'next/server';
import { requireMobileSession } from '@/lib/server/mobile-session';
import { mobileFailure, mobileJson } from '@/lib/server/mobile-response';
import { handleVoiceNote, mapMobileCallError } from '@/lib/server/call-queue-http';

export const runtime = 'nodejs';
export const maxDuration = 45;

export async function POST(request: NextRequest) {
  try {
    const { user } = await requireMobileSession(request);
    try {
      return mobileJson(await handleVoiceNote(user, request));
    } catch (error) {
      mapMobileCallError(error);
    }
  } catch (error) {
    return mobileFailure(error);
  }
}
