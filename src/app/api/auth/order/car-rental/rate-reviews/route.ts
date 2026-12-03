import {NextResponse} from 'next/server';
import {withAccessUser} from '@/lib/server/access-request';
import {isAdminAccount} from '@/lib/management/permissions';
import {readOverdueRateReviews} from '@/lib/server/overdue-rate-reviews';

export const GET=withAccessUser(async (_request,_context,user)=>{
  const headers={'Cache-Control':'private, no-store'};
  if(!isAdminAccount(user))return NextResponse.json({message:'Chỉ quản trị viên được xem cảnh báo đơn giá.'},{status:403,headers});
  return NextResponse.json(await readOverdueRateReviews(),{headers});
});
