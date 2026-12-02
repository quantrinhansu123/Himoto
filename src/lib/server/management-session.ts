import 'server-only';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { compare } from 'bcryptjs';
import { cookies } from 'next/headers';
import { unstable_rethrow } from 'next/navigation';
import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, ACCESS_PERMISSIONS, canRecordContractPayment, canSettleContract, isAdminAccount, restrictedCallPermissions } from '@/lib/management/permissions';
import { himotoPool, ownerDatabase } from './himoto-database';
import { dataAccess } from './access-context';
import { logSessionUnavailable, retrySessionRead } from './session-read';
import { hasLeaderPosition, staffRoles } from '../../../shared/staff-positions';
import { failureResponse } from './public-failure';

export const SESSION_COOKIE = 'himoto_management_session';
export const SESSION_SECONDS = 8 * 60 * 60;
export type SessionUser = { id: number; name: string; email: string; role: string; role_slug: string; access_role?:string; permissions?:string[]; store_id?:number|null; store_kind?:string|null; scope_all?:boolean;scope_all_read?:boolean;scope_all_contracts_read?:boolean;scope_all_operations?:boolean;password_version?:number;has_hr_position?:boolean };
type Account = { staff_positions?: string[]; id: string | number; name: string; email: string; password?: string; status: string; role: string; role_id: string | number; role_slug: string | null; access_role?:string; permissions?:string[]; access_store_id?:string|number|null; store_kind?:string|null; ownership_store_id?:string|number|null; scope_all?:boolean; scope_all_read?:boolean; scope_all_operations?:boolean; access_enabled?:boolean;management_password_version?:number };
type Database = Pick<typeof himotoPool, 'query'>;
export { canRecordContractPayment, isAdminAccount };

// Missing server configuration must never expose an unauthenticated dashboard.
export function isManagementConfigured() {
  return Boolean((process.env.DATABASE_URL || process.env.SUPABASE_DATABASE_URL) &&
    (process.env.NODE_ENV !== 'production' || (process.env.MANAGEMENT_SESSION_SECRET?.length || 0) >= 32));
}

const globalSession = globalThis as typeof globalThis & { managementSessionKey?: string; managementLoginAttempts?: Map<string, { count: number; expires: number }>;
};
function sessionKey() {
  if (process.env.NODE_ENV === 'production' && (process.env.MANAGEMENT_SESSION_SECRET?.length || 0) < 32) {
    throw new Error('Thiếu MANAGEMENT_SESSION_SECRET hợp lệ cho bản triển khai.');
  }
  return process.env.MANAGEMENT_SESSION_SECRET || (globalSession.managementSessionKey ??= randomBytes(32).toString('hex'));
}
function signature(body: string, key: string) { return createHmac('sha256', key).update(body).digest('base64url'); }

export function signSession(id: number, key = sessionKey(), now = Date.now(),passwordVersion=0) {
  const body = Buffer.from(JSON.stringify({ id, expires: now + SESSION_SECONDS * 1000,...(passwordVersion?{password_version:passwordVersion}:{}) })).toString('base64url');
  return `${body}.${signature(body, key)}`;
}

export function verifySession(token: string | undefined, key = sessionKey(), now = Date.now()): number | null {
  if (!token || token.length > 512) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const expected = Buffer.from(signature(parts[0], key));
  const supplied = Buffer.from(parts[1]);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    return Number.isSafeInteger(payload.id) && payload.id > 0 && Number.isFinite(payload.expires) && payload.expires > now && Number.isSafeInteger(payload.password_version??0) && (payload.password_version??0)>=0 ? payload.id : null;
  } catch { return null; }
}

