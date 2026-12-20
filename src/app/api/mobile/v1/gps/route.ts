import {NextRequest} from 'next/server';
import {MobileError,requireMobileSession} from '@/lib/server/mobile-session';
import {readMobileGps} from '@/lib/server/mobile-gps';
import {mobileFailure,mobileJson} from '@/lib/server/mobile-response';
import { hasPermission } from '@/lib/management/permissions';
import { withMobileData } from '@/lib/server/mobile-context';
import { himotoPool } from '@/lib/server/himoto-database';
import { readSelectedVehicleGps, selectedVehicleIds } from '@/lib/server/selected-vehicle-gps';
export const runtime='nodejs';
export async function GET(request:NextRequest) {
  try{
    const {user}=await requireMobileSession(request);
    const values=request.nextUrl.searchParams.get('vehicle_ids');
    if(values!==null){
      if(!hasPermission(user,'contracts.read')||!hasPermission(user,'vehicles.read'))throw new MobileError('Tài khoản chưa có quyền xem định vị xe.',403,'FORBIDDEN');
      let ids;
      try{ids=selectedVehicleIds(values);}catch{throw new MobileError('Chọn từ 1 đến 50 xe hợp lệ.');}
      return mobileJson(await withMobileData(user,'',()=>readSelectedVehicleGps(himotoPool,ids)));
    }
    return mobileJson(await readMobileGps(user,request));
  }
  catch(error){return mobileFailure(error);}
}
