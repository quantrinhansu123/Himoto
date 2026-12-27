import 'server-only';
import type { SessionUser } from './management-session';
import { hasPermission } from '@/lib/management/permissions';
import { himotoPool } from './himoto-database';
import { withMobileReadData } from './mobile-context';
import { MobileError } from './mobile-session';
import { readOperationsSummary } from './page-summaries';
import type { MobileOperations } from '../../../shared/mobile-operations';
export function readMobileOperations(user:SessionUser,params:URLSearchParams):Promise<MobileOperations>{
  if(!hasPermission(user,'contracts.read'))throw new MobileError('Không có quyền xem thao tác hợp đồng.',403,'FORBIDDEN');
  for(const key of params.keys()){
    if(key!=='store_id'||params.getAll(key).length!==1)throw new MobileError('Bộ lọc vận hành không hợp lệ.');
  }
  const store=params.get('store_id')||null;
  if(store!==null&&!/^[1-9]\d{0,14}$/.test(store))throw new MobileError('Cơ sở vận hành không hợp lệ.');
  return withMobileReadData(user,'',async()=>{
    const client=await himotoPool.connect();
    try {
      // One scoped statement supplies both counts and labels from the same snapshot.
      const raw=await readOperationsSummary(client,store,true);
      const stores=raw.stores.map(row=>({
        storeId:row.store_id==null?null:Number(row.store_id),
        storeName:String(row.store_name||'Chưa phân cơ sở'),
        active:row.active,overdue:row.overdue,
      }));
      return {stores,active:stores.reduce((sum,row)=>sum+row.active,0),overdue:stores.reduce((sum,row)=>sum+row.overdue,0)};
    } finally {client.release();}
  });
}
