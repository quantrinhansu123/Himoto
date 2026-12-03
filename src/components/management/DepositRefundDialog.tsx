'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { formatDateTime, formatMoney } from '@/lib/formatters';
import { PAYMENT_METHODS, vietnamPaymentTime, type PaymentMethod } from '@/lib/management/contract-payments';
import { depositRefundStatus, type DepositRefundDecision, type DepositRefundRequest, type DepositRefundState } from '@/lib/management/deposit-refunds';
import { prepareRecordPhoto } from '@/lib/management/record-photos';
import { DateTime24Controls } from '@/components/contracts/DateTime24Field';
import { Dialog } from './Dialog';

export const depositRefundUrl = '/api/auth/deposit-refunds';

export async function depositRefundRequest<T>(query = '', options: RequestInit = {}): Promise<T> {
  const response = await fetch(depositRefundUrl + query, { cache: 'no-store', ...options });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.status !== 'success') throw Error(result?.message || 'Chưa tải được thông tin hoàn cọc. Vui lòng thử lại.');
  return result.data;
}

export function DepositRefundDialog({ itemId, onClose, onSaved, onTelegram }: {
  itemId: number; onClose: () => void; onSaved: () => void; onTelegram: () => void;
}) {
  const [state, setState] = useState<DepositRefundState>();
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [legacyDecision, setLegacyDecision] = useState<DepositRefundDecision>();
  const [replaceId, setReplaceId] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [split, setSplit] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [transferAmount, setTransferAmount] = useState('');
  const [transferMethod, setTransferMethod] = useState<'transfer' | 'company_transfer'>('transfer');
  const [transferAccountId, setTransferAccountId] = useState('');
  const [transferPaidAt, setTransferPaidAt] = useState<string>();
  const [paidAt, setPaidAt] = useState(vietnamPaymentTime);
  const [amount, setAmount] = useState<string>();
  const [reason, setReason] = useState('');
  const attempt = useRef<{ key: string; file: File; fields: string } | null>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void depositRefundRequest<DepositRefundState>(`?item_id=${itemId}`, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setState(value); })
      .catch(cause => { if (!controller.signal.aborted) setError((cause as Error).message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [itemId, refresh]);
  useEffect(() => { if (error) statusRef.current?.focus(); }, [error]);
  const original = state?.vouchers.find(voucher => String(voucher.id) === replaceId);
  const pending = state?.requests.find(row => row.status === 'pending');
  const accounts = state?.accounts.filter(account => account.method === method) ?? [];
  const transferAccounts = state?.accounts.filter(account => account.method === transferMethod) ?? [];
  const selectedTransferAccount = transferAccountId || (transferAccounts.length === 1 ? String(transferAccounts[0].id) : '');
  const selectedAccount = accountId || (!original && accounts.length === 1 ? String(accounts[0].id) : '');
  const max = (state?.held ?? 0) + (original?.amount ?? 0);
  const suggestedAmount = amount ?? (!split && max > 0 ? String(max) : '');
  const total = Number(suggestedAmount) + (split ? Number(transferAmount) : 0);
  const transferTime = transferPaidAt ?? paidAt;
  const noAmount = max <= 0 && state?.vouchers.length;
  const block = state?.blocked_reason || (pending ? 'Ghi phiếu hoặc bỏ yêu cầu cũ trước khi nhập yêu cầu mới.' :
    !state?.can_submit ? 'Tài khoản chưa có quyền bổ sung hoàn cọc cho cơ sở này.' :
    !accounts.length || split && !transferAccounts.length ? 'Chưa có két hoặc tài khoản chi đang hoạt động cho hình thức đã chọn.' : '');
  function selectVoucher(id: string) {
    const voucher=state?.vouchers.find(row=>String(row.id)===id);
    setReplaceId(id); setAmount(voucher?String(voucher.amount):undefined); setAccountId('');
    setSplit(false); setTransferAmount(''); setTransferAccountId(''); setTransferPaidAt(undefined);
    if(voucher){
      const previousMethod=voucher.method==='Tiền mặt'?'cash':voucher.method==='CK tài khoản công ty'?'company_transfer':'transfer';
      setMethod(previousMethod);
      setPaidAt(vietnamPaymentTime(new Date(voucher.paid_at)));
      if(state?.accounts.some(account=>account.id===voucher.account_id&&account.method===previousMethod))setAccountId(String(voucher.account_id));
    }
  }

  function changeMethod(next: PaymentMethod | 'split') {
    setSplit(next === 'split');
    if (next === 'split') {
      if (method !== 'cash') {
        setTransferMethod(method);
        setTransferAccountId(selectedAccount);
        setAccountId('');
      }
      setMethod('cash');
      setAmount('');
      setTransferAmount('');
      setTransferPaidAt(undefined);
      return;
    }
    setMethod(next);
    setAccountId('');
    if (split) setAmount(undefined);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!state || busy || loading || block || noAmount) return;
    setError('');
    setMessage('');
    const form = new FormData(event.currentTarget);
    const file = event.currentTarget.querySelector<HTMLInputElement>('input[name="evidence"]')?.files?.[0];
    if (!(file instanceof File) || !file.size) { setError('Chọn ảnh chứng từ hoàn cọc.'); return; }
    const timePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
    if (!timePattern.test(paidAt) || split && !timePattern.test(transferTime)) { setError('Nhập đầy đủ ngày giờ chi thực tế.'); return; }
    if (!/^[1-9]\d{0,12}$/.test(suggestedAmount) || split && !/^[1-9]\d{0,12}$/.test(transferAmount) || total > max) {
      setError('Nhập số tiền dương cho từng khoản. Tổng tiền hoàn phải nằm trong số cọc được hoàn.'); return;
    }
    if (!reason.trim()) { setError('Nhập lý do bổ sung hoặc sửa phiếu chi.'); return; }
    const fields = { item_id: String(itemId), amount: suggestedAmount, method, account_id: selectedAccount, paid_at: paidAt,
      reason: reason.trim(), replaces_id: replaceId, replaces_revision: original?.revision || '',
      ...(split ? { transfer_part: JSON.stringify({method:transferMethod,amount:transferAmount,account_id:Number(selectedTransferAccount),paid_at:transferTime}) } : {}) };
    const fingerprint = JSON.stringify(fields);
    if (attempt.current?.fields !== fingerprint || attempt.current.file !== file) {
      attempt.current = { key: crypto.randomUUID(), fields: fingerprint, file };
    }
    const active = attempt.current;
    const formElement = event.currentTarget;
    setBusy(true);
    try {
      const prepared = await prepareRecordPhoto(file);
      form.set('evidence', prepared);
      form.set('id', active.key);
      for (const [key, value] of Object.entries(fields)) form.set(key, value);
      const result = await depositRefundRequest<DepositRefundRequest>('', { method: 'POST', body: form });
      attempt.current = null;
      formElement.reset();
      setAmount(undefined); setReason(''); setReplaceId('');
      setSplit(false); setTransferAmount(''); setTransferAccountId(''); setTransferPaidAt(undefined);
      setMessage(result.payment_parts?.length ? `Đã ghi ${result.payment_parts.map(part=>`phiếu chi #${part.transaction_id}`).join(' và ')}. Tổng hoàn ${formatMoney(result.amount)}.`
        : result.transaction_id ? `Đã ghi phiếu chi #${result.transaction_id}.` : depositRefundStatus[result.status]);
      setRefresh(value => value + 1);
      onSaved();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function resolveLegacy() {
    if (!pending || !legacyDecision || !state?.can_submit || busy || loading || (legacyDecision === 'approve' && state.blocked_reason)) return;
    setLegacyDecision(undefined);
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const saved = await depositRefundRequest<DepositRefundRequest>('', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: pending.id, decision: legacyDecision, note: legacyDecision === 'reject' ? 'Bỏ yêu cầu cũ từ hồ sơ hoàn cọc.' : '' }) });
      setMessage(saved.transaction_id ? `Đã ghi phiếu chi #${saved.transaction_id}.` : 'Đã bỏ yêu cầu hoàn cọc cũ.');
      onSaved();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setRefresh(value => value + 1);
      setBusy(false);
    }
  }

  return <><Dialog title={state ? `Bổ sung hoàn cọc · ${state.code}` : 'Bổ sung hoàn cọc'} onClose={() => { if (!busy) onClose(); }} dismissOnBackdrop={false}>
    <div className="mg-dialog-body">
      {loading && <p role="status">Đang đối chiếu tiền cọc và phiếu chi…</p>}
      {error && <p ref={statusRef} tabIndex={-1} className="mg-field-error" role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!state && !loading && <button type="button" className="mg-button" onClick={() => setRefresh(value => value + 1)}>Tải lại</button>}
      {state && <>
        <p><strong>Cọc còn giữ {formatMoney(state.held)}</strong></p>
        {state.vouchers.length > 0 && <ul className="mg-operation-picks">{state.vouchers.map(row =>
          <li key={row.id}><span>Phiếu #{row.id} · {formatMoney(row.amount)} · {row.method} · {row.account} · {formatDateTime(row.paid_at)}</span>{state.can_submit && !state.blocked_reason && !pending && <button type="button" className="mg-button" disabled={busy||loading} onClick={()=>selectVoucher(String(row.id))}>Sửa phiếu</button>}</li>)}</ul>}
        {state.requests.length > 0 && <details open={pending ? true : undefined}>
          <summary>Yêu cầu hoàn cọc ({state.requests.length})</summary>
          <ul className="mg-operation-picks">{state.requests.map(row => <li key={row.id}>
            <strong>{depositRefundStatus[row.status]} · {formatMoney(row.amount)}{row.transaction_id ? ` · Phiếu #${row.transaction_id}` : ''}</strong>
            <span>{row.actor} · {row.account_label} · {row.reason}</span>
            {row.reviewer && <span>{row.reviewer}{row.review_note ? ` · ${row.review_note}` : ''}</span>}
            <a href={`${depositRefundUrl}?evidence=${row.id}`} target="_blank" rel="noreferrer">Xem chứng từ</a>
            {row.payment_parts && <ul>{row.payment_parts.map(part=><li key={part.transaction_id}>
              Phiếu #{part.transaction_id} · {formatMoney(part.amount)} · {part.account_label} · {formatDateTime(`${part.paid_at}:00+07:00`)}
            </li>)}</ul>}
            {row.status === 'pending' && state.can_submit && <div className="mg-heading-actions">
              <button type="button" className="mg-button" disabled={busy || loading} onClick={() => setLegacyDecision('reject')}>Bỏ yêu cầu cũ</button>
              <button type="button" className="mg-button mg-button-primary" disabled={busy || loading || Boolean(state.blocked_reason)}
                onClick={() => setLegacyDecision('approve')}>Ghi phiếu từ yêu cầu cũ</button>
            </div>}
          </li>)}</ul>
        </details>}
        {block && <p role="status">{block}</p>}
        {state.can_submit && !state.blocked_reason && !pending && <form onSubmit={save}>
          <fieldset disabled={loading || busy} className="mg-form-grid mg-contract-grid-two">
            {state.vouchers.length > 0 && <label className="mg-field mg-field-wide">Thao tác
              <select aria-label="Thao tác" value={replaceId} onChange={event => selectVoucher(event.target.value)}>
                <option value="">{state.held > 0 ? 'Bổ sung phần cọc còn giữ' : 'Chọn phiếu chi cần sửa'}</option>
                {state.vouchers.map(row => <option key={row.id} value={row.id}>Sửa phiếu #{row.id} · {formatMoney(row.amount)}</option>)}
              </select>
            </label>}
            <label className="mg-field">{split ? 'Tiền mặt đã hoàn (VNĐ)' : 'Số tiền đã hoàn (VNĐ)'}
              <input required inputMode="numeric" value={suggestedAmount}
                onChange={event => setAmount(event.target.value.replace(/\D/g, '').slice(0, 13))} />
            </label>
            <label className="mg-field">Hình thức
              <select aria-label="Hình thức" value={split ? 'split' : method} onChange={event => changeMethod(event.target.value as PaymentMethod | 'split')}>
                {PAYMENT_METHODS.map(row => <option key={row.value} value={row.value}>{row.label}</option>)}
                <option value="split">Tiền mặt + Chuyển khoản</option>
              </select>
            </label>
            <label className="mg-field mg-field-wide">{split ? 'Két chi tiền mặt' : 'Két hoặc tài khoản chi'}
              <select aria-label={split ? 'Két chi tiền mặt' : 'Két hoặc tài khoản chi'} required value={selectedAccount} onChange={event => setAccountId(event.target.value)}>
                <option value="">Chọn nguồn đã chi</option>
                {accounts.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
              </select>
            </label>
            <div className="mg-field mg-field-wide">
              <label htmlFor="deposit-refund-time">{split ? 'Ngày giờ chi tiền mặt' : 'Ngày giờ chi thực tế'}</label>
              <DateTime24Controls id="deposit-refund-time" label={split ? 'Ngày giờ chi tiền mặt' : 'Ngày giờ chi hoàn cọc thực tế'} value={paidAt} onChange={setPaidAt} />
            </div>
            {split && <>
              <label className="mg-field">Tiền chuyển khoản đã hoàn (VNĐ)
                <input required inputMode="numeric" value={transferAmount} onChange={event => setTransferAmount(event.target.value.replace(/\D/g, '').slice(0, 13))} />
              </label>
              <label className="mg-field">Hình thức chuyển khoản
                <select value={transferMethod} onChange={event => { setTransferMethod(event.target.value as typeof transferMethod); setTransferAccountId(''); }}>
                  {PAYMENT_METHODS.filter(row=>row.value!=='cash').map(row=><option key={row.value} value={row.value}>{row.label}</option>)}
                </select>
              </label>
              <label className="mg-field mg-field-wide">Tài khoản chi chuyển khoản
                <select required value={selectedTransferAccount} onChange={event => setTransferAccountId(event.target.value)}>
                  <option value="">Chọn tài khoản chi</option>
                  {transferAccounts.map(row=><option key={row.id} value={row.id}>{row.label}</option>)}
                </select>
              </label>
              <div className="mg-field mg-field-wide">
                <label htmlFor="deposit-refund-transfer-time">Ngày giờ chuyển khoản</label>
                <DateTime24Controls id="deposit-refund-transfer-time" label="Ngày giờ chuyển khoản" value={transferTime} onChange={setTransferPaidAt} />
              </div>
              <p className="mg-field-wide">Tổng hoàn <strong>{formatMoney(total)}</strong> / tối đa {formatMoney(max)}. Hệ thống ghi hai phiếu chi trong cùng một lần lưu.</p>
            </>}
            <label className="mg-field mg-field-wide">Lý do<textarea value={reason} onChange={event => setReason(event.target.value)} required maxLength={500} /></label>
            <label className="mg-field mg-field-wide">Ảnh chứng từ<input name="evidence" type="file" accept="image/*" required /></label>
          </fieldset>
          {original && <section aria-label="Đối chiếu trước và sau khi sửa"><h3>Đối chiếu trước và sau khi sửa</h3>
            <p><strong>Trước:</strong> {formatMoney(original.amount)} · {original.method} · {original.account} · {formatDateTime(original.paid_at)}</p>
            <p><strong>Sau:</strong> {suggestedAmount ? formatMoney(Number(suggestedAmount)) : 'Chưa nhập số tiền'} · {PAYMENT_METHODS.find(row=>row.value===method)?.label} · {accounts.find(row=>String(row.id)===selectedAccount)?.label || 'Chưa chọn tài khoản'} · {paidAt ? formatDateTime(paidAt) : 'Chưa chọn ngày giờ'}</p>
            {split && <p>{transferAmount ? formatMoney(Number(transferAmount)) : 'Chưa nhập tiền chuyển khoản'} · {PAYMENT_METHODS.find(row=>row.value===transferMethod)?.label} · {transferAccounts.find(row=>String(row.id)===selectedTransferAccount)?.label || 'Chưa chọn tài khoản'} · {transferTime ? formatDateTime(transferTime) : 'Chưa chọn ngày giờ'}</p>}
            <p>Khi lưu, hệ thống hủy hiệu lực phiếu #{original.id} và ghi {split ? 'hai phiếu' : 'phiếu'} thay thế.</p></section>}
          {noAmount ? <p role="status">Cọc đã hoàn hết. Chọn phiếu chi cần sửa.</p> : null}
          <button type="submit" className="mg-button mg-button-primary" disabled={loading || busy || Boolean(block) || Boolean(noAmount)}
            title={block || (noAmount ? 'Chọn phiếu chi cần sửa.' : undefined)}>
            {busy ? 'Đang lưu…' : original ? 'Ghi phiếu thay thế' : 'Ghi phiếu chi hoàn cọc'}
          </button>
        </form>}
      </>}
    </div>
    <div className="mg-dialog-footer">
      <button type="button" className="mg-button" onClick={onClose} disabled={busy}>Đóng</button>
      {state?.can_send_telegram && state.vouchers.length > 0 && <button type="button" className="mg-button" disabled={busy || loading} onClick={onTelegram}>Xem trước Telegram trả xe</button>}
    </div>
  </Dialog>{pending && legacyDecision && <Dialog title={legacyDecision === 'approve' ? 'Ghi phiếu từ yêu cầu cũ' : 'Bỏ yêu cầu hoàn cọc cũ'}
    onClose={() => setLegacyDecision(undefined)} dismissOnBackdrop={false}>
    <div className="mg-dialog-body">
      <p>{formatMoney(pending.amount)} · {pending.account_label} · {formatDateTime(`${pending.paid_at}:00+07:00`)}</p>
      {legacyDecision === 'approve' && pending.replaces_id && <p>Sẽ hủy hiệu lực phiếu #{pending.replaces_id} và ghi phiếu thay thế.</p>}
      {legacyDecision === 'reject' && <p>Yêu cầu sẽ được lưu trong lịch sử với trạng thái đã bỏ.</p>}
    </div>
    <div className="mg-dialog-footer">
      <button type="button" className="mg-button" onClick={() => setLegacyDecision(undefined)}>Quay lại</button>
      <button type="button" className={`mg-button ${legacyDecision === 'approve' ? 'mg-button-primary' : 'mg-button-danger'}`}
        onClick={() => { void resolveLegacy(); }}>{legacyDecision === 'approve' ? 'Xác nhận ghi phiếu' : 'Xác nhận bỏ yêu cầu'}</button>
    </div>
  </Dialog>}</>;
}
