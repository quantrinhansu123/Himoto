'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ACCESS_PERMISSION_LABELS, type AccessPermission } from '@/lib/management/permissions';
import {
  MATRIX_ACTIONS, MATRIX_ACTION_LABELS, MATRIX_DEPARTMENTS, MATRIX_MODULES,
  matrixCellPermissions, matrixCellState, type MatrixCellState, type MatrixRule,
} from '../../../shared/permission-matrix';

type Change = { position: string; permission: string; effect: 'allow' | 'deny' | null };
type Effective = { positions: string[]; base: string[]; effective: string[]; added: string[]; removed: string[] };
const STATE_LABEL: Record<MatrixCellState, string> = { default: 'Mặc định hiện hành', allow: 'Cho phép', deny: 'Chặn', mixed: 'Hỗn hợp' };

/** Chỉ Admin toàn hệ thống: chỉnh ma trận Phòng ban → Chức vụ → Phân hệ → Xem/Sửa/Xóa và xem quyền hiệu lực. */
export function PermissionMatrixPanel({ accounts }: { accounts: { id: number; name: string; login_name: string | null }[] }) {
  const [rules, setRules] = useState<MatrixRule[]>([]), [pending, setPending] = useState<Change[]>([]);
  const [department, setDepartment] = useState(MATRIX_DEPARTMENTS[0].key), [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('');
  const [positionCode, setPositionCode] = useState(MATRIX_DEPARTMENTS[0].positions[0].code);
  const [moduleKey, setModuleKey] = useState(MATRIX_MODULES[0].key);
  const [ready, setReady] = useState(false);
  const [target, setTarget] = useState(''), [effective, setEffective] = useState<Effective | null>(null);
  const inspection = useRef(0);
  const load = useCallback(async () => {
    setError('');
    try {
      const response = await fetch('/api/auth/permission-matrix', { cache: 'no-store' }), body = await response.json();
      if (!response.ok || body.status !== 'success') throw new Error(body.message || 'Không tải được ma trận.');
      setRules(body.data.rules); setPending([]); setReady(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không tải được ma trận.'); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const merged = useMemo(() => {
    const map = new Map(rules.map(rule => [`${rule.position}|${rule.permission}`, rule] as const));
    for (const change of pending) change.effect ? map.set(`${change.position}|${change.permission}`, change as MatrixRule) : map.delete(`${change.position}|${change.permission}`);
    return [...map.values()];
  }, [rules, pending]);
  const current = MATRIX_DEPARTMENTS.find(item => item.key === department)!;
  const selectedModule = MATRIX_MODULES.find(module => module.key === moduleKey)!;
  function setCell(position: string, permissions: AccessPermission[], value: string) {
    const effect = value === 'default' ? null : value as 'allow' | 'deny';
    const changes = permissions.filter(permission =>
      (rules.find(rule => rule.position === position && rule.permission === permission)?.effect ?? null) !== effect
    ).map(permission => ({ position, permission, effect }));
    setPending(items => [...items.filter(item => !(item.position === position && permissions.includes(item.permission as AccessPermission))), ...changes]);
  }
  async function save() {
    if (!pending.length || busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch('/api/auth/permission-matrix', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes: pending }) }), body = await response.json();
      if (!response.ok || body.status !== 'success') throw new Error(body.message || 'Không lưu được ma trận.');
      inspection.current++;
      setTarget(''); setEffective(null);
      setRules(body.data.rules); setPending([]); setMessage(`Đã lưu ${body.data.changed} thay đổi. Có hiệu lực ở yêu cầu tiếp theo của nhân viên.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không lưu được ma trận.'); } finally { setBusy(false); }
  }
  async function inspect(value: string) {
    const requestId = ++inspection.current;
    setTarget(value); setEffective(null); setError('');
    if (!value) return;
    try {
      const response = await fetch(`/api/auth/permission-matrix?user_id=${encodeURIComponent(value)}`, { cache: 'no-store' }), body = await response.json();
      if (!response.ok || body.status !== 'success') throw new Error(body.message || 'Không tải được quyền hiệu lực.');
      if (requestId === inspection.current) setEffective(body.data);
    } catch (cause) {
      if (requestId === inspection.current) setError(cause instanceof Error ? cause.message : 'Không tải được quyền hiệu lực.');
    }
  }
  const label = (permission: string) => ACCESS_PERMISSION_LABELS[permission as AccessPermission] || permission;
  function stateSelect(name: string, permissions: AccessPermission[], state: MatrixCellState) {
    return <select aria-label={name} value={state} disabled={!ready || busy} onChange={event => setCell(positionCode, permissions, event.target.value)}>
      {state === 'mixed' && <option value="mixed" disabled>{STATE_LABEL.mixed}</option>}
      <option value="default">{STATE_LABEL.default}</option>
      <option value="allow">{STATE_LABEL.allow}</option>
      <option value="deny">{STATE_LABEL.deny}</option>
    </select>;
  }
  return <section className="mg-account-section" aria-labelledby="permission-matrix-title">
    <div className="mg-account-section-heading"><h3 id="permission-matrix-title">Ma trận phân quyền theo chức vụ</h3><span>{pending.length ? `${pending.length} thay đổi chưa lưu` : `${rules.length} quy tắc`}</span></div>
    <p className="mg-reminder-help">Chọn phòng ban, chức vụ và phân hệ để thiết lập từng thao tác. Bảng tổng hợp cũng cho phép đặt cùng một thiết lập cho cả nhóm Xem, Sửa hoặc Xóa.</p>
    <p className="mg-reminder-help">“Mặc định hiện hành” dùng quyền của tài khoản. “Cho phép” bổ sung quyền. “Chặn” được ưu tiên khi nhân viên có nhiều chức vụ. Phạm vi cơ sở vẫn theo tài khoản.</p>
    <div className="mg-form-grid mg-permission-matrix-filters">
      <div className="mg-field"><label htmlFor="matrix-department">Phòng ban</label>
        <select id="matrix-department" value={department} onChange={event => {
          const next = MATRIX_DEPARTMENTS.find(item => item.key === event.target.value)!;
          setDepartment(next.key); setPositionCode(next.positions[0].code);
        }}>{MATRIX_DEPARTMENTS.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}</select></div>
      <div className="mg-field"><label htmlFor="matrix-position">Chức vụ</label>
        <select id="matrix-position" value={positionCode} onChange={event => setPositionCode(event.target.value)}>{current.positions.map(position => <option key={position.code} value={position.code}>{position.label}</option>)}</select></div>
      <div className="mg-field"><label htmlFor="matrix-module">Phân hệ</label>
        <select id="matrix-module" value={moduleKey} onChange={event => setModuleKey(event.target.value)}>{MATRIX_MODULES.map(module => <option key={module.key} value={module.key}>{module.label}</option>)}</select></div>
    </div>
    <div className="mg-table-scroll" tabIndex={0} role="region" aria-label={`Quyền chi tiết · ${selectedModule.label}`}>
      <table className="mg-table"><thead><tr><th>Nhóm quyền</th><th>Thao tác</th><th>Phạm vi</th><th>Thiết lập</th></tr></thead>
        <tbody>{MATRIX_ACTIONS.flatMap(action => {
          const cell = selectedModule.cells[action];
          if (!cell) return [];
          const actionLabel = MATRIX_ACTION_LABELS[action];
          if (cell.locked) return <tr key={action}><td>{actionLabel}</td><td>{cell.operations}</td><td>{cell.scope}</td><td>{cell.locked}</td></tr>;
          return matrixCellPermissions(cell).map(permission => <tr key={permission}>
            <td>{actionLabel}</td><td title={cell.operations}>{label(permission)}</td><td>{cell.scope}</td>
            <td>{stateSelect(`${actionLabel} · ${label(permission)}`, [permission], merged.find(rule => rule.position === positionCode && rule.permission === permission)?.effect ?? 'default')}</td>
          </tr>);
        })}</tbody>
      </table>
    </div>
    <h4>Tổng hợp quyền theo phân hệ</h4>
    <div className="mg-table-scroll" tabIndex={0} role="region" aria-label="Ma trận phân quyền"><table className="mg-table"><thead><tr><th>Phân hệ</th>{MATRIX_ACTIONS.map(action => <th key={action}>{MATRIX_ACTION_LABELS[action]}</th>)}</tr></thead><tbody>
      {MATRIX_MODULES.map(module => <tr key={module.key}>
        <th scope="row">{module.label}</th>
        {MATRIX_ACTIONS.map(action => {
          const cell = module.cells[action];
          if (!cell) return <td key={action}>—</td>;
          if (cell.locked) return <td key={action} title={cell.locked}><small>Khóa</small></td>;
          const state = matrixCellState(cell, positionCode, merged);
          return <td key={action} title={cell.operations}>{stateSelect(`${module.label} · Toàn bộ nhóm ${MATRIX_ACTION_LABELS[action]}`, matrixCellPermissions(cell), state)}</td>;
        })}
      </tr>)}
    </tbody></table></div>
    {error && <p role="alert" className="mg-field-error">{error}</p>}{message && <p role="status">{message}</p>}
    <div className="mg-heading-actions"><button type="button" className="mg-button" disabled={busy || !pending.length} onClick={() => setPending([])}>Hoàn tác thay đổi</button>
      <button type="button" className="mg-button mg-button-primary" disabled={busy || !pending.length} onClick={() => void save()}>{busy ? 'Đang lưu…' : 'Lưu ma trận'}</button></div>
    <h4>Xem quyền hiệu lực của tài khoản</h4>
    <div className="mg-field"><label htmlFor="matrix-account">Tài khoản</label><select id="matrix-account" value={target} onChange={event => void inspect(event.target.value)}><option value="">Chọn tài khoản…</option>{accounts.map(account => <option key={account.id} value={account.id}>{account.name} · {account.login_name || account.id}</option>)}</select></div>
    {effective && <div role="status"><p>Chức vụ nhận diện: {effective.positions.join(', ') || 'không có chức vụ trong ma trận'}.</p>
      <p>Quyền hiện hành (cấp tại tài khoản): {effective.base.map(label).join('; ') || 'không có'}.</p>
      <p>Ma trận bổ sung: {effective.added.map(label).join('; ') || 'không có'}. Ma trận thu hồi: {effective.removed.map(label).join('; ') || 'không có'}.</p>
      <p>Quyền hiệu lực (Admin và Quản lý thuê sở hữu luôn theo vai trò, không qua ma trận): {effective.effective.map(label).join('; ') || 'không có'}.</p></div>}
  </section>;
}
