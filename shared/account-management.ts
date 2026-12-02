import { ADMIN_PERMISSIONS,ACCESS_PERMISSIONS,ACCESS_ROLES,canGrantRevenuePermission,restrictedCallPermissions,type AccessRole } from './access-permissions';
import { validateNewPassword } from './account-password-validation';
export class AccountAccessError extends Error {constructor(message:string,public status=400){super(message);}}
export const branchGrantRoles = ['branch_staff','branch_manager','accounting'] as const;
export type BranchGrants = Record<string,string[]>;
export function parseBranchGrants(raw:unknown,role:string):BranchGrants|undefined {
  if(raw===undefined)return;
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new AccountAccessError('Danh sách quyền theo cơ sở không hợp lệ.');
  const entries=Object.entries(raw);
  if(entries.length>100||entries.length&&!branchGrantRoles.some(value=>value===role))throw new AccountAccessError('Vai trò này không hỗ trợ phân quyền riêng theo nhiều cơ sở.');
  return Object.fromEntries(entries.map(([store,grants])=>{
    if(!/^[1-9]\d{0,14}$/.test(store)||!Array.isArray(grants)||grants.some(grant=>
      !ACCESS_PERMISSIONS.includes(grant)||['accounts.manage','contracts.settle'].includes(grant)||
      grant==='contracts.delete'&&role!=='accounting'||grant==='revenue.read'&&!canGrantRevenuePermission(role))){
      throw new AccountAccessError('Quyền theo cơ sở không hợp lệ.');
    }
    return [store,[...new Set(grants)].sort()];
  }));
}
export interface AccountValues {name:string;login_name:string;password:string;access_role:AccessRole;store_id:number|null;scope_all:boolean;scope_all_revenue?:boolean;permissions:string[];enabled:boolean;store_grants?:BranchGrants}
export function parseAccountValues(raw:unknown,creating:boolean):AccountValues {
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new AccountAccessError('Thông tin tài khoản không hợp lệ.');
  const body=raw as Record<string,unknown>,name=String(body.name||'').trim(),login=String(body.login_name||'').trim().toLowerCase(),role=String(body.access_role||''),password=typeof body.password==='string'?body.password:'';
  if(!name||name.length>191||(!creating||login)&&!/^[a-z0-9._-]{3,80}$/.test(login)||!Object.hasOwn(ACCESS_ROLES,role))throw new AccountAccessError('Kiểm tra tên, tài khoản (3–80 ký tự, không dấu) và vai trò.');
  if(body.password!==undefined&&typeof body.password!=='string')throw new AccountAccessError('Mật khẩu chưa hợp lệ.');
  if(password)validateNewPassword(password);
  const scopeAll=role==='ownership_manager'?false:role==='admin'||role==='headquarters_sales'||role==='headquarters_debt'||body.scope_all===true,store=scopeAll||body.store_id==null||body.store_id===''?null:Number(body.store_id);
  if(store!==null&&(!Number.isSafeInteger(store)||store<1)||!scopeAll&&store===null&&(body.enabled!==false||role==='ownership_manager'))throw new AccountAccessError('Chọn cơ sở trước khi cho phép đăng nhập.');
  if(body.scope_all_revenue!==undefined&&typeof body.scope_all_revenue!=='boolean')throw new AccountAccessError('Quyền xem doanh thu tất cả cơ sở không hợp lệ.');
  if(body.scope_all_revenue===true&&role==='telesale_queue')throw new AccountAccessError('Vai trò Telesale chỉ gọi theo danh sách không được xem doanh thu.');
  if(typeof body.enabled!=='boolean'||!Array.isArray(body.permissions)||body.permissions.some(p=>!ACCESS_PERMISSIONS.includes(p)))throw new AccountAccessError('Quyền hoặc trạng thái tài khoản không hợp lệ.');
  if(body.permissions.includes('revenue.read')&&(!canGrantRevenuePermission(role)||role==='accounting'&&scopeAll))throw new AccountAccessError('Chỉ quản lý và kế toán được cấp quyền xem doanh thu. Với kế toán, chọn cơ sở cần đối soát.');
  if(body.permissions.includes('contracts.delete')&&!['admin','accounting','ownership_manager','branch_manager'].includes(role))throw new AccountAccessError('Chỉ Admin, quản lý thuê sở hữu hoặc kế toán được cấp quyền xóa hợp đồng.');
  const branchGrants=parseBranchGrants(body.store_grants,role);
  if(branchGrants&&Object.keys(branchGrants).length&&(scopeAll||!store||!Object.hasOwn(branchGrants,String(store))))throw new AccountAccessError('Chọn cơ sở mặc định trong các cơ sở được cấp quyền.');
  return {name,login_name:login,password,access_role:role as AccessRole,store_id:store,scope_all:scopeAll,permissions:role==='admin'?[...ADMIN_PERMISSIONS]:role==='ownership_manager'?[...ACCESS_PERMISSIONS]:role==='telesale_queue'?restrictedCallPermissions(body.permissions):branchGrants?.[String(store)]??[...new Set(body.permissions.filter(permission=>permission!=='accounts.manage'&&permission!=='contracts.settle'))] as string[],enabled:body.enabled,...(body.scope_all_revenue===undefined?{}:{scope_all_revenue:body.scope_all_revenue}),...(branchGrants===undefined?{}:{store_grants:branchGrants})};
}
