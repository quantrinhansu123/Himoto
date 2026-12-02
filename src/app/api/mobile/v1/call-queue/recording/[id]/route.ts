import type { NextRequest } from 'next/server';
import { requireMobileSession } from '@/lib/server/mobile-session';
import { mobileFailure, mobileJson } from '@/lib/server/mobile-response';
import { callRecordingUrl, uploadCallRecording } from '@/lib/server/call-recording';
import { mapMobileCallError } from '@/lib/server/call-queue-http';

export const runtime='nodejs';
export const maxDuration=40;
type Context={params:Promise<{id:string}>};

async function handle(request:NextRequest,context:Context,write:boolean){
  try {
    const {user}=await requireMobileSession(request);
    const id=Number((await context.params).id);
    try {
      return mobileJson(write?await uploadCallRecording(user,id,request):{url:await callRecordingUrl(user,id)});
    } catch(error){mapMobileCallError(error);}
  } catch(error){return mobileFailure(error);}
}

export const GET=(request:NextRequest,context:Context)=>handle(request,context,false);
export const POST=(request:NextRequest,context:Context)=>handle(request,context,true);