function allowedAccount(account: Account) {
  if(account.access_role==='ownership_manager'||account.access_role==='branch_manager'&&account.store_kind==='lease_to_own')return account.status==='active'&&account.access_enabled===true&&Number(account.ownership_store_id)>0;
  // Managed accounts require an enabled scope; preserve existing admin/accounting access.
  return account.status === 'active' && (account.access_role ? account.access_enabled===true && (account.scope_all===true || ['headquarters_sales','headquarters_debt'].includes(account.access_role) || Number(account.access_store_id)>0) : canRecordContractPayment(account));
}
function safeUser(account: Account): SessionUser {
  const admin=isAdminAccount(account);
  const id = Number(account.id);
  // Allow the designated administrators to review HR records without requiring an employee profile.
  const hasHrAccess = (admin && (id === 160 || id === 202)) ||
    account.staff_positions?.some(position => staffRoles(position).includes('HCNS'));
  const ownershipManager=account.access_role==='ownership_manager'||account.access_role==='branch_manager'&&account.store_kind==='lease_to_own';
  const ownershipStore=Number(account.ownership_store_id??account.access_store_id);
  const restrictedCall=account.access_role==='telesale_queue';
  return { id, name: account.name, email: account.email, role: String(account.role || ''), role_slug: String(account.role_slug || ''),
    access_role:ownershipManager?'ownership_manager':account.access_role||(admin?'admin':'accounting'),
    permissions:restrictedCall?restrictedCallPermissions(account.permissions):ownershipManager?[...ACCESS_PERMISSIONS]:admin?[...ADMIN_PERMISSIONS,...(canSettleContract(account)?['contracts.settle']:[])]:(account.permissions||['contracts.read','finance.read','finance.write']).filter(permission=>permission!=='accounts.manage'&&permission!=='contracts.settle'),
    store_id:ownershipManager?ownershipStore:['headquarters_sales','headquarters_debt'].includes(account.access_role||'')||account.access_store_id==null?null:Number(account.access_store_id),
    store_kind:ownershipManager?'lease_to_own':account.store_kind??null,
    scope_all:restrictedCall?account.scope_all===true:ownershipManager?false:admin||(!account.access_role)||['headquarters_sales','headquarters_debt'].includes(account.access_role)||account.scope_all===true,
    ...(!restrictedCall&&account.staff_positions?.some(hasLeaderPosition)?{scope_all_contracts_read:true}:{}),
    ...(!restrictedCall&&account.scope_all_read===true?{scope_all_read:true}:{}),
    ...(!restrictedCall&&hasHrAccess ? { has_hr_position: true } : {}),
    ...(!restrictedCall&&account.scope_all_operations===true?{scope_all_operations:true}:{}),
    ...(account.management_password_version?{password_version:Number(account.management_password_version)}:{}) };
}
const accountFields = `u.id, u.name, u.email, u.status, u.role, u.role_id, u.management_password_version, r.slug AS role_slug,a.access_role,a.permissions,a.store_id AS access_store_id,a.scope_all,(to_jsonb(a)->'scope_all_read')='true'::jsonb AS scope_all_read,(to_jsonb(a)->'scope_all_operations')='true'::jsonb AS scope_all_operations,a.enabled AS access_enabled,s.kind AS store_kind,
  ARRAY(SELECT p.position FROM himoto.staff_profiles p WHERE p.user_id=u.id AND p.status='active' AND p.position IS NOT NULL) AS staff_positions,
  CASE WHEN s.kind='lease_to_own' THEN s.id WHEN COALESCE(a.store_id,u.store_id) IS NULL THEN
    (SELECT min(os.id) FROM himoto.stores os WHERE os.kind='lease_to_own' HAVING count(*)=1) END AS ownership_store_id`;
const accountJoin='LEFT JOIN himoto.roles r ON r.id=u.role_id LEFT JOIN himoto.management_account_access a ON a.user_id=u.id LEFT JOIN himoto.stores s ON s.id=COALESCE(a.store_id,u.store_id)';
export class LoginError extends Error {
  constructor(message: string, public status = 401) { super(message); }
}

export async function authenticateAccount(email: string, password: string, database: Database = ownerDatabase): Promise<SessionUser> {
  const result = await retrySessionRead(() => database.query(`SELECT ${accountFields}, u.password FROM himoto.users u ${accountJoin} WHERE (lower(u.email)=lower($1) OR lower(a.login_name)=lower($1)) AND u.deleted_at IS NULL LIMIT 1`, [email]));
  const account = result.rows[0] as Account | undefined;
  // A missing user still performs bcrypt work; never return a password hash.
  const hash = account?.password?.replace(/^\$2y\$/, '$2b$') || '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
  const matches = await compare(password, hash);
  if (!account || !matches || account.status !== 'active') throw new LoginError('Email hoặc mật khẩu không chính xác.');
  if (!allowedAccount(account)) throw new LoginError('Tài khoản chưa được cấp quyền truy cập. Liên hệ quản trị viên.', 403);
  return safeUser(account);
}

