import {after,NextRequest} from 'next/server';
import {requireMobileSession} from '@/lib/server/mobile-session';
import {readMobileContractTelegram,readMobileDeliveryProgress,writeMobileContractTelegram} from '@/lib/server/mobile-telegram';
import {mobileJson,mobileFailure} from '@/lib/server/mobile-response';
import {dispatchContractNotifications} from '@/lib/server/contract-notifications';
import {dispatchTelegramRetractions} from '@/lib/server/telegram-retractions';
export const runtime='nodejs';
export const maxDuration=300;
type Context={params:Promise<{id:string}>};
export async function GET(request:NextRequest,context:Context){try{const{user}=await requireMobileSession(request),{id}=await context.params;
  if(request.nextUrl.searchParams.get('progress')==='1'){
    const data=await readMobileDeliveryProgress(user,id);
    if(data.active.some(e=>e.status==='pending'
        ? !(Date.parse(e.delivery_retry_at||'')>Date.now())
        : !e.delivery_updated_at || Date.now()-Date.parse(e.delivery_updated_at)>300000))
      after(async()=>{await dispatchContractNotifications(undefined,1,undefined,[Number(id)]);});
    return mobileJson(data);
  }
  const state=await readMobileContractTelegram(user,id);const pending=state.events.some(event=>event.status==='pending'||event.status==='sending');const retracting=state.events.some(event=>event.status==='retracting'||Boolean(event.deliveries?.some(d=>d.retraction_state==='pending'||d.retraction_state==='processing')));if(pending||retracting)after(async()=>{if(retracting&&!pending)await dispatchTelegramRetractions(undefined,1,undefined,[Number(id)]);else await dispatchContractNotifications(undefined,1,undefined,[Number(id)]);});return mobileJson(state);}catch(error){return mobileFailure(error);}}
export async function POST(request:NextRequest,context:Context){try{const{user}=await requireMobileSession(request),{id}=await context.params,value=await writeMobileContractTelegram(user,id,request);if(value.action!=='update_summary')after(async()=>{if(value.action==='retract')await dispatchTelegramRetractions(undefined,1,undefined,[Number(id)]);else await dispatchContractNotifications(undefined,1,undefined,[Number(id)]);});return mobileJson(value);}catch(error){return mobileFailure(error);}}
