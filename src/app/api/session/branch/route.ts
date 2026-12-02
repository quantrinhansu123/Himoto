import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE,sameOrigin,switchBranchSession } from '@/lib/server/management-session';
import { failureResponse } from '@/lib/server/public-failure';

export async function POST(request:NextRequest) {
  const headers={'Cache-Control':'private, no-store'};
  if(!sameOrigin(request))return NextResponse.json({message:'Yêu cầu không hợp lệ.'},{status:403,headers});
  const input=await request.json().catch(()=>null);
  if(!Number.isSafeInteger(input?.store_id)||input.store_id<1)return NextResponse.json({message:'Cơ sở không hợp lệ.'},{status:400,headers});
  try{
    const session=await switchBranchSession(request.cookies.get(SESSION_COOKIE)?.value,input.store_id);
    if(!session)return NextResponse.json({message:'Cơ sở chưa được cấp quyền hoặc phiên đã hết hạn.'},{status:403,headers});
    const response=NextResponse.json({success:true},{headers});
    response.cookies.set(SESSION_COOKIE,session.token,{httpOnly:true,sameSite:'strict',secure:request.nextUrl.protocol==='https:',path:'/',expires:session.expires});
    return response;
  }catch(error){return failureResponse('Không chuyển được cơ sở. Vui lòng thử lại.',error);}
}
