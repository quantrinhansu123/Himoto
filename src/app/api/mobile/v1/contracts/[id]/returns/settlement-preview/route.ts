import {returnTiming} from '@/lib/server/return-timing';
import {NextRequest} from 'next/server';
import {requireMobileSession} from '@/lib/server/mobile-session';
import {readMobileReturnSettlementPreview} from '@/lib/server/mobile-return-settlement';
import {mobileFailure,mobileJson} from '@/lib/server/mobile-response';
export const runtime='nodejs';
export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}) {
  const timing=returnTiming(request,'mobile-settle');
  try{
    const {user}=await requireMobileSession(request),{id}=await params;
    timing.mark('auth');
    const result=await readMobileReturnSettlementPreview(user,id,request);
    timing.mark('settle');
    return timing.finish(mobileJson(result));
  }catch(error){return timing.finish(mobileFailure(error));}
}
