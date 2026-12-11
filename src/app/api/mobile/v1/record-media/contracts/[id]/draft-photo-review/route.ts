import { NextRequest } from 'next/server';
import { requireMobileSession } from '@/lib/server/mobile-session';
import { mobileBody } from '@/lib/server/mobile-writes';
import { mobileFailure, mobileJson } from '@/lib/server/mobile-response';
import { reviewMobileDraftPhotos } from '@/lib/server/mobile-record-media';

export const runtime = 'nodejs';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { user } = await requireMobileSession(request);
    const { id } = await params;
    const body = await mobileBody(request, 8192);
    return mobileJson(await reviewMobileDraftPhotos(user, id, body.slots));
  } catch (error) {
    return mobileFailure(error);
  }
}
