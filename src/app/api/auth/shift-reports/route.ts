import { after,NextRequest,NextResponse } from 'next/server';
import { withAccessRequest } from '@/lib/server/access-request';
import { himotoPool } from '@/lib/server/himoto-database';
import { dataAccess } from '@/lib/server/access-context';
import { ShiftRequestError,shiftRequestId } from '@/lib/server/shift-report-requests';
import { listShiftReports,saveShiftReport } from '@/lib/server/shift-report-domain';
import { deliverReportTelegram } from '@/lib/server/report-telegram';
import { failureResponse } from '@/lib/server/public-failure';
import { hasPermission, isAdminAccount } from '@/lib/management/permissions';
import { scheduleAdminGpsPush } from '@/lib/server/gps-audit';
export const runtime='nodejs';
export const maxDuration=300;
export const GET=withAccessRequest(async(request:NextRequest)=>{
  const params=request.nextUrl.searchParams;
  const admin=isAdminAccount(dataAccess.getStore());
  try{return NextResponse.json({data:await listShiftReports(himotoPool,params.get('store_id'),params.get('date'),undefined,params.get('all')==='1',params.get('report_type'),admin)},{headers:{'Cache-Control':'no-store'}});}
  catch(error){return error instanceof ShiftRequestError?NextResponse.json({message:error.message},{status:error.status}):failureResponse('Không tải được báo cáo ca.',error);}
});
export const POST=withAccessRequest(async(request:NextRequest)=>{
  const user=dataAccess.getStore();
  if(!hasPermission(user,'contracts.draft')&&!hasPermission(user,'finance.write'))return NextResponse.json({message:'Không có quyền lập báo cáo.'},{status:403});
  let client;
  try{
    const raw=await request.json(),actor=dataAccess.getStore()!,requestId=shiftRequestId(request.headers);
    client=await himotoPool.connect();await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout='5s'");
    const saved=await saveShiftReport(client,actor,raw,requestId);await client.query('COMMIT');
    if(raw.status==='submitted'){
      after(()=>deliverReportTelegram(`shift:${saved.id}`));
      scheduleAdminGpsPush();
    }
    return NextResponse.json({data:saved});
  }catch(error){
    if(client)await client.query('ROLLBACK').catch(()=>{});
    if(error instanceof ShiftRequestError)return NextResponse.json({message:error.message,code:error.code},{status:error.status});
    const code=(error as {code?:string}).code;
    if(code==='23505')return NextResponse.json({message:'PGD đã có báo cáo cùng loại trong ngày. Mở báo cáo đã có trong danh sách.',code:'SHIFT_REPORT_EXISTS'},{status:409});
    if(code==='55P03')return NextResponse.json({message:'Báo cáo đang được xử lý ở thao tác khác. Chờ vài giây rồi bấm thử lại.'},{status:503});
    if(code)return failureResponse('Chưa lưu được báo cáo.',error);
    return NextResponse.json({message:error instanceof Error&&error.message?error.message:'Thông tin không hợp lệ.'},{status:400});
  }finally{client?.release();}
});
