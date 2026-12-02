const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {load,root}=require('./lib/load-typescript.cjs');
const M=load(path.join(root,'../shared/permission-matrix')),P=load(path.join(root,'../shared/access-permissions'));
const apply=(account,positions,rules)=>M.applyPermissionMatrix(account,positions,rules);
// Inventory: every permission appears in some matrix cell.
const covered=new Set(M.MATRIX_MODULES.flatMap(m=>Object.values(m.cells).flatMap(c=>c.permissions)));
for(const permission of P.ACCESS_PERMISSIONS)assert(covered.has(permission),`Thiếu trong ma trận: ${permission}`);
// Empty matrix never changes anything (migration safety).
const staff={access_role:'branch_staff',permissions:[...P.ACCESS_ROLES.branch_staff.permissions]};
assert.deepEqual(apply(staff,['PT'],[]),staff.permissions);
assert.deepEqual(apply(staff,[],[{position:'PT',permission:'hr.read',effect:'allow'}]),staff.permissions);
// Allow adds, deny removes, deny wins.
const rules=[{position:'PT',permission:'hr.read',effect:'allow'},{position:'PT',permission:'contracts.renew',effect:'deny'},{position:'Thu ngân',permission:'contracts.renew',effect:'allow'}];
const out=apply(staff,['PT','Thu ngân'],rules);
assert(out.includes('hr.read')&&!out.includes('contracts.renew'));
assert(!P.hasPermission({...staff,permissions:out},'contracts.renew'));
// Unrelated position untouched.
assert.deepEqual(apply(staff,['KT'],rules),staff.permissions);
// Never granted via matrix; validation rejects them.
for(const permission of M.NEVER_FROM_MATRIX)assert.throws(()=>M.validateMatrixRule({position:'KT',permission,effect:'allow'}));
for(const permission of M.UNIVERSAL_PERMISSIONS)assert.throws(()=>M.validateMatrixRule({position:'KT',permission,effect:'deny'}));
assert.throws(()=>M.validateMatrixRule({position:'Hacker',permission:'hr.read',effect:'allow'}));
assert.throws(()=>M.validateMatrixRule({position:'KT',permission:'hr.read',effect:'maybe'}));
// Even a stored escalation rule is ignored at resolution time.
const hostile=apply(staff,['KT'],[{position:'KT',permission:'accounts.manage',effect:'allow'},{position:'KT',permission:'shift_registration.manage_all',effect:'allow'},{position:'KT',permission:'contracts.settle',effect:'allow'}]);
assert.deepEqual(hostile,staff.permissions);
// contracts.delete only for accounting.
assert(!apply(staff,['KT'],[{position:'KT',permission:'contracts.delete',effect:'allow'}]).includes('contracts.delete'));
assert(apply({access_role:'accounting',permissions:['contracts.read']},['KT'],[{position:'KT',permission:'contracts.delete',effect:'allow'}]).includes('contracts.delete'));
// Admin and ownership manager are never narrowed.
const adminPermissions=[...P.ADMIN_PERMISSIONS];
assert.deepEqual(apply({access_role:'admin',is_admin:true,permissions:adminPermissions},['KT'],[{position:'KT',permission:'hr.read',effect:'deny'}]),adminPermissions);
assert.deepEqual(apply({access_role:'ownership_manager',is_ownership_manager:true,permissions:adminPermissions},['KT'],[{position:'KT',permission:'hr.read',effect:'deny'}]),adminPermissions);
// Cell state helper + position normalization.
const cell=M.MATRIX_MODULES.find(m=>m.key==='contracts').cells.edit;
assert.equal(M.matrixCellState(cell,'PT',[]),'default');
assert.equal(M.matrixCellState(cell,'PT',cell.permissions.map(permission=>({position:'PT',permission,effect:'deny'}))),'deny');
assert.equal(M.matrixCellState(cell,'PT',[{position:'PT',permission:'contracts.draft',effect:'deny'}]),'mixed');
assert.deepEqual(M.matrixPositionsOf(['KT / Thu ngân','Chức vụ lạ']),['KT','Thu ngân']);
// Migration: additive, idempotent, rollback present, escalation guarded in the database too.
const sql=fs.readFileSync(path.resolve(__dirname,'../docs/sql/2026-12-02-permission-matrix.sql'),'utf8'),back=fs.readFileSync(path.resolve(__dirname,'../docs/sql/2026-12-02-permission-matrix.rollback.sql'),'utf8');
assert(/CREATE TABLE IF NOT EXISTS himoto\.permission_matrix_rules/.test(sql)&&!/UPDATE himoto\.management_account_access|INSERT INTO himoto\.permission_matrix_rules/.test(sql));
assert(sql.includes("'accounts.manage','contracts.settle','shift_registration.manage_all'"));
assert(/DROP TABLE IF EXISTS himoto\.permission_matrix_rules/.test(back));
// Server wiring: session applies the matrix, route is admin-only and audited.
const read=file=>fs.readFileSync(path.resolve(__dirname,'..',file),'utf8');
assert((read('src/lib/server/management-session.ts').match(/withPermissionMatrix\(/g)||[]).length>=2);
assert(/isAdminAccount\(user\)/.test(read('src/app/api/auth/permission-matrix/route.ts'))&&/permission_matrix_audit/.test(read('src/lib/server/permission-matrix.ts')));
assert(/permission-matrix'\)\)return 'accounts.manage'/.test(read('src/lib/server/access-request.ts')));
console.log('check-permission-matrix: OK');
