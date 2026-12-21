import type { NextRequest } from 'next/server';
import { requireMobileSession } from '@/lib/server/mobile-session';
import { mobileFailure, mobileJson } from '@/lib/server/mobile-response';
import { mobilePhotoBatch } from '@/lib/server/mobile-photo-batch';

export const runtime='nodejs';
export const maxDuration=90;
export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}) {
  try {
    const {user}=await requireMobileSession(request);
    return mobileJson(await mobilePhotoBatch(user,(await params).id,request));
  } catch(error){return mobileFailure(error);}
}
