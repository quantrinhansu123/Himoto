/**
 * Ma trận phân quyền: Phòng ban -> Chức vụ -> Phân hệ -> Xem | Sửa | Xóa.
 * Không import server-only. Dùng chung cho web, mobile và máy chủ.
 *
 * Nguyên tắc an toàn:
 *  - Quyền hiện hành (management_account_access.permissions) là mặc định; ma trận
 *    rỗng không làm thay đổi bất kỳ quyền nào.
 *  - Ma trận chỉ ghi đè theo chức vụ (allow/deny). Deny luôn thắng allow.
 *  - Ma trận không bao giờ cấp quyền nhạy cảm (NEVER_FROM_MATRIX) và không đổi
 *    phạm vi cơ sở; phạm vi do tài khoản + RLS quyết định.
 *  - Admin và Quản lý thuê sở hữu không bị ma trận thu hẹp/ mở rộng.
 */
import { ACCESS_PERMISSIONS, type AccessPermission } from './access-permissions';

export type MatrixAction = 'view' | 'edit' | 'delete';
export const MATRIX_ACTIONS: readonly MatrixAction[] = ['view', 'edit', 'delete'];
export const MATRIX_ACTION_LABELS: Record<MatrixAction, string> = { view: 'Xem', edit: 'Sửa', delete: 'Xóa' };
export type MatrixEffect = 'allow' | 'deny';
export type MatrixScope = 'Theo cơ sở' | 'Toàn hệ thống' | 'Cá nhân (tự phục vụ)';

export type MatrixCell = {
  /** Các mã quyền hiện hành mà ô này điều khiển. */
  permissions: readonly AccessPermission[];
  scope: MatrixScope;
  /** Thao tác cụ thể (tiếng Việt) để Admin biết ô này mở ra điều gì. */
  operations: string;
  sensitive?: boolean;
  /** Ô bị khóa: không cấu hình qua ma trận. Lý do hiển thị cho Admin. */
  locked?: string;
  /** Cần quyết định nghiệp vụ trước khi đổi so với mặc định hiện hành. */
  needsDecision?: string;
};
export type MatrixModule = { key: string; label: string; cells: Partial<Record<MatrixAction, MatrixCell>> };

export const NEVER_FROM_MATRIX: readonly AccessPermission[] = ['accounts.manage', 'contracts.settle', 'shift_registration.manage_all'];
/** hasPermission() trả true cho mọi tài khoản đăng nhập nên deny sẽ không có tác dụng. */
export const UNIVERSAL_PERMISSIONS: readonly AccessPermission[] = ['customers.read', 'vehicles.read', 'vehicles.transfer', 'vehicles.receive'];

const LOCK_UNIVERSAL = 'Mọi tài khoản đăng nhập luôn có (danh bạ khách hàng/điều chuyển xe dùng chung). Đổi cần quyết định nghiệp vụ.';
const LOCK_ADMIN_ONLY = 'Chỉ cấp theo danh tính được xác minh trong máy chủ, không cấu hình qua ma trận.';

