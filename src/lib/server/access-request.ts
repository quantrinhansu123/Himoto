import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { canLockShiftRegistration, canManageShiftRegistration, hasPermission, hasWebRevenueAccess, canViewAllRevenueOnWeb, canSettleContract, isRestrictedCallRole, type AccessPermission } from '@/lib/management/permissions';
import { dataAccess, withCrossStoreOperation } from './access-context';
import { SESSION_COOKIE, sameOrigin, userFromSession, readSessionUser, withVerifiedRequestSession, type SessionUser } from './management-session';
import { failureResponse } from './public-failure';
import { isSupplementalPhotoSlot,photoBaseSlot } from '@/lib/management/photo-slot-groups';
import { canWriteCrossStoreCollectionFollowup } from '@/lib/management/collection-report';

const crossStoreReadPath = /^\/api\/auth\/(?:stores|order\/car-rental|battery-contracts|customers|vehicles|vehicle\/vehicles|gps|shift-reports|dashboard|rental-revenue|staff-sales|cashbook|hr\/staff|contract-staff|debt-reminders)(?:\/|$)/;

function crossStoreOperation(path: string, method: string) {
  if (method === 'PATCH' && /^\/api\/auth\/customers\/[1-9]\d{0,14}(?:\/blacklist)?$/.test(path)) return 'customers.write';
  if (method === 'POST' && /^\/api\/auth\/order\/car-rental\/[1-9]\d{0,14}\/renewals$/.test(path)) return 'contracts.renew';
  if ((method === 'GET' || method === 'PUT') && /^\/api\/auth\/record-photos\/contracts\/[1-9]\d{0,14}\/renewal-[1-9]\d{0,14}-(?:[1-9]\d{0,14}|document-[1-9]\d{0,14})(?:-extra-[1-9]\d{0,14})?$/.test(path)) return 'contracts.renew';
}

