import { NextResponse } from 'next/server';
import { withAccessUser } from '@/lib/server/access-request';
import { callRecordingUrl, uploadCallRecording } from '@/lib/server/call-recording';
import { mapWebCallError } from '@/lib/server/call-queue-http';

export const runtime='nodejs';
export const maxDuration=40;
type Context={params:Promise<{id:string}>};
const headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'};

export const GET=withAccessUser<Context>(async (_request,context,user)=>{
  try {
    const response=NextResponse.redirect(await callRecordingUrl(user,Number((await context.params).id)));
    for (const [name,value] of Object.entries(headers)) response.headers.set(name,value);
    return response;
  } catch(error) {return mapWebCallError(error,'Không mở được bản ghi cuộc gọi.');}
});

export const POST=withAccessUser<Context>(async (request,context,user)=>{
  try {
    const data=await uploadCallRecording(user,Number((await context.params).id),request);
    return NextResponse.json({status:'success',data},{headers});
  } catch(error) {return mapWebCallError(error,'Không lưu được bản ghi cuộc gọi.');}
});
