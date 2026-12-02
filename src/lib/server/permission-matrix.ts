import 'server-only';
import type { PoolClient } from 'pg';
import { isAdminAccount, isOwnershipManager, type PermissionAccount } from '@/lib/management/permissions';
import { applyPermissionMatrix, matrixPositionsOf, validateMatrixRule, type MatrixRule } from '../../../shared/permission-matrix';

type Db = Pick<PoolClient, 'query'>;
export class MatrixError extends Error { constructor(message: string, public status = 400) { super(message); } }

/** Bảng chưa migrate (42P01) => ma trận rỗng, giữ nguyên quyền hiện hành (không tự cấp, không tự thu). */
export async function loadMatrixRules(db: Db, positions?: string[]): Promise<MatrixRule[]> {
  // Probe first: a failed query would abort a caller's open transaction.
  if (!(await db.query("SELECT to_regclass('himoto.permission_matrix_rules') IS NOT NULL AS ready")).rows[0]?.ready) return [];
  try {
    const result = positions
      ? await db.query('SELECT position,permission,effect FROM himoto.permission_matrix_rules WHERE position = ANY($1::text[])', [positions])
      : await db.query('SELECT position,permission,effect FROM himoto.permission_matrix_rules ORDER BY position,permission');
    return result.rows as MatrixRule[];
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === '42P01') return [];
    throw error;
  }
}

type SessionAccount = PermissionAccount & { staff_positions?: string[] | null };
/** Áp ma trận lên quyền của tài khoản thường; Admin/Quản lý thuê sở hữu không đổi. */
export async function withPermissionMatrix<T extends SessionAccount>(db: Db, account: T): Promise<T> {
  const positions = matrixPositionsOf(account.staff_positions || []);
  if (!account.permissions || !positions.length || isAdminAccount(account)) return account;
  const ownership = account.access_role === 'ownership_manager' || (account.access_role === 'branch_manager' && account.store_kind === 'lease_to_own');
  if (ownership) return account;
  const rules = await loadMatrixRules(db, positions);
  if (!rules.length) return account;
  return { ...account, permissions: applyPermissionMatrix({ access_role: account.access_role, permissions: account.permissions }, positions, rules) };
}

export type MatrixChange = { position: string; permission: string; effect: 'allow' | 'deny' | null };
/** Chỉ Admin toàn hệ thống. Mỗi thay đổi được ghi nhật ký trong cùng giao dịch. */
export async function saveMatrixChanges(client: Db, actor: PermissionAccount & { id?: number | string }, raw: unknown) {
  if (!isAdminAccount(actor) || isOwnershipManager(actor)) throw new MatrixError('Chỉ quản trị viên toàn hệ thống được cấu hình ma trận phân quyền.', 403);
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 500) throw new MatrixError('Danh sách thay đổi không hợp lệ.');
  await client.query("SET LOCAL lock_timeout='5s'");
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['permission-matrix']);
  let changed = 0;
  for (const item of raw) {
    const effect = (item as MatrixChange | null)?.effect ?? null;
    let rule: MatrixRule;
    try { rule = validateMatrixRule({ ...(item as object), effect: effect ?? 'allow' }); } catch (error) { throw new MatrixError((error as Error).message); }
    const before = (await client.query('SELECT effect FROM himoto.permission_matrix_rules WHERE position=$1 AND permission=$2 FOR UPDATE', [rule.position, rule.permission])).rows[0]?.effect ?? null;
    if (before === effect) continue;
    if (effect === null) await client.query('DELETE FROM himoto.permission_matrix_rules WHERE position=$1 AND permission=$2', [rule.position, rule.permission]);
    else await client.query(`INSERT INTO himoto.permission_matrix_rules(position,permission,effect,updated_by) VALUES($1,$2,$3,$4)
      ON CONFLICT(position,permission) DO UPDATE SET effect=EXCLUDED.effect,updated_by=EXCLUDED.updated_by,updated_at=now()`, [rule.position, rule.permission, effect, Number(actor.id)]);
    await client.query('INSERT INTO himoto.permission_matrix_audit(actor_id,position,permission,before_effect,after_effect) VALUES($1,$2,$3,$4,$5)', [Number(actor.id), rule.position, rule.permission, before, effect]);
    changed++;
  }
  return { changed };
}

/** Quyền hiệu lực của một tài khoản, tính bằng cùng hàm với phiên đăng nhập. */
export async function effectivePermissionsFor(client: Db, userId: number) {
  const row = (await client.query(`SELECT a.access_role,a.permissions,a.scope_all,a.store_id,s.kind AS store_kind,
    ARRAY(SELECT DISTINCT p.position FROM himoto.staff_profiles p WHERE p.user_id=u.id AND p.status='active' AND p.position IS NOT NULL) AS staff_positions
    FROM himoto.users u LEFT JOIN himoto.management_account_access a ON a.user_id=u.id LEFT JOIN himoto.stores s ON s.id=a.store_id WHERE u.id=$1 AND u.deleted_at IS NULL`, [userId])).rows[0];
  if (!row) throw new MatrixError('Không tìm thấy tài khoản.', 404);
  const base: string[] = Array.isArray(row.permissions) ? row.permissions : [];
  const effective = (await withPermissionMatrix(client, { ...row, permissions: base })).permissions || [];
  return { positions: matrixPositionsOf(row.staff_positions || []), base, effective, added: effective.filter((p: string) => !base.includes(p)), removed: base.filter(p => !effective.includes(p)) };
}
