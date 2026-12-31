import { after,NextRequest } from "next/server";
import { requireMobileSession } from "@/lib/server/mobile-session";
import { mobileJson,mobileFailure } from "@/lib/server/mobile-response";
import { mobileBatteryTelegram } from "@/lib/server/mobile-battery";
import { mobileBody } from "@/lib/server/mobile-writes";
import { MobileError } from "@/lib/server/mobile-session";
import { dispatchContractNotifications } from "@/lib/server/contract-notifications";
export const runtime="nodejs";
export const maxDuration=300;
const DISPATCH_BUDGET_MS=240_000;
type Context={params:Promise<{id:string}>};
async function handle(request:NextRequest,context:Context,writing:boolean){const deadline=Date.now()+DISPATCH_BUDGET_MS;try{const{user}=await requireMobileSession(request),{id}=await context.params;let key=request.nextUrl.searchParams.get('request_id')||'',confirmUnknown=false;if(writing){const body=await mobileBody(request,1024);if(Object.keys(body).some(k=>k!=='request_id'&&k!=='action')||!['send','confirm_unknown'].includes(String(body.action))||typeof body.request_id!=='string')throw new MobileError('Chọn thao tác gửi Telegram pin hợp lệ.');key=body.request_id;confirmUnknown=body.action==='confirm_unknown';}const state=await mobileBatteryTelegram(user,id,key,writing,confirmUnknown);if(writing||['pending','sending'].includes(state.status||''))after(()=>dispatchContractNotifications(undefined,2,undefined,undefined,undefined,deadline,[Number(id)]));return mobileJson(state);}catch(error){return mobileFailure(error);}}
export const GET=(request:NextRequest,context:Context)=>handle(request,context,false);
export const POST=(request:NextRequest,context:Context)=>handle(request,context,true);