export const MATRIX_MODULES: readonly MatrixModule[] = [
  { key: 'contracts', label: 'Hợp đồng thuê xe/pin', cells: {
    view: { permissions: ['contracts.read'], scope: 'Theo cơ sở', operations: 'Xem danh sách, chi tiết, lịch sử, in, QR, xuất danh mục hợp đồng' },
    edit: { permissions: ['contracts.draft', 'contracts.finalize', 'contracts.renew', 'contracts.return'], scope: 'Theo cơ sở',
      operations: 'Lập/sửa nháp, duyệt & phát hành, gia hạn, trả/đổi xe, hoàn cọc, sửa hồ sơ trả xe, báo cáo cuối ca cần quyền lập hợp đồng' },
    delete: { permissions: ['contracts.delete'], scope: 'Theo cơ sở', sensitive: true, operations: 'Xóa/ẩn hợp đồng, xóa hàng loạt' },
  } },
  { key: 'contract-payment', label: 'Thanh toán và đóng hợp đồng', cells: {
    edit: { permissions: ['contracts.settle'], scope: 'Theo cơ sở', sensitive: true, locked: LOCK_ADMIN_ONLY, operations: 'Thanh toán và đóng hợp đồng' },
  } },
  { key: 'customers', label: 'Khách hàng', cells: {
    view: { permissions: ['customers.read'], scope: 'Toàn hệ thống', locked: LOCK_UNIVERSAL, operations: 'Xem/tìm danh bạ khách hàng dùng chung' },
    edit: { permissions: ['customers.write'], scope: 'Theo cơ sở', operations: 'Thêm/sửa khách hàng, ảnh giấy tờ, OCR' },
  } },
  { key: 'vehicles', label: 'Xe và kho', cells: {
    view: { permissions: ['vehicles.read'], scope: 'Toàn hệ thống', locked: LOCK_UNIVERSAL, operations: 'Xem xe, lịch sử, GPS, tồn kho' },
    edit: { permissions: ['vehicles.write'], scope: 'Theo cơ sở', operations: 'Thêm/sửa thông tin và trạng thái xe' },
  } },
  { key: 'vehicle-transfer', label: 'Điều chuyển và nhận xe', cells: {
    edit: { permissions: ['vehicles.transfer', 'vehicles.receive'], scope: 'Toàn hệ thống', locked: LOCK_UNIVERSAL, operations: 'Chuyển xe, nhận xe giữa cơ sở' },
  } },
  { key: 'hr', label: 'Nhân sự và lịch trực', cells: {
    view: { permissions: ['hr.read'], scope: 'Theo cơ sở', operations: 'Xem danh sách nhân sự, sơ đồ tổ chức, lịch trực, xuất danh mục' },
    edit: { permissions: ['hr.write'], scope: 'Theo cơ sở', sensitive: true, operations: 'Thêm/sửa nhân sự, lịch trực, ghi chú chấm công, xóa hàng loạt nhân sự' },
  } },
  { key: 'attendance', label: 'Chấm công', cells: {
    view: { permissions: ['attendance.review'], scope: 'Theo cơ sở', operations: 'Xem chấm công của nhân viên theo cơ sở' },
    edit: { permissions: ['attendance.note', 'attendance.settings'], scope: 'Theo cơ sở', operations: 'Ghi chú nhân sự trên lượt chấm công, cài đặt vị trí chấm công' },
    delete: { permissions: ['attendance.export'], scope: 'Theo cơ sở', sensitive: true,
      operations: 'Xuất Excel chấm công (dữ liệu nhạy cảm; xếp ở cột này vì không có thao tác xóa riêng)', needsDecision: 'Xác nhận xuất Excel nên thuộc cột Xem hay một cột riêng.' },
  } },
  { key: 'shift-registration', label: 'Đăng ký ca', cells: {
    edit: { permissions: ['shift_registration.manage'], scope: 'Theo cơ sở', operations: 'Quản lý bảng đăng ký ca của cơ sở mình' },
  } },
  { key: 'shift-registration-all', label: 'Đăng ký ca mọi cơ sở và mở/khóa tuần', cells: {
    edit: { permissions: ['shift_registration.manage_all'], scope: 'Toàn hệ thống', sensitive: true, locked: 'Chỉ Admin cấp trực tiếp tại tài khoản (không qua chức vụ) để tránh leo thang quyền toàn hệ thống.', operations: 'Quản lý đăng ký ca mọi cơ sở, mở/khóa tuần' },
  } },
  { key: 'finance', label: 'Sổ quỹ và tài chính', cells: {
    view: { permissions: ['finance.read'], scope: 'Theo cơ sở', operations: 'Xem sổ quỹ, giao dịch, tài khoản ngân hàng/két' },
    edit: { permissions: ['finance.write'], scope: 'Theo cơ sở', sensitive: true,
      operations: 'Thu/chi, sửa phiếu thu, quản lý TK ngân hàng/két, báo cáo cuối ca, thu tiền gia hạn/trả xe' },
  } },
  { key: 'shift-audit', label: 'Đối soát báo cáo cuối ca (KTNB)', cells: {
    edit: { permissions: ['shift.review'], scope: 'Theo cơ sở', sensitive: true, operations: 'Đối soát và xác nhận báo cáo cuối ca, gửi Telegram đối soát' },
  } },
  { key: 'settings', label: 'Cấu hình và nhập dữ liệu', cells: {
    edit: { permissions: ['settings.write'], scope: 'Toàn hệ thống', sensitive: true, operations: 'Nhập Excel khách/xe, loại hợp đồng, đặt lại dữ liệu xe, ảnh tải lên, danh mục' },
  } },
  { key: 'accounts', label: 'Tài khoản và phân quyền', cells: {
    edit: { permissions: ['accounts.manage'], scope: 'Toàn hệ thống', sensitive: true, locked: LOCK_ADMIN_ONLY, operations: 'Tạo/sửa/xóa tài khoản, phân quyền, ma trận này' },
  } },
];

/** Phòng ban -> chức vụ (mã chuẩn hóa theo shared/staff-positions.ts). */
export const MATRIX_DEPARTMENTS: readonly { key: string; label: string; positions: readonly { code: string; label: string }[] }[] = [
  { key: 'hcns', label: 'Hành chính nhân sự', positions: [{ code: 'HCNS', label: 'HCNS' }] },
  { key: 'qlcn', label: 'Quản lý công nợ', positions: [{ code: 'QLCN', label: 'QLCN' }] },
  { key: 'kt', label: 'Kế toán', positions: [{ code: 'KT', label: 'Kế toán' }] },
  { key: 'bpsc', label: 'BPSC', positions: [{ code: 'BPSC', label: 'BPSC' }] },
  { key: 'tls', label: 'Telesales', positions: [{ code: 'TLS', label: 'TLS' }] },
  { key: 'pkd', label: 'Kinh doanh trụ sở', positions: [{ code: 'TPKD', label: 'Trưởng phòng KD' }, { code: 'QL PTKD', label: 'Quản lý PTKD' }, { code: 'NVKD', label: 'Nhân viên KD' }] },
  { key: 'dieu-hanh', label: 'Điều hành', positions: [{ code: 'QTPGD', label: 'QTPGD' }] },
  { key: 'co-so', label: 'Cơ sở', positions: [{ code: 'Quản lý cơ sở', label: 'Quản lý cơ sở' }, { code: 'Leader', label: 'Leader' }, { code: 'Thu ngân', label: 'Thu ngân' }, { code: 'Kỹ thuật viên', label: 'Kỹ thuật viên' }, { code: 'PT', label: 'Part-time' }] },
];
export const MATRIX_POSITION_CODES: readonly string[] = MATRIX_DEPARTMENTS.flatMap(department => department.positions.map(position => position.code));