export function requestPermission(path:string,method:string,action='',summary?:string|null):AccessPermission|null {
  if(method==='DELETE'&&/^\/api\/auth\/order\/car-rental\/[1-9]\d{0,14}\/draft$/.test(path))return null; // Handler separates scoped draft hiding from privileged deletion.
  if(method==='DELETE'&&(path.includes('/order/car-rental/')||path==='/api/auth/bulk-delete/contracts'))return 'contracts.delete';
  if(path.includes('/record-photos/')){const slot=path.split('/').at(-1)!;if(isSupplementalPhotoSlot(slot))path=path.slice(0,-slot.length)+photoBaseSlot(slot);}
  const read=method==='GET';
  if(path==='/api/auth/guide-faq')return null; // Authenticated shared guide; answer permission is checked in the handler.
  if(path.startsWith('/api/auth/call-queue'))return null; // Call-queue handlers enforce calls.work / calls.manage / restricted telesale scope.
  if(path==='/api/auth/deposit-refunds')return null; // Each action checks the finance or branch-return permission.
  if(path.startsWith('/api/auth/attendance'))return null; // Self-service; handler enforces actor and HR branch scope.
  if(path.startsWith('/api/auth/shift-reports'))return 'contracts.read';
  if(path.startsWith('/api/auth/accounts'))return 'accounts.manage';
  if(path==='/api/auth/password')return null;
  if(path==='/api/auth/store-directory')return null;
  if(path==='/api/auth/contract-staff')return 'contracts.read';
  if(path==='/api/auth/contract-telegram-pending')return 'contracts.read';
  if(path.startsWith('/api/auth/integrations'))return 'settings.write';
  if(path==='/api/auth/gps/debts')return read?'contracts.read':'contracts.draft';
  if(path.startsWith('/api/auth/gps'))return path.endsWith('/refresh')||read?'vehicles.read':'settings.write';
  if(path==='/api/auth/debt-reminders'||path.endsWith('/debt-reminder'))return 'contracts.read';
  if(path.includes('/sepay/settings'))return read?'finance.read':'settings.write';
  if(path.includes('/payment-intents')||path.includes('/payment-events'))return read?'contracts.read':'contracts.draft';
  if(path.includes('/photo-uploads'))return null;
  if(path.includes('/photo-ocr'))return action==='vehicle_registration'?'vehicles.write':'customers.write';
  if(path.endsWith('/telegram'))return path.includes('/vehicles/')?'vehicles.read':'contracts.read'; // Mutation checks the selected operation permission inside the handler.
  if(path.endsWith('/battery-swaps'))return read?'contracts.read':'contracts.renew';
  if(path.includes('/battery-contracts/')&&path.endsWith('/actions'))return read?'contracts.read':action==='return'?'contracts.return':'contracts.renew';
  if(path.endsWith('/reservation-no-show'))return 'contracts.finalize';
  if(path.endsWith('/reservation')&&!read)return 'contracts.draft';
  if(method==='POST'&&/^\/api\/auth\/record-photos\/contracts\/[1-9]\d{0,14}$/.test(path))return 'contracts.draft';
  // Xem / gắn / gỡ ảnh hồ sơ trên web: mọi tài khoản đã đăng nhập.
  if(path.includes('/record-photos/'))return null;
  if(path.includes('/bulk-delete/staff'))return read?'hr.read':'hr.write';
  if(path.includes('/bulk-delete/')||path.includes('/import')||path.includes('/match-stores')||path.includes('/backups')||path.includes('/reset')||path.includes('/contract-types'))return read?'contracts.read':'settings.write';
  if(path.includes('/stores/managers'))return 'contracts.read';
  if(path.includes('/stores'))return read?'contracts.read':'settings.write';
  if(path==='/api/auth/duty-roster/registrations'||(path==='/api/auth/duty-roster'&&method==='GET'))return null;
  if(path.includes('/hr/staff')||path.includes('/duty-roster'))return read?'hr.read':'hr.write';
  if(path.includes('/cashbook')||path.includes('/banks')||path.includes('/cash'))return read?'finance.read':'finance.write';
  if(path.includes('/customers/'))return read?'customers.read':'customers.write';
  if(path==='/api/auth/customers')return read?'customers.read':'customers.write';
  if(path.includes('/vehicles/')&&path.endsWith('/actions'))return action==='transfer'||action==='cancel'?'vehicles.transfer':action==='receive'||action==='reject'?'vehicles.receive':'vehicles.write';
  if(path.includes('/vehicle/')||path.includes('/vehicles'))return read?'vehicles.read':'vehicles.write';
  if(path==='/api/auth/returns/correction')return 'contracts.return';
  if(path.includes('/returns'))return read?'contracts.read':'contracts.return';
  if(path.includes('/staff-sales')||path==='/api/auth/dashboard'||path.startsWith('/api/auth/rental-revenue')||read&&path==='/api/auth/order/car-rental'&&summary==='sales')return 'revenue.read';
  if(path.includes('/order/car-rental/')) {
    if(path.endsWith('/payments/settlement'))return 'contracts.settle';
    if(path.endsWith('/approval'))return read?'contracts.read':'contracts.finalize';
    if(path.endsWith('/receipt-corrections'))return read?'contracts.read':'contracts.draft';
    if(path.endsWith('/rental-terms'))return read?'contracts.read':'contracts.draft';
    if(path.endsWith('/ownership-terms'))return read?'contracts.read':'contracts.draft';
    if(path.endsWith('/renewal-payments'))return 'contracts.renew';
    if(path.endsWith('/lifecycle'))return read?'contracts.read':'contracts.return';
    if(path.endsWith('/refund-qr'))return 'contracts.return';
    if(path.endsWith('/payments'))return read?'contracts.read':action==='swap_fee'?'contracts.return':'finance.write';
    if(path.endsWith('/finalize')||path.endsWith('/handover'))return 'contracts.finalize';
    if(path.endsWith('/profile')&&!read)return 'contracts.draft';
    if(path.endsWith('/renewals'))return 'contracts.renew';
  }
  if(path.includes('/order/car-rental')||path.includes('/battery-contracts'))return read?'contracts.read':'contracts.draft';
  return 'settings.write'; // New endpoints fail closed until explicitly assigned.
}
export function withAccessRequest<C>(handler:(request:NextRequest,context:C)=>Promise<Response>|Response) {
  return withAccessUser<C>((request, context)=>handler(request,context));
}
export function withAccessUser<C>(handler:(request:NextRequest,context:C,user:SessionUser)=>Promise<Response>|Response) {
  return async(request:NextRequest,context:C):Promise<Response>=>{
    if(request.method!=='GET'&&!sameOrigin(request))return NextResponse.json({status:'error',message:'Yêu cầu không hợp lệ.'},{status:403,headers:{'Cache-Control':'private, no-store'}});
    const token=request.cookies.get(SESSION_COOKIE)?.value;
    let user;
    try {
      try { user=await (request.method==='GET'?readSessionUser:userFromSession)(token); }
      catch(error) {
        if(request.method!=='GET')throw error;
        user=await readSessionUser(token);
      }
    }catch(error) {
      return failureResponse('Không xác thực được phiên đăng nhập do lỗi kết nối DB. Vui lòng thử lại.',error,503);
    }
    if(!user)return NextResponse.json({status:'error',message:'Phiên đăng nhập đã hết hạn.'},{status:401,headers:{'Cache-Control':'private, no-store'}});
    if (isRestrictedCallRole(user) && !/^\/api\/auth\/call-queue(?:\/|$)/.test(request.nextUrl.pathname) &&
        request.nextUrl.pathname !== '/api/auth/password' &&
        !['/api/auth/attendance/shift-registration', '/api/auth/attendance/shift-change-requests'].includes(request.nextUrl.pathname) &&
        !(request.method === 'GET' && ['/api/auth/stores', '/api/auth/store-directory', '/api/auth/duty-roster/registrations'].includes(request.nextUrl.pathname))) {
      return NextResponse.json({status:'error',message:'Tài khoản chỉ có quyền làm việc trong hàng đợi gọi khách.'},{status:403,headers:{'Cache-Control':'private, no-store'}});
    }
    let operation='';
    if(request.method!=='GET'&&(request.nextUrl.pathname.endsWith('/actions')||/^\/api\/auth\/order\/car-rental\/[1-9]\d{0,14}\/lifecycle$/.test(request.nextUrl.pathname))) {
      try {operation=String((await request.clone().json()).action||'');}catch {return NextResponse.json({status:'error',message:'Thao tác không hợp lệ.'},{status:400});}
    }
    if(operation==='close_bad_debt'&&!canSettleContract(user))return NextResponse.json({status:'error',message:'Tài khoản chưa có quyền đóng hợp đồng.'},{status:403});
    const vehiclePhoto=request.nextUrl.pathname.match(/\/record-photos\/vehicles\/([1-9]\d{0,14})(?:\/|$)/);
    const vehicleAction=request.nextUrl.pathname.match(/^\/api\/auth\/vehicles\/([1-9]\d{0,14})\/actions$/);
    const transfer_vehicle_id=vehiclePhoto?.[1]||(['transfer','receive','reject','cancel'].includes(operation)?vehicleAction?.[1]:'')||'';
    if(vehiclePhoto)operation='transfer';
    // Fleet / GPS reads unlock every store's vehicles for the request only.
    // Never flip scope_all: contracts, customers and money stay branch-scoped.
    if(request.method==='GET'&&(!user.branch_scoped||request.nextUrl.pathname==='/api/auth/vehicles/transfers')&&(request.nextUrl.pathname==='/api/auth/vehicle/vehicles'||request.nextUrl.pathname==='/api/auth/vehicles/transfers'||request.nextUrl.pathname==='/api/auth/vehicles/inventory'||request.nextUrl.pathname==='/api/auth/gps'||/^\/api\/auth\/vehicles\/[1-9]\d{0,14}\/history$/.test(request.nextUrl.pathname)))operation='fleet_read';
    const permission=requestPermission(request.nextUrl.pathname,request.method,request.nextUrl.pathname==='/api/auth/photo-ocr'?request.headers.get('x-photo-kind')||'':request.nextUrl.pathname.endsWith('/payments')&&request.nextUrl.searchParams.has('swap_fee')?'swap_fee':operation,request.nextUrl.searchParams.get('summary'));
    const revenueRead=request.method==='GET'&&permission==='revenue.read';
    // Own branch option list is required for every workspace role; mutation remains an admin setting.
    const branchOptions=request.method==='GET'&&request.nextUrl.pathname==='/api/auth/stores';
    const composerStaff=request.method==='GET'&&request.nextUrl.pathname==='/api/auth/hr/staff'&&request.nextUrl.searchParams.has('store_id')&&hasPermission(user,'contracts.read');
    const lifecycleSettlement=request.method==='POST'&&operation==='settle'&&/^\/api\/auth\/order\/car-rental\/[1-9]\d{0,14}\/lifecycle$/.test(request.nextUrl.pathname)&&hasPermission(user,'contracts.read')&&hasPermission(user,'finance.write');
    const renewalPaymentCorrection=request.method==='PATCH'&&/^\/api\/auth\/order\/car-rental\/[1-9]\d{0,14}\/renewal-payments$/.test(request.nextUrl.pathname)&&hasPermission(user,'contracts.read')&&hasPermission(user,'finance.write');
    const receiptCorrection=request.method==='PATCH'&&/^\/api\/auth\/order\/car-rental\/[1-9]\d{0,14}\/receipt-corrections$/.test(request.nextUrl.pathname)&&hasPermission(user,'contracts.read')&&hasPermission(user,'finance.write');
    if(!branchOptions&&!composerStaff&&!lifecycleSettlement&&!renewalPaymentCorrection&&!receiptCorrection&&permission&&!(revenueRead?hasWebRevenueAccess(user):hasPermission(user,permission)))return NextResponse.json({status:'error',message:'Tài khoản không có quyền thực hiện thao tác này.'},{status:403,headers:{'Cache-Control':'private, no-store'}});
    if(revenueRead&&!canViewAllRevenueOnWeb(user)){
      const store=request.nextUrl.searchParams.get('store_id');
      if(store&&store!=='all'&&store!==String(user.store_id))return NextResponse.json({status:'error',message:'Cơ sở nằm ngoài phạm vi xem doanh thu.'},{status:403});
    }
    try {
      // HR permissions govern access to the duty roster. Within that endpoint
      // only, allow assigned HR users to work across branches instead of
      // silently filtering stores and staff to their account's home branch.
      const dutyRoster=hasPermission(user,'hr.read')&&!user.branch_scoped&&request.nextUrl.pathname.startsWith('/api/auth/duty-roster');
      const registrations=request.nextUrl.pathname==='/api/auth/duty-roster/registrations';
      const allDutyStores=registrations ? request.method === 'GET' || canLockShiftRegistration(user) || !canManageShiftRegistration(user) : dutyRoster;
      const leaderContractRead = user.scope_all_contracts_read === true && permission === 'contracts.read' &&
        /^\/api\/auth\/order\/car-rental(?:\/|$)/.test(request.nextUrl.pathname);
      const crossStoreRead = request.method === 'GET' && !user.scope_all && (revenueRead
        ? user.scope_all_revenue === true
        : (leaderContractRead || user.scope_all_read === true && crossStoreReadPath.test(request.nextUrl.pathname)) &&
          !/\/(?:refresh|backups|import|telegram)(?:\/|$)/.test(request.nextUrl.pathname));
      const crossStoreNote = request.method === 'PATCH' && request.nextUrl.pathname === '/api/auth/order/car-rental/followups' && canWriteCrossStoreCollectionFollowup(user);
      if(crossStoreNote)operation='collection_note';
      return await withVerifiedRequestSession(token, user, () =>
        dataAccess.run({...user,store_id:allDutyStores?null:user.store_id??null,scope_all:allDutyStores||user.scope_all===true||crossStoreRead||crossStoreNote,cross_store_read:crossStoreRead,operation:(dutyRoster||registrations)?'duty_roster':operation,transfer_vehicle_id},()=>
          withCrossStoreOperation(crossStoreOperation(request.nextUrl.pathname,request.method),()=>handler(request,context,user))));
    } catch (error) {
      return failureResponse('Không thực hiện được thao tác.', error);
    }
  };
}
