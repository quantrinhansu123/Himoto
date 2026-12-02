import {NextResponse} from 'next/server';
import {withAccessUser} from '@/lib/server/access-request';
import {isAdminAccount} from '@/lib/management/permissions';
import {ownerDatabase} from '@/lib/server/himoto-database';

export const GET=withAccessUser(async (_request,_context,user)=>{
  const headers={'Cache-Control':'private, no-store'};
  if(!isAdminAccount(user))return NextResponse.json({message:'Chỉ quản trị viên được xem cảnh báo đơn giá.'},{status:403,headers});
  const {rows}=await ownerDatabase.query(`SELECT r.id,r.order_id,r.previous_rate,r.new_rate,r.occurred_at,
    COALESCE(NULLIF(o.contract_number,''),'#'||r.order_id::text) AS code,s.store_name,u.name AS actor
    FROM himoto.management_overdue_rate_reviews r
    JOIN himoto.orders o ON o.id=r.order_id LEFT JOIN himoto.stores s ON s.id=r.store_id
    LEFT JOIN himoto.users u ON u.id=r.actor_id ORDER BY r.occurred_at DESC,r.id DESC LIMIT 20`);
  return NextResponse.json({rows},{headers});
});