export type MatrixRule = { position: string; permission: string; effect: MatrixEffect };

export const matrixCellPermissions = (cell: MatrixCell | undefined): AccessPermission[] => cell && !cell.locked ? [...cell.permissions] : [];
/** Quyền mà ma trận được phép chạm tới (không khóa, không nằm trong NEVER_FROM_MATRIX). */
export const CONFIGURABLE_PERMISSIONS: readonly AccessPermission[] = [...new Set(MATRIX_MODULES.flatMap(module => MATRIX_ACTIONS.flatMap(action => matrixCellPermissions(module.cells[action]))))]
  .filter(permission => !NEVER_FROM_MATRIX.includes(permission) && !UNIVERSAL_PERMISSIONS.includes(permission));

export type MatrixAccountContext = { access_role?: string | null; permissions?: readonly string[] | null; is_admin?: boolean; is_ownership_manager?: boolean };

/** Quyền nào ma trận được phép CẤP cho tài khoản này (deny luôn áp dụng được cho quyền cấu hình). */
export function matrixMayGrant(permission: string, account: MatrixAccountContext) {
  if (!(CONFIGURABLE_PERMISSIONS as readonly string[]).includes(permission)) return false;
  // Giữ ràng buộc hiện hành của saveManagedAccount: chỉ vai trò kế toán được cấp quyền xóa hợp đồng.
  if (permission === 'contracts.delete') return account.access_role === 'accounting';
  return true;
}

export function validateMatrixRule(rule: unknown): MatrixRule {
  const value = rule as Partial<MatrixRule> | null;
  if (!value || typeof value !== 'object') throw new Error('Quy tắc không hợp lệ.');
  const { position, permission, effect } = value;
  if (typeof position !== 'string' || !MATRIX_POSITION_CODES.includes(position)) throw new Error('Chức vụ không thuộc danh mục phòng ban.');
  if (typeof permission !== 'string' || !(CONFIGURABLE_PERMISSIONS as readonly string[]).includes(permission)) throw new Error('Quyền không được cấu hình qua ma trận.');
  if (effect !== 'allow' && effect !== 'deny') throw new Error('Hiệu lực phải là allow hoặc deny.');
  return { position, permission, effect };
}

/**
 * Quyền hiệu lực = quyền hiện hành ∪ allow(chức vụ) \ deny(chức vụ).
 * Admin, Quản lý thuê sở hữu và tài khoản không có chức vụ trả nguyên quyền hiện hành.
 */
export function applyPermissionMatrix(account: MatrixAccountContext, positionCodes: readonly string[], rules: readonly MatrixRule[]): string[] {
  const base = [...(account.permissions || [])];
  if (account.is_admin || account.is_ownership_manager || !positionCodes.length || !rules.length) return base;
  const mine = rules.filter(rule => positionCodes.includes(rule.position));
  const denied = new Set(mine.filter(rule => rule.effect === 'deny' && (CONFIGURABLE_PERMISSIONS as readonly string[]).includes(rule.permission)).map(rule => rule.permission));
  const result = new Set(base);
  for (const rule of mine) if (rule.effect === 'allow' && matrixMayGrant(rule.permission, account)) result.add(rule.permission);
  for (const permission of denied) result.delete(permission);
  return [...result].filter(permission => (ACCESS_PERMISSIONS as readonly string[]).includes(permission));
}

export type MatrixCellState = 'default' | 'allow' | 'deny' | 'mixed';
export function matrixCellState(cell: MatrixCell | undefined, position: string, rules: readonly MatrixRule[]): MatrixCellState {
  const permissions = matrixCellPermissions(cell);
  if (!permissions.length) return 'default';
  const states = permissions.map(permission => rules.find(rule => rule.position === position && rule.permission === permission)?.effect ?? 'default');
  return states.every(state => state === states[0]) ? states[0] as MatrixCellState : 'mixed';
}

/** Chuyển danh sách chức vụ nhân sự (có thể "A / B") thành mã chuẩn nằm trong ma trận. */
export function matrixPositionsOf(positions: readonly unknown[]): string[] {
  const codes = positions.flatMap(position => String(position || '').split(/\s*\/\s*/)).map(code => code.trim());
  return [...new Set(codes.filter(code => MATRIX_POSITION_CODES.includes(code)))];
}

/** Mặc định hiện hành của từng vai trò (để in ma trận và đối chiếu). */
export function describeCell(cell: MatrixCell | undefined) {
  return cell ? cell.permissions.join(', ') : '—';
}