export function checkLoginLimit(email: string, now = Date.now()) {
  const attempts = globalSession.managementLoginAttempts ??= new Map();
  for (const [key, value] of attempts) if (value.expires <= now) attempts.delete(key);
  const key = email.toLowerCase();
  const attempt = attempts.get(key);
  if ((attempt?.count || 0) >= 10 || (!attempt && attempts.size >= 1000)) throw new LoginError('Bạn đã thử quá nhiều lần. Vui lòng thử lại sau 15 phút.', 429);
  attempts.set(key, { count: (attempt?.count || 0) + 1, expires: attempt?.expires || now + 15 * 60 * 1000 });
}
export function clearLoginLimit(email: string) { globalSession.managementLoginAttempts?.delete(email.toLowerCase()); }

export async function userFromSession(token: string | undefined, database: Database = ownerDatabase): Promise<SessionUser | null> {
  const id = verifySession(token);
  if (id === null) return null;
  const version=JSON.parse(Buffer.from(token!.split('.')[0],'base64url').toString()).password_version??0;
  return sessionUserById(id, version, database);
}

/** Revalidate identity and grants for an authenticated server-side session. */
export async function sessionUserById(id: number, passwordVersion: number, database: Database = ownerDatabase): Promise<SessionUser | null> {
  const result = await database.query(`SELECT ${accountFields} FROM himoto.users u ${accountJoin} WHERE u.id=$1 AND u.deleted_at IS NULL LIMIT 1`, [id]);
  const account = result.rows[0] as Account | undefined;
  return account && Number(account.management_password_version||0)===passwordVersion && allowedAccount(account) ? safeUser(account) : null;
}

// Coalesce only simultaneous reads. Settled lookups are removed immediately so
// the next request still observes account disabling and permission changes.
const pendingSessionReads = new Map<string, Promise<SessionUser | null>>();
export function readSessionUser(token: string | undefined, database: Database = ownerDatabase): Promise<SessionUser | null> {
  if (!token || verifySession(token) === null) return Promise.resolve(null);
  const pending = pendingSessionReads.get(token);
  if (pending) return pending;
  const request = userFromSession(token, database);
  pendingSessionReads.set(token, request);
  const clear = () => { if (pendingSessionReads.get(token) === request) pendingSessionReads.delete(token); };
  void request.then(clear, clear);
  return request;
}

function readSessionAllowed(token: string | undefined): Promise<boolean> {
  // A password reset must revoke an old token on the next request, including
  // reads handled outside withAccessRequest. Simultaneous reads still coalesce.
  return readSessionUser(token).then(Boolean);
}

export async function currentSessionUser() {
  return readSessionUser((await cookies()).get(SESSION_COOKIE)?.value);
}

export async function managementPageSession(read: () => Promise<SessionUser | null> = currentSessionUser) {
  try { return { user: await retrySessionRead(read), unavailable: false }; }
  catch (error) {
    unstable_rethrow(error);
    logSessionUnavailable(error);
    return { user: null, unavailable: true };
  }
}

export function sameOrigin(request: NextRequest) {
  // NextURL normalizes loopback IPs to localhost; the browser's Origin uses
  // the actual Host header (for example 127.0.0.1:3000).
  const host = request.headers.get('host') || request.nextUrl.host;
  return request.headers.get('origin') === `${request.nextUrl.protocol}//${host}`;
}

export async function protectDatabaseRequest(request: NextRequest): Promise<NextResponse | null> {
  if (!isManagementConfigured()) return NextResponse.json({ status: 'error', message: 'Hệ thống chưa được cấu hình kết nối dữ liệu. Vui lòng liên hệ quản trị viên.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  if (request.method !== 'GET' && !sameOrigin(request)) return NextResponse.json({ status: 'error', message: 'Yêu cầu không hợp lệ.' }, { status: 403 });
  // withAccessRequest already authenticated this request and loaded its scope.
  const actor = dataAccess.getStore();
  if (actor && verifySession(request.cookies.get(SESSION_COOKIE)?.value) === actor.id) return null;
  try {
    const token = request.cookies.get(SESSION_COOKIE)?.value;
    if (request.method === 'GET' ? await readSessionAllowed(token) : await userFromSession(token)) return null;
    return NextResponse.json({ status: 'error', message: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return failureResponse('Không xác thực được phiên đăng nhập. Vui lòng thử lại.', error, 503);
  }
}
