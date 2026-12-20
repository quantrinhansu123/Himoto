/** Shared role checks for management UI and API (no server-only imports). */

export type PermissionAccount = {
  branch_scoped?:boolean;
  id?: number | string;
  role?: string | null;
  role_slug?: string | null;
  role_id?: string | number | null;
  access_role?: string | null;
  permissions?: string[];
  store_id?: number | null;
  store_kind?: string | null;
  scope_all?: boolean;
  scope_all_revenue?: boolean;
  has_hr_position?: boolean;
  scope_all_operations?: boolean;
};

export const ACCESS_PERMISSIONS = ['contracts.read','contracts.draft','contracts.finalize','contracts.renew','contracts.return','contracts.delete','contracts.settle','customers.read','customers.write','vehicles.read','vehicles.transfer','vehicles.receive','vehicles.write','hr.read','hr.write','finance.read','finance.write','revenue.read','shift.review','calls.work','calls.due','calls.manage','settings.write','attendance.settings','shift_registration.manage','accounts.manage'] as const;
// Settlement is an individual grant for the designated administrator. Creating
// another administrator must not copy that entitlement.
export const ADMIN_PERMISSIONS = ACCESS_PERMISSIONS.filter(permission => permission !== 'contracts.settle');
export type AccessPermission = typeof ACCESS_PERMISSIONS[number];
// These actions are available to every standard authenticated workspace account.
// Restricted telesale_queue accounts NEVER inherit base directory read grants.
export const BASE_WORKSPACE_PERMISSIONS: readonly AccessPermission[] = ['customers.read','vehicles.read','vehicles.transfer','vehicles.receive'];
export const ACCESS_PERMISSION_LABELS:Record<AccessPermission,string>={
  'contracts.delete':'Xóa / ẩn hợp đồng',
  'contracts.settle':'Thanh toán và đóng hợp đồng',
  'contracts.read':'Xem hợp đồng','contracts.draft':'Lập / sửa hợp đồng','contracts.finalize':'Duyệt và phát hành hợp đồng','contracts.renew':'Gia hạn hợp đồng','contracts.return':'Trả / đổi xe',
  'customers.read':'Xem khách hàng','customers.write':'Thêm / sửa khách hàng','vehicles.read':'Xem xe và lịch sử','vehicles.transfer':'Chuyển xe','vehicles.receive':'Nhận xe','vehicles.write':'Thêm / sửa thông tin xe',
  'hr.read':'Xem nhân sự và lịch trực','hr.write':'Quản lý nhân sự, thêm, sửa và xóa ca','finance.read':'Xem sổ quỹ','finance.write':'Thu / chi và quản lý TK ngân hàng, két','settings.write':'Quản lý cấu hình và nhập dữ liệu','accounts.manage':'Quản lý tài khoản và phân quyền',
  'revenue.read':'Xem doanh thu',
  'shift.review':'KTNB đối soát và xác nhận báo cáo cuối ca',
  'calls.work':'Gọi khách hàng theo danh sách',
  'attendance.settings':'Cài đặt chấm công',
  'shift_registration.manage':'Quản lý đăng ký ca',
  'calls.due':'Gọi hợp đồng đến hạn được giao',
  'calls.manage':'Quản lý chia danh sách gọi và kiểm soát mở số',
};
export const ACCESS_ROLES = {
  branch_staff: {label:'Nhân viên cơ sở',permissions:['contracts.read','contracts.draft','contracts.finalize','contracts.renew','contracts.return','customers.read','customers.write','vehicles.read','vehicles.transfer','vehicles.receive','calls.work']},
  branch_manager: {label:'Quản lý cơ sở',permissions:['contracts.read','contracts.draft','contracts.finalize','contracts.renew','contracts.return','customers.read','customers.write','vehicles.read','vehicles.transfer','vehicles.receive','hr.read','hr.write','calls.work','calls.manage','revenue.read']},
  ownership_staff: {label:'Nhân viên thuê sở hữu',permissions:['contracts.read','contracts.draft','contracts.return','customers.read','customers.write','vehicles.read','vehicles.transfer','vehicles.receive','calls.work']},
  ownership_manager: {label:'Quản lý thuê sở hữu',permissions:[...ACCESS_PERMISSIONS]},
  hr: {label:'HCNS',permissions:['hr.read','hr.write']},
  telesale_queue: {label:'Telesale (Chỉ gọi theo danh sách)',permissions:['calls.work','calls.due']},
  headquarters_sales: {label:'Kinh doanh / Telesale · Trụ sở',permissions:['contracts.read','customers.read','vehicles.read','calls.work']},
  headquarters_debt: {label:'Quản lý công nợ · Trụ sở',permissions:['contracts.read','customers.read','vehicles.read','calls.work']},
  accounting: {label:'Kế toán',permissions:['contracts.read','finance.read','finance.write']},
  internal_control: {label:'Kiểm toán nội bộ (KTNB)',permissions:['contracts.read','vehicles.read','finance.read','shift.review']},
  admin: {label:'Quản trị viên',permissions:[...ADMIN_PERMISSIONS]},
} as const;
export type AccessRole = keyof typeof ACCESS_ROLES;
export function isRestrictedCallRole(account:PermissionAccount|null|undefined) {
  return Boolean(account && (account.access_role==='telesale_queue' || account.role==='telesale_queue'));
}
export function restrictedCallPermissions(permissions: readonly unknown[] = []): AccessPermission[] {
  return permissions.includes('calls.due') ? ['calls.work', 'calls.due'] : ['calls.work'];
}
export function canManageAccounts(account:PermissionAccount|null|undefined) {
  return isAdminAccount(account) || isOwnershipManager(account);
}
/** A scoped administrator never acquires the global admin database connection. */
export function isOwnershipManager(account:PermissionAccount|null|undefined) {
  return Boolean(account && !account.branch_scoped && ['ownership_manager','branch_manager'].includes(account.access_role || '') &&
    account.store_kind === 'lease_to_own' && Number(account.store_id) > 0 && account.scope_all === false);
}
export function canSettleContract(account:PermissionAccount|null|undefined) {
  // quanlyvanhanhhimoto, confirmed as chị Thủy's account. The database identity
  // is revalidated on every request; display names and supplied grants are not identities.
  return isOwnershipManager(account) || isAdminAccount(account) && Number(account?.id)===202;
}
/** Explicit recovery entitlement for approved administrators, never arbitrary admins. */
export function canRecoverAccountPasswords(account:PermissionAccount|null|undefined) {
  const id=Number(account?.id);
  return isAdminAccount(account)&&(id===145||id===160||id===202);
}
export function hasWebRevenueAccess(account:PermissionAccount|null|undefined) {
  return !isRestrictedCallRole(account)&&(account?.scope_all_revenue===true||hasPermission(account,'revenue.read'));
}

