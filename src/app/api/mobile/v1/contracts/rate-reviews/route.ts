import type {NextRequest} from 'next/server';
import {isAdminAccount} from '@/lib/management/permissions';
import {mobileFailure,mobileJson} from '@/lib/server/mobile-response';
import {MobileError,requireMobileSession} from '@/lib/server/mobile-session';
import {readOverdueRateReviews} from '@/lib/server/overdue-rate-reviews';

export const runtime='nodejs';

export async function GET(request:NextRequest) {
  try {
    const {user}=await requireMobileSession(request);
    if(!isAdminAccount(user)) {
      throw new MobileError('Chỉ quản trị viên được xem cảnh báo đơn giá.',403,'FORBIDDEN');
    }
    return mobileJson(await readOverdueRateReviews());
  } catch(error) {
    return mobileFailure(error);
  }
}
