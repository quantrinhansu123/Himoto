// Run through check-mobile-finance-sql.cjs --corrections-only on disposable PGlite.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

module.exports = async function ({ pg, raw, api, web, service, drafter, request, checks }) {
  const actor = { ...drafter, scope_all: true };
  const company = { amount: '200000', method: 'company_transfer', account_id: 2 };
  const personal = { amount: '200000', method: 'transfer', account_id: 4 };
  const reason = 'Đối chiếu tài khoản thực nhận sau chuyển cơ sở';
  await pg.exec(`
    INSERT INTO himoto.banks VALUES (4,'QA','QA','0004',23,'unknown','active'),(5,'QA','QA','0005',23,'personal','inactive');
    INSERT INTO himoto.orders(id,contract_number,order_status,store_id,total,pid,first_deposit_amount,additional_deposit_amount,total_rental_fees,rent_at,return_at,draft_payload)
      VALUES (9701,'MOVE9701','renting',23,'400000',2400000,1500000,500000,400000,'2026-12-24T01:00Z','2026-12-26T01:00Z','{}');
    INSERT INTO himoto.vehicles VALUES (29701,'Xe QA','MOVE9701');
    INSERT INTO himoto.order_vehicle_details(id,order_id,vehicle_id,type,rent_at,return_at,hiring_fee,total_renewal_amount)
      VALUES (19701,9701,29701,'day','2026-12-24T01:00Z','2026-12-26T01:00Z',400000,0);
    INSERT INTO himoto.transactions(order_id,name,type,value,status,created_at,user_id,store_id,bank_id,payment_method,bank_owner_type)
      VALUES (9701,'order:deposit','in',2000000,'approved','2026-12-24T01:00Z',8,24,2,2,'company'),
             (9701,'order:rental_fees','in',400000,'approved','2026-12-24T01:00Z',8,24,2,2,'company');
  `);
  const rows = async () => (await pg.query('SELECT *,xmin::text AS revision FROM himoto.transactions WHERE order_id=9701 ORDER BY id')).rows;
  const original = await rows();
  const rental = original[1].id;
  const input = (state, parts) => ({
    revision: state.revision, deposit_amount: state.deposit_amount ?? state.depositAmount, reason,
    receipts: state.receipts.map(r => r.id === rental ? { ...r, parts } : r),
  });
  const save = async (body, user = actor) => {
    await raw.query('BEGIN');
    try {
      const result = await service.updateReceiptCorrections(raw, 9701, user, body);
      await raw.query('COMMIT');
      return result;
    } catch (error) {
      await raw.query('ROLLBACK');
      throw error;
    }
  };
  const state = await service.readReceiptCorrections(raw, 9701, actor);
  assert.deepEqual(state.reclassifiable_receipt_ids, []);
  assert.deepEqual(state.other_store_receipt_ids, original.map(t => t.id));
  const body = { ...input(state, [company, personal]), request_id: randomUUID() };
  await assert.rejects(() => save(body, { ...drafter, scope_all_read: true, scope_all_operations: true }), e => e.status === 403);
  await assert.rejects(() => save(body, { ...actor, permissions: ['contracts.read'] }), e => e.status === 403);
  const invalid = async (part, status = 409) => {
    const bad = { ...input(state, [company, part]), request_id: randomUUID() };
    await assert.rejects(() => save(bad), e => e.status === status);
    assert.deepEqual(await rows(), original);
  };
  await invalid({ ...personal, store_id: 24 }, 400);
  await invalid({ ...personal, amount: '200001' });
  await invalid({ ...personal, account_id: 3 }); // Unrelated private bank, original store
  await invalid({ ...personal, account_id: 5 }); // Inactive bank
  await invalid({ ...personal, account_id: 2 }); // Company bank as personal
  await invalid({ ...personal, method: 'cash', account_id: 2 }); // Till at previous store
  const wrongKind = structuredClone(body);
  wrongKind.receipts[0].deposit = false;
  await assert.rejects(() => save(wrongKind), e => e.status === 409);
  checks.push('Foreign splits require write scope and valid allocation. Invalid second parts roll back the whole edit');
  const saved = await save(body);
  assert.deepEqual(saved.other_store_receipt_ids, original.map(t => t.id));
  await save(body);
  await assert.rejects(() => save({ ...body, request_id: randomUUID() }), e => e.status === 409);
  const split = await rows();
  assert.deepEqual(split[0], original[0]);
  assert.equal(split[1].id, rental);
  assert.deepEqual(split.slice(1).map(r => [r.value, r.store_id, r.bank_id, r.bank_owner_type, r.user_id]),
    [[200000, 24, 2, 'company', 8], [200000, 23, 4, 'personal', actor.id]]);
  assert(split.slice(1).every(r => +new Date(r.created_at) === +new Date(original[1].created_at)));
  const order = (await pg.query('SELECT * FROM himoto.orders WHERE id=9701')).rows[0];
  assert.deepEqual([order.store_id, order.pid, order.first_deposit_amount, order.additional_deposit_amount], [23, 2400000, 1500000, 500000]);
  const history = order.draft_payload.management_composer.receipt_corrections;
  assert.equal(history.length, 1);
  assert.deepEqual([history[0].actor_id, history[0].reason, history[0].before[0].store_id], [actor.id, reason, 24]);
  assert.deepEqual(history[0].after[0].parts.map(p => [p.transaction_id, p.store_id]), [[rental, 24], [split[2].id, 23]]);
  const paid = await web.readPaymentContext(raw, 9701);
  assert.deepEqual([paid.paid_amount, paid.company_paid_amount, paid.deposit_held, paid.remaining], [400000, 2200000, 2000000, 0]);
  checks.push('Transferred contract keeps original deposit, company branch, total, paid time and traceable split on a web retry');

  const mobile = await api.readMobileReceiptCorrections(actor, '9701');
  assert.deepEqual(mobile.receipts, (await service.readReceiptCorrections(raw, 9701, actor)).receipts);
  const reversed = input(mobile, [
    { amount: '80000', method: 'cash', account_id: 1 }, { ...company, amount: '120000' },
  ]);
  const key = randomUUID();
  const write = () => api.writeMobileContractCorrection(actor, '9701', 'receipts', request(reversed, key));
  assert.equal((await write()).receipt.replayed, false);
  assert.equal((await write()).receipt.replayed, true);
  const updated = await rows();
  assert.deepEqual(updated[0], original[0]);
  assert.deepEqual(updated[2], split[2]);
  assert.deepEqual(updated.slice(1).map(r => [r.value, r.store_id, r.cash_id, r.bank_id]),
    [[80000, 23, 1, null], [200000, 23, null, 4], [120000, 24, null, 2]]);
  assert.equal((await web.readPaymentContext(raw, 9701)).paid_amount, 400000);
  checks.push('Mobile and web agree when the first part goes to a new till and the second stays with the original company receipt');

  await pg.exec(`UPDATE himoto.transactions SET store_id=NULL WHERE order_id=9701 AND name='order:deposit';
    UPDATE himoto.transactions SET store_id=24,cash_id=NULL,bank_id=3,payment_method=2,bank_owner_type='personal' WHERE id=${rental};`);
  const legacy = await service.readReceiptCorrections(raw, 9701, actor);
  const missing = structuredClone(legacy.receipts);
  missing[0].parts[0].account_id = 0;
  await assert.rejects(() => save({ ...input(legacy, []), receipts: missing, request_id: randomUUID() }),
    e => e.status === 409 && /cơ sở thu tiền/.test(e.message));
  const retained = input(legacy, [{ ...personal, account_id: 3, amount: '40000' }, { ...personal, amount: '40000' }]);
  await save({ ...retained, request_id: randomUUID() });
  const final = await rows();
  assert.equal(final[0].store_id, null);
  assert.deepEqual([final[1].bank_id, final[1].store_id, final.at(-1).bank_id, final.at(-1).store_id], [3, 24, 4, 23]);
  checks.push('No branch is guessed for legacy receipts. An active original private bank may be retained on a split');
};