export function hasMobileRevenueAccess(user:{role?:string|null;permissions?:readonly string[];scopeAllRevenue?:boolean}|null|undefined) {
  if(!user||isRestrictedCallRole({role:user.role}))return false;
  return user.scopeAllRevenue===true||Boolean(user.permissions?.includes('revenue.read'));
}

export function canConfigureMobileAttendance(user:{role?:string|null;permissions?:readonly string[]}|null|undefined) {
  if(!user||isRestrictedCallRole({role:user.role}))return false;
  return Boolean(user.permissions?.includes('attendance.settings')||(user.role==='hr'&&user.permissions?.includes('hr.write')));
}

export function canViewAllRevenueOnWeb(account:PermissionAccount|null|undefined) {
  return hasWebRevenueAccess(account)&&(account?.scope_all===true||account?.scope_all_revenue===true);
}

export function canAdjustIssuedRentalWindow(account:PermissionAccount|null|undefined) {
  return hasPermission(account,'contracts.draft')&&(isAdminAccount(account)||isOwnershipManager(account)||
    ['branch_manager','ownership_manager'].includes(account?.access_role||account?.role||''));
}

export function canGrantRevenuePermission(role:string) {
  return ['admin','ownership_manager','branch_manager','accounting'].includes(role);
}

export function hasPermission(account:PermissionAccount|null|undefined,permission:AccessPermission) {
  if(!account)return false;
  // Restricted telesale_queue accounts are strictly isolated to assigned call queues
  // and never inherit directory reads (customers.read, vehicles.read, contracts.read).
  if(isRestrictedCallRole(account))return restrictedCallPermissions(account.permissions).includes(permission);
  // Account administration and settlement are derived from the verified identity/scope.
  if(permission==='accounts.manage')return canManageAccounts(account);
  if(permission==='contracts.settle')return canSettleContract(account);
  if(isOwnershipManager(account))return true;
  if(permission==='contracts.delete')return isAdminAccount(account)||account.access_role==='accounting'&&Boolean(account.permissions?.includes(permission));
  if(BASE_WORKSPACE_PERMISSIONS.includes(permission))return true;
  if(isAdminAccount(account))return true;
  if(permission==='revenue.read'&&!canGrantRevenuePermission(account.access_role||''))return false;
  if(account.permissions)return account.permissions.includes(permission);
  return (account.role==='ke-toan'||account.role_slug==='ke-toan')&&['contracts.read','finance.read','finance.write'].includes(permission);
}

