const assert = require('node:assert/strict');
const path = require('node:path');
const { load } = require('./check-contract-payments.cjs');
const root = path.resolve(__dirname, '../src');

async function main() {
  const server = load(path.join(root, 'lib/server/contract-renewals'));
  const shared = load(path.join(root, 'lib/management/contract-renewals'));
  assert.equal(shared.renewalItemVisible({completed_at:'2026-11-11T08:00:00Z',order_status:'bad_debt'}),true);
  assert.equal(shared.renewalItemVisible({completed_at:'2026-11-11T08:00:00Z',order_status:'renting'}),false);
  assert.equal(shared.renewalItemVisible({completed_at:'2026-11-11T08:00:00Z',order_status:'completed'},true),true);
  assert.equal(shared.renewalItemVisible({completed_at:null,order_status:'overdue'}),true);
  const {contractRenewBlockReason}=load(path.join(root,'lib/management/blocked-actions'));
  assert.equal(contractRenewBlockReason('bad_debt',false),null);
  assert(contractRenewBlockReason('bad_debt',true));
  assert(contractRenewBlockReason('completed',false));
  assert(load(path.join(root,'lib/management/contract-payments')).RENEWABLE_STATUSES.includes('bad_debt'));
  const {addRentalDuration}=load(path.join(root,'lib/management/rental-time'));
  assert.equal(addRentalDuration('2026-10-15T09:30:00Z',7,'day'),'2026-10-22T16:30');
  assert.equal(addRentalDuration('2026-10-23T08:04:00Z',4,'day'),'2026-10-27T15:04');
  assert.equal(addRentalDuration('2026-10-23T16:30:00Z',2,'hour'),'2026-10-24T01:30');
  const checks = [];
  const base = { item_id: 101, item_revision: '1', order_revision: '2', return_at: '2026-01-20T10:00', amount: '300', note: ' QA ' };
  assert.equal(server.parseRenewalInput(base).note, 'QA');
  assert.equal(server.parseRenewalInput({ ...base, amount: '0' }).amount, '0');
  assert.equal(server.parseRenewalInput({ ...base, source_staff_id: 0 }).source_staff_id, 0);
  assert.throws(()=>server.parseRenewalInput({ ...base, source_staff_id:'12' }));
  const {renewalRevenueSources}=load(path.join(root,'lib/server/renewal-revenue-source'));
  const staffDb={query:async()=>({rows:[{id:7,full_name:'Kiều Phương Anh',staff_code:'QA-7',position:'NVKD'},{id:8,full_name:'Người lập khác',staff_code:'QA-8',position:'QLCN'}]})};
  assert.deepEqual((await renewalRevenueSources(staffDb,{store_id:23,customer_source:'Kiều Phương Anh'})).selected,{id:7,name:'Kiều Phương Anh'});
  assert.equal((await renewalRevenueSources(staffDb,{store_id:23,customer_source:'chưa xác minh'})).selected.name,'Cửa hàng');
  assert.equal((await renewalRevenueSources(staffDb,{store_id:23,customer_source:'TLS',draft_payload:{management_composer:{draft:{tls_staff_id:'7'}}}})).selected.id,7);
  assert.equal(server.parseRenewalInput({ ...base, expected_amount: '280' }).expected_amount, '280');
  assert.equal(shared.renewalDurationUnits('2026-10-29T18:09','2026-11-02T18:09'),4);
  assert.equal(shared.renewalDurationUnits('2026-10-29T11:09:00Z','2026-10-29T20:09','hour'),2);
  assert.equal(shared.renewalDurationUnits('2026-10-29T18:09','2026-10-28T18:09'),null);
  assert.match(shared.renewalFeeWarning(250000,1000000),/750.000/);
  assert.equal(shared.renewalFeeWarning(1000000,250000),'');
  const outside = server.parseRenewalInput({ ...base, outside_amount: '50000', outside_name: ' Phí gửi xe ' });
  assert.equal(outside.outside_amount, '50000');
  assert.equal(outside.outside_name, 'Phí gửi xe');
  assert.throws(() => server.parseRenewalInput({ ...base, outside_amount: '50000' }));
  assert.throws(() => server.parseRenewalInput({ ...base, outside_amount: '01', outside_name: 'X' }));
  assert.throws(() => server.parseRenewalInput({ ...base, request_id: '11111111-1111-4111-8111-111111111111', outside_amount: '1000', outside_name: 'Phí gửi', receipt: { method: 'company_transfer', account_id: 1, paid_at: '2026-10-27T10:00' } }), /tài khoản công ty/);
  for (const patch of [{ amount: '-1' }, { amount: '1.5' }, { amount: '01' }, { amount: 300 }, { expected_amount: '01' }, { expected_amount: 280 }, { return_at: '2026-02-30T10:00' }, { return_at: '' }, { item_id: 0 }, { item_revision: '' }, { order_revision: 'x' }, { total: '1' }, { note: 'a'.repeat(2001) }]) {
    assert.throws(() => server.parseRenewalInput({ ...base, ...patch }));
  }
  const now = Date.parse('2026-01-03T12:30:00Z');
  assert.deepEqual(shared.overdueParts('2026-01-01T10:00:00Z', now), { minutes: 3030, days: 2, hours: 3 });
  assert.deepEqual(shared.overdueParts('2026-02-01T10:00:00Z', now), { minutes: 0, days: 0, hours: 0 });
  checks.push('strict renewal input (ids, revisions, Vietnam date, integer VNĐ, allowlisted fields); overdue days/hours split');

  // Stop at revision validation to exercise date bounds without business writes.
  const rental = { rent_at: '2026-01-01T10:00:00+07:00', completed_at: null, order_status: 'overdue', order_revision: 'changed', item_revision: '1' };
  const dateDb = { query: async sql => {
    if (sql.startsWith('SET LOCAL')) return { rows: [] };
    if (sql.includes('FOR UPDATE OF d,o')) return { rows: [rental] };
    throw new Error('Unexpected write or query in date-bound test');
  } };
  await assert.rejects(server.recordContractRenewal(dateDb, 1, 143, { ...base, occurred_at: '2026-01-21T09:00' }), error => error.status === 409 && /vừa được cập nhật/.test(error.message));
  await assert.rejects(server.recordContractRenewal(dateDb, 1, 143, { ...base, occurred_at: '2025-12-31T09:00' }), error => error.status === 409);
  const future = '2099-11-06T16:28';
  assert.equal(shared.validRenewalTime(future),true);
  assert.equal(shared.validRenewalTime('2099-02-30T16:28'),false);
  assert.equal(server.parseRenewalInput({...base,occurred_at:future}).occurred_at,future);
  const paidFuture=server.parseRenewalInput({...base,occurred_at:future,request_id:'11111111-1111-4111-8111-111111111111',receipt:{method:'cash',account_id:1,paid_at:future}});
  assert.equal(paidFuture.receipt.paid_at,future);
  const payments=load(path.join(root,'lib/server/contract-payments'));
  const paymentInput={...paidFuture.receipt,request_id:paidFuture.request_id,revision:'2',amount:'300',note:'Gia hạn'};
  assert.throws(()=>payments.parseContractPayment(paymentInput),/tương lai/);
  assert.equal(payments.parseContractPayment(paymentInput,{allowFutureTime:true}).paid_at,future);
  const stopAtDatabase = {query: async () => {throw new Error('QA reached database');}};
  await assert.rejects(payments.recordContractPayment(stopAtDatabase,1,143,paymentInput,{page:1,size:0}),/tương lai/);
  await assert.rejects(payments.recordContractPayment(stopAtDatabase,1,143,paymentInput,{page:1,size:0},{allowFutureTime:true}),/QA reached database/);
  await assert.rejects(server.recordContractRenewal(dateDb, 1, 143, { ...base, occurred_at: future }), error => error.status === 409);
  rental.completed_at = '2026-01-22T10:00:00+07:00';
  rental.order_status = 'completed';
  await assert.rejects(server.recordContractRenewal(dateDb, 1, 143, { ...base, occurred_at: '2026-01-21T09:00' }), error => error.status === 409 && /vừa được cập nhật/.test(error.message));
  await assert.rejects(server.recordContractRenewal(dateDb, 1, 143, { ...base, occurred_at: '2026-01-23T09:00' }), error => error.status === 409);
  checks.push('Renewals accept future and shifted dates, including collection; invalid calendar dates and ordinary future payments remain rejected (no business writes)');

  if (process.argv.includes('--live-temp')) {
    require('@next/env').loadEnvConfig(path.resolve(__dirname, '..'), false, { info() {}, error() {} });
    const c = await load(path.join(root, 'lib/server/himoto-database')).himotoPool.connect();
    const tables = ['order_vehicle_details', 'orders', 'vehicles','transactions'];
    const proxy = { query: async (sql, params) => {
      let rewritten = sql;
      rewritten = rewritten.replaceAll('himoto.management_mobile_renewals','pg_temp.qa_renewal_optional_mobile_ledger');
      for (const table of [...tables,'management_contract_notifications','management_contract_payments']) rewritten = rewritten.replaceAll(`himoto.${table}`, `pg_temp.qa_renewal_${table}`);
      assert(!rewritten.includes('himoto.'), 'All business SQL must use TEMP');
      return c.query(rewritten, params);
    } };
    const savepoint = async work => { await c.query('SAVEPOINT renewal_case'); try { const r = await work(); await c.query('RELEASE SAVEPOINT renewal_case'); return r; } catch (error) { await c.query('ROLLBACK TO SAVEPOINT renewal_case'); await c.query('RELEASE SAVEPOINT renewal_case'); throw error; } };
    const revisions = async (itemId = 101) => (await c.query('SELECT d.xmin::text AS item_revision,o.xmin::text AS order_revision FROM qa_renewal_order_vehicle_details d JOIN qa_renewal_orders o ON o.id=d.order_id WHERE d.id=$1', [itemId])).rows[0];
    const renew = async (patch = {}, orderId = 1) => {
      const fresh = await revisions(patch.item_id || 101);
      return savepoint(() => server.recordContractRenewal(proxy, orderId, 143, server.parseRenewalInput({ ...base, ...fresh, ...patch })));
    };
    try {
      await c.query('BEGIN');
      for (const table of tables) {
        await c.query(`CREATE TEMP TABLE qa_renewal_${table} (LIKE himoto.${table} INCLUDING DEFAULTS) ON COMMIT DROP`);
        await c.query(`ALTER TABLE qa_renewal_${table} ALTER COLUMN id DROP DEFAULT`);
      }
      for(const table of ['management_contract_notifications','management_contract_payments'])await c.query(`CREATE TEMP TABLE qa_renewal_${table} (LIKE himoto.${table} INCLUDING DEFAULTS) ON COMMIT DROP`);
      await c.query(`INSERT INTO qa_renewal_orders(id,contract_number,order_status,store_id,total,pid,return_at,draft_payload) VALUES
          (1,'QA-1','renting',23,'1000',400,'2026-01-10T10:00:00+07:00','{"order_items":[{"vehicle_id":100}]}'),(2,'QA-2','draft',23,'1000',0,NULL,NULL);
        INSERT INTO qa_renewal_vehicles(id,name,brand,type,year,store_id,current_store_id,license,status,created_by) VALUES(100,'Xe QA','Honda','xeso',2026,23,23,'QA-A','using',143);
        INSERT INTO qa_renewal_order_vehicle_details(id,order_id,vehicle_id,rent_at,return_at,total_renewal_amount) VALUES
          (101,1,100,'2026-01-01T10:00:00+07:00','2026-01-10T10:00:00+07:00',0),(102,1,100,'2026-01-01T10:00:00+07:00','2026-01-10T10:00:00+07:00',0),(201,2,100,'2026-01-01T10:00:00+07:00','2026-01-10T10:00:00+07:00',0);
        UPDATE qa_renewal_order_vehicle_details SET completed_at='2026-01-09T10:00:00+07:00' WHERE id=102;`);
      const first = await renew({ expected_amount: '280' });
      assert.equal(first.version, 2); assert.equal(first.total_amount, 1300); assert.equal(first.amount, 300);
      let order = (await c.query('SELECT total,pid,return_at,draft_payload FROM qa_renewal_orders WHERE id=1')).rows[0];
      assert.equal(order.total, '1300'); assert.equal(Number(order.pid), 400); assert.equal(order.return_at.toISOString(), '2026-01-20T03:00:00.000Z');
      assert.deepEqual(order.draft_payload.order_items, [{ vehicle_id: 100 }]);
      const v2 = order.draft_payload.management_composer.versions[0];
      assert.equal(v2.version, 2); assert.equal(v2.before_return_at, '2026-01-10T03:00:00.000Z'); assert.equal(v2.return_at, '2026-01-20T10:00:00+07:00');
      assert.equal(v2.before_total, 1000); assert.equal(v2.total, 1300); assert.equal(v2.license, 'QA-A'); assert(v2.overdue_minutes > 0);
      assert.equal(v2.expected_amount, 280); assert.equal(v2.amount_mismatch, true); assert.match(String(v2.warning), /Cảnh báo/);
      const item = (await c.query('SELECT return_at,total_renewal_amount FROM qa_renewal_order_vehicle_details WHERE id=101')).rows[0];
      assert.equal(item.return_at.toISOString(), '2026-01-20T03:00:00.000Z'); assert.equal(Number(item.total_renewal_amount), 300);
      checks.push('PostgreSQL TEMP: renewal moves the vehicle and contract return date, adds the fee to the contract total only (paid unchanged), keeps legacy payload and records version v2 with before/after values');
      await c.query('SAVEPOINT reserved_versions');
      await c.query(`INSERT INTO qa_renewal_management_contract_notifications(id,order_id,store_id,event_key,root_event_key,event_type,payload,status)
        VALUES('11111111-1111-4111-8111-111111111111',1,23,'renewal:1:8','renewal:1:8','renewal','{"renewal":{"version":8}}','manual');
        INSERT INTO qa_renewal_management_contract_payments(request_id,order_id,transaction_id,actor_id,request_hash,renewal_payload)
        VALUES('22222222-2222-4222-8222-222222222222',1,999,143,'qa','{"version":12}');`);
      const reserved=await renew({return_at:'2026-01-25T10:00',amount:'0'});assert.equal(reserved.version,13);
      await c.query('ROLLBACK TO SAVEPOINT reserved_versions');await c.query('RELEASE SAVEPOINT reserved_versions');
      checks.push('Renewal versions skip numbers retained by old notice keys and receipts even when the contract JSON lost those versions');
      const second = await renew({ return_at: '2026-01-25T10:00', amount: '0', note: '' });
      assert.equal(second.version, 3); assert.equal(second.total_amount, 1300);
      order = (await c.query('SELECT total,draft_payload FROM qa_renewal_orders WHERE id=1')).rows[0];
      assert.equal(order.total, '1300'); assert.equal(order.draft_payload.management_composer.versions.length, 2);
      checks.push('PostgreSQL TEMP: a second renewal appends v3; a zero fee keeps the contract total');
      const snapshot = JSON.stringify((await c.query('SELECT o.total,o.return_at,o.draft_payload,d.return_at AS item_return FROM qa_renewal_orders o JOIN qa_renewal_order_vehicle_details d ON d.order_id=o.id AND d.id=101 WHERE o.id=1')).rows[0]);
      await assert.rejects(renew({ return_at: '2026-01-24T10:00' }), e => e.status === 409);
      await assert.rejects(renew({ order_revision: '1' }), e => e.status === 409);
      await assert.rejects(renew({ item_revision: '1' }), e => e.status === 409);
      await assert.rejects(renew({ item_id: 102, return_at: '2026-02-01T10:00' }), e => e.status === 404);
      await assert.rejects(renew({ item_id: 201, return_at: '2026-02-01T10:00' }, 1), e => e.status === 404);
      await assert.rejects(renew({ item_id: 201, return_at: '2026-02-01T10:00' }, 2), e => e.status === 409);
      for (const status of ['completed', 'cancelled']) {
        await c.query('UPDATE qa_renewal_orders SET order_status=$1 WHERE id=1', [status]);
        await assert.rejects(renew({ return_at: '2026-02-01T10:00' }), e => e.status === 409);
      }
      await c.query("UPDATE qa_renewal_orders SET order_status='renting' WHERE id=1");
      assert.equal(JSON.stringify((await c.query('SELECT o.total,o.return_at,o.draft_payload,d.return_at AS item_return FROM qa_renewal_orders o JOIN qa_renewal_order_vehicle_details d ON d.order_id=o.id AND d.id=101 WHERE o.id=1')).rows[0]), snapshot);
      checks.push('PostgreSQL TEMP: earlier date, stale order/vehicle revision, returned vehicle, vehicle of another contract, draft/completed/cancelled contracts change nothing');
      await c.query('SAVEPOINT historical_renewal');
      await c.query(`UPDATE qa_renewal_orders SET order_status='completed' WHERE id=1;UPDATE qa_renewal_order_vehicle_details SET completed_at='2026-02-10T10:00+07' WHERE id=101`);
      const actual=(await c.query('SELECT completed_at FROM qa_renewal_order_vehicle_details WHERE id=101')).rows[0].completed_at;
      const historical=await renew({occurred_at:'2026-01-21T09:00',return_at:'2026-02-01T10:00',note:'Forgot original extension'});
      assert.equal(historical.amount,300);
      const historicalOrder=(await c.query('SELECT draft_payload,order_status FROM qa_renewal_orders WHERE id=1')).rows[0];
      assert.equal(historicalOrder.order_status,'wait_payment');assert.equal(historicalOrder.draft_payload.management_composer.versions.at(-1).occurred_at,'2026-01-21T09:00:00+07:00');
      assert.deepEqual((await c.query('SELECT completed_at FROM qa_renewal_order_vehicle_details WHERE id=101')).rows[0].completed_at,actual);
      assert.equal((await c.query('SELECT status FROM qa_renewal_vehicles WHERE id=100')).rows[0].status,'using');
      const shifted=await renew({occurred_at:'2026-02-11T09:00',return_at:'2026-02-12T10:00',note:'Recorded after vehicle return'});
      assert.equal(shifted.amount,300);
      assert.deepEqual((await c.query('SELECT completed_at FROM qa_renewal_order_vehicle_details WHERE id=101')).rows[0].completed_at,actual);
      checks.push('TEMP historical renewal retains actual return/current stock, records actual occurrence separately from entry and opens only unpaid debt');
      await c.query('ROLLBACK TO SAVEPOINT historical_renewal');await c.query('RELEASE SAVEPOINT historical_renewal');
      await c.query('SAVEPOINT bad_debt_renewal');
      const badDebt={at:'2026-01-15T10:00:00+07:00',note:'Existing bad debt'};
      await c.query(`UPDATE qa_renewal_orders SET order_status='bad_debt',draft_payload=jsonb_set(draft_payload::jsonb,'{management_composer,lifecycle}',$1::jsonb)::json WHERE id=1`,[JSON.stringify({bad_debt:badDebt})]);
      const extended=await renew({return_at:'2026-02-01T10:00',amount:'300'});
      assert.equal(extended.total_amount,1600);
      const debtOrder=(await c.query('SELECT order_status,total,pid,draft_payload FROM qa_renewal_orders WHERE id=1')).rows[0];
      assert.equal(debtOrder.order_status,'bad_debt');assert.equal(Number(debtOrder.pid),400);
      assert.deepEqual(debtOrder.draft_payload.management_composer.lifecycle.bad_debt,badDebt);
      assert.equal(debtOrder.draft_payload.management_composer.versions.at(-1).amount,300);
      assert.equal((await c.query('SELECT status FROM qa_renewal_vehicles WHERE id=100')).rows[0].status,'using');
      const recoveredDate=(await c.query('SELECT completed_at FROM qa_renewal_order_vehicle_details WHERE id=102')).rows[0].completed_at;
      await renew({item_id:102,return_at:'2026-02-05T10:00'});
      assert.deepEqual((await c.query('SELECT completed_at FROM qa_renewal_order_vehicle_details WHERE id=102')).rows[0].completed_at,recoveredDate);
      for(const closure of ['bad_debt_closure','payment_closure']) {
        await c.query(`UPDATE qa_renewal_orders SET draft_payload=jsonb_set(draft_payload::jsonb,$1::text[],'{"at":"2026-02-01"}'::jsonb)::json WHERE id=1`,[['management_composer','lifecycle',closure]]);
        await assert.rejects(renew({return_at:'2026-02-05T10:00'}),e=>e.status===409&&/đã đóng/.test(e.message));
        await c.query(`UPDATE qa_renewal_orders SET draft_payload=(draft_payload::jsonb #- $1::text[])::json WHERE id=1`,[['management_composer','lifecycle',closure]]);
      }
      await c.query('ROLLBACK TO SAVEPOINT bad_debt_renewal');await c.query('RELEASE SAVEPOINT bad_debt_renewal');
      checks.push('TEMP bad-debt renewal includes recovered lines without clearing actual return, paid amount, bad-debt status/history or stock status; closed contracts remain blocked');
    } finally { await c.query('ROLLBACK'); c.release(); }
  }
  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(()=>globalThis.himotoPool?.end());