export function canWorkCallQueue(account:PermissionAccount|null|undefined) {
  if(!account)return false;
  return hasPermission(account,'calls.work')||canWorkDueCallQueue(account);
}
export function canWorkDueCallQueue(account:PermissionAccount|null|undefined) {
  return hasPermission(account,'calls.due')||hasPermission(account,'contracts.read');
}
export function canManageCallQueue(account:PermissionAccount|null|undefined) {
  if(!account||isRestrictedCallRole(account))return false;
  return hasPermission(account,'calls.manage')||isAdminAccount(account)||isOwnershipManager(account)||
    (account.access_role==='branch_manager'||account.role==='branch_manager')&&hasPermission(account,'contracts.read');
}

export function isAdminAccount(account: PermissionAccount | null | undefined) {
  if (!account) return false;
  return account.access_role === 'admin' || (!account.access_role && (Number(account.role_id) === 1 || account.role === 'admin' || account.role_slug === 'quan-tri-vien'));
}

export function contractIssuedEditBlockReason(account: PermissionAccount | null | undefined) {
  if (isAdminAccount(account) || hasPermission(account, 'contracts.draft')) return null;
  return account ? 'Tài khoản chưa được cấp quyền Lập / sửa hợp đồng.' : 'Đăng nhập để sửa hợp đồng.';
}

export function canReviewAttendance(account: PermissionAccount | null | undefined) {
  return account?.has_hr_position === true && hasPermission(account, 'hr.read');
}

/** Sổ quỹ / thanh toán hợp đồng: chỉ kế toán và quản trị viên. */
export function canRecordContractPayment(account: PermissionAccount | null | undefined) {
  if (!account) return false;
  return hasPermission(account,'finance.write');
}

export type CrossStoreOperation = 'customers.write' | 'contracts.renew' | 'finance.write';

export function canOperateAcrossStores(account: PermissionAccount | null | undefined, permission: CrossStoreOperation) {
  return account?.scope_all_operations === true && hasPermission(account, permission);
}

export function canCollectContractDebt(account: PermissionAccount | null | undefined) {
  return canSettleContract(account) || canOperateAcrossStores(account, 'finance.write');
}

export function canSendDebtReminder(account:PermissionAccount|null|undefined) {
  return hasPermission(account,'contracts.read')&&(hasPermission(account,'contracts.draft')||hasPermission(account,'finance.write'));
}

/** Private, read-only report granted to quanlyvanhanh and quantri.
 * This is an individual entitlement; administrators do not inherit it.
 * The API applies it to the authenticated database user, never request input.
 */
export function canViewOwnedFleetRevenue(account:PermissionAccount|null|undefined) {
  return isAdminAccount(account)&&(account?.id===145||account?.id===160);
}
function hasHrWriteRole(account: Pick<PermissionAccount, 'access_role' | 'role' | 'permissions'> | null | undefined) {
  return (account?.access_role ?? account?.role) === 'hr' && account?.permissions?.includes('hr.write') === true;
}
export function canExportAttendance(account: PermissionAccount | null | undefined) {
  return account?.has_hr_position === true && (isAdminAccount(account) || account.permissions?.includes('attendance.export') === true);
}
function hasAttendanceNoteGrant(account: PermissionAccount | null | undefined) {
  return hasHrWriteRole(account) || account?.permissions?.includes('attendance.note') === true;
}
export function canNoteAttendance(account: PermissionAccount | null | undefined) {
  return account?.has_hr_position === true && (isAdminAccount(account) || hasAttendanceNoteGrant(account));
}
export function canConfigureAttendance(account: PermissionAccount | null | undefined) {
  return hasHrWriteRole(account) || hasPermission(account,'attendance.settings');
}
export function canManageShiftRegistration(account: PermissionAccount | null | undefined) {
  return account?.has_hr_position === true || hasHrWriteRole(account) || hasPermission(account,'shift_registration.manage');
}
/** HCNS / admin duyệt mọi cơ sở; quản lý cơ sở (trưởng phòng giao dịch) chỉ duyệt nhân viên cơ sở của mình. */
export function canApproveShiftChange(account: PermissionAccount | null | undefined) {
  if (!account) return false;
  if (canManageShiftRegistration(account)) return true;
  return (account.access_role ?? account.role) === 'branch_manager' && Number(account.store_id) > 0 && hasPermission(account,'hr.write');
}
/** Trả về phạm vi duyệt: 'all' hoặc mã cơ sở; null nếu không có quyền duyệt. */
export function shiftChangeApprovalScope(account: PermissionAccount | null | undefined): 'all' | number | null {
  if (!account || !canApproveShiftChange(account)) return null;
  if (isAdminAccount(account) || canLockShiftRegistration(account) || account.scope_all === true) return 'all';
  return Number(account.store_id) > 0 ? Number(account.store_id) : null;
}
export function canLockShiftRegistration(account: PermissionAccount | null | undefined) {
  return isAdminAccount(account) || (account?.scope_all === true && (hasHrWriteRole(account) || hasPermission(account,'shift_registration.manage')));
}
