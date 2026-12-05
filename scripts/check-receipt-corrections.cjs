const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),{randomUUID}=require('node:crypto');
require('@next/env').loadEnvConfig(process.cwd(),false,{info(){},error(){}});
const {load,root}=require('./lib/load-typescript.cjs'),service=load(path.join(root,'lib/server/receipt-corrections')),db=load(path.join(root,'lib/server/himoto-database')).ownerDatabase;
const {readContractHistory}=load(path.join(root,'lib/server/contract-history'));
const user={id:70001,access_role:'branch_staff',store_id:32,permissions:['contracts.read','contracts.draft']};
async function main(){const c=await db.connect(),schema='qa_receipt_corrections';const proxy={query(sql,args){return c.query(sql.replaceAll('himoto.',schema+'.'),args);}};
 const action=async work=>{await c.query('SAVEPOINT edit');try{return await work();}catch(e){await c.query('ROLLBACK TO SAVEPOINT edit');throw e;}finally{await c.query('RELEASE SAVEPOINT edit');}};
 try{
 await c.query('BEGIN');await c.query(`CREATE SCHEMA ${schema};GRANT USAGE ON SCHEMA ${schema} TO himoto_scoped`);
 for(const t of ['orders','transactions','banks','cash','users','vehicles','order_vehicle_details','management_contract_payments','management_contract_notifications'])await c.query(`CREATE TABLE ${schema}.${t}(LIKE himoto.${t} INCLUDING DEFAULTS);GRANT SELECT,INSERT,UPDATE ON ${schema}.${t} TO himoto_scoped`);
 await c.query(`CREATE SEQUENCE ${schema}.receipt_ids START 1000;GRANT USAGE ON SEQUENCE ${schema}.receipt_ids TO himoto_scoped;ALTER TABLE ${schema}.transactions ALTER COLUMN id SET DEFAULT nextval('${schema}.receipt_ids');
 CREATE FUNCTION ${schema}.access_store(target numeric) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT himoto.access_store(target)$$;
 CREATE FUNCTION ${schema}.access_actor() RETURNS bigint LANGUAGE sql STABLE AS $$SELECT himoto.access_actor()$$;`);
 for(const t of ['orders','transactions','banks','cash'])await c.query(`ALTER TABLE ${schema}.${t} ENABLE ROW LEVEL SECURITY;CREATE POLICY branch_scope ON ${schema}.${t} TO himoto_scoped USING(himoto.access_store(store_id)) WITH CHECK(himoto.access_store(store_id))`);
 await c.query(fs.readFileSync('docs/sql/2026-10-29-contract-vehicle-owner-labels.sql','utf8').replaceAll('himoto.',schema+'.').replaceAll('pg_catalog,himoto','pg_catalog,'+schema).replace(/^BEGIN;|^COMMIT;/gm,''));
 await c.query(`INSERT INTO ${schema}.orders(id,store_id,contract_number,order_status,total,pid,first_deposit_amount,draft_payload) VALUES(1,32,'QA-SPLIT','renting','200000',1000000,800000,'{}'),(2,33,'QA-FOREIGN','renting','200000',0,0,'{}');
 INSERT INTO ${schema}.cash(id,store_id,name,status,opening_balance) VALUES(1,32,'Két QA','active',0),(2,33,'Két khác','active',0);
 INSERT INTO ${schema}.banks(id,store_id,bank_name,account_number,owner_name,owner_type,status,opening_balance,account_type) VALUES(1,32,'QA','000','QA','personal','active',0,0),(2,33,'QA','001','QA','personal','active',0,0);
 INSERT INTO ${schema}.transactions(id,order_id,name,type,status,value,store_id,user_id,cash_id,payment_method,note,created_at,updated_at) VALUES(10,1,'order:deposit','in','approved',800000,32,70001,1,1,'QA','2026-11-01T01:15Z',now()),(11,1,'order:rental_fees','in','approved',200000,32,70001,1,1,'QA','2026-11-01T01:15Z',now());`);
 await c.query("SELECT set_config('himoto.store_id','32',true),set_config('himoto.scope_all','false',true),set_config('himoto.actor_id','70001',true)");await c.query('SET LOCAL ROLE himoto_scoped');
 const state=await service.readReceiptCorrections(proxy,1,user);assert.equal(state.receipts.length,2);
 const input={request_id:randomUUID(),revision:state.revision,deposit_amount:'1000000',reason:'Sửa cọc 900 CK + 100 tiền mặt; thuê 200 tiền mặt',receipts:state.receipts.map(r=>r.deposit?{...r,paid_at:'2026-11-02T09:30',parts:[{amount:'900000',method:'transfer',account_id:1},{amount:'100000',method:'cash',account_id:1}]}:r)};
 for(const patch of [{reason:''},{deposit_amount:'-1'},{receipts:[...input.receipts,input.receipts[0]]},{receipts:[{...input.receipts[0],parts:[]}]}])assert.throws(()=>service.parseReceiptCorrection({...input,...patch}));
 await assert.rejects(()=>action(()=>service.readReceiptCorrections(proxy,1,{...user,permissions:['contracts.read']})),e=>e.status===403);
 await assert.rejects(()=>action(()=>service.readReceiptCorrections(proxy,2,user)),e=>e.status===404);
 await assert.rejects(()=>action(()=>service.updateReceiptCorrections(proxy,1,user,{...input,receipts:input.receipts.map(r=>r.deposit?{...r,parts:[{amount:'1000000',method:'transfer',account_id:2}]}:r)})),/Tài khoản/);
 await assert.rejects(()=>action(()=>service.updateReceiptCorrections(proxy,1,user,{...input,deposit_amount:'800000'})),/Cọc đã thu/);
 const failing={query(sql,args){if(sql.startsWith('UPDATE himoto.orders SET first_deposit_amount'))throw Error('Injected failure');return proxy.query(sql,args);}};
 await assert.rejects(()=>action(()=>service.updateReceiptCorrections(failing,1,user,input)),/Injected/);assert.equal((await proxy.query('SELECT count(*) FROM himoto.transactions')).rows[0].count,'2');
 const saved=await action(()=>service.updateReceiptCorrections(proxy,1,user,input));assert.equal(saved.deposit_amount,'1000000');assert.equal(saved.receipts.length,3);
 const rows=(await proxy.query('SELECT * FROM himoto.transactions ORDER BY id')).rows;assert.equal(rows.reduce((n,r)=>n+Number(r.value),0),1200000);assert.equal(rows.filter(r=>r.cash_id).reduce((n,r)=>n+Number(r.value),0),300000);assert.equal(rows.filter(r=>r.bank_id).reduce((n,r)=>n+Number(r.value),0),900000);
 assert(rows.every(r=>new Date(r.created_at).toISOString()===(r.name==='order:deposit'?'2026-11-02T02:30:00.000Z':'2026-11-01T01:15:00.000Z')));
 const order=(await proxy.query('SELECT * FROM himoto.orders WHERE id=1')).rows[0];assert.equal(Number(order.pid),1200000);assert.equal(Number(order.total),200000);assert.equal(order.draft_payload.management_composer.receipt_corrections.length,1);
 const retry=await action(()=>service.updateReceiptCorrections(proxy,1,user,input));assert.deepEqual(retry,saved);assert.equal((await proxy.query('SELECT count(*) FROM himoto.transactions')).rows[0].count,'3');
 await assert.rejects(()=>action(()=>service.updateReceiptCorrections(proxy,1,user,{...input,request_id:randomUUID()})),/vừa thay đổi/);
 const unassigned={request_id:randomUUID(),revision:saved.revision,deposit_amount:saved.deposit_amount,reason:'Cho lưu khoản chưa phân bổ tài khoản',receipts:saved.receipts.map(r=>r.deposit?{...r,parts:[{amount:r.parts[0].amount,method:'transfer',account_id:0}]}:r)};
 const unassignedSaved=await action(()=>service.updateReceiptCorrections(proxy,1,user,unassigned));assert(unassignedSaved.receipts.filter(r=>r.deposit).every(r=>r.parts[0].method==='transfer'&&r.parts[0].account_id===0));
 const zero={request_id:randomUUID(),revision:unassignedSaved.revision,deposit_amount:unassignedSaved.deposit_amount,reason:'Sửa phiếu thuê nhập nhầm về 0',receipts:unassignedSaved.receipts.map(r=>r.deposit?r:{...r,parts:[{amount:'0',method:'cash',account_id:0}]})};
 const zeroSaved=await action(()=>service.updateReceiptCorrections(proxy,1,user,zero));assert.equal(zeroSaved.receipts.find(r=>!r.deposit).parts[0].amount,'0');assert.equal(Number((await proxy.query('SELECT pid FROM himoto.orders WHERE id=1')).rows[0].pid),1000000);

 await proxy.query(`INSERT INTO himoto.orders(id,store_id,contract_number,order_status,total,pid,first_deposit_amount,draft_payload)
   VALUES(3,32,'QA-RECLASS','completed','450000',1000000,1000000,'{}');
  INSERT INTO himoto.order_vehicle_details(id,order_id,vehicle_id,completed_at) VALUES(30,3,30,now());
  INSERT INTO himoto.transactions(id,order_id,name,type,status,value,store_id,user_id,bank_id,payment_method,bank_owner_type,note,created_at,updated_at)
   VALUES(30,3,'order:rental_fees','in','approved',1000000,32,70001,1,2,'personal','Original receipt','2026-12-02T03:26Z','2026-12-02T03:27Z');`);
 const manager={...user,access_role:'branch_manager'},accountant={...user,access_role:'accounting',permissions:['contracts.read','finance.write']};
 const originalReceipt=async()=>(await proxy.query('SELECT * FROM himoto.transactions WHERE id=30')).rows[0];
 const before=await originalReceipt();
 const wrongType=await service.readReceiptCorrections(proxy,3,manager);
 assert.deepEqual(wrongType.reclassifiable_receipt_ids,[30]);
 assert.deepEqual((await service.readReceiptCorrections(proxy,3,user)).reclassifiable_receipt_ids,[]);
 assert.deepEqual((await service.readReceiptCorrections(proxy,3,{...manager,store_id:33})).reclassifiable_receipt_ids,[]);
 assert.deepEqual(wrongType.balances,{deposit_held:0,rental_paid:1000000,remaining:0});
 const switchType={operation:'reclassify',request_id:randomUUID(),receipt_id:30,revision:wrongType.revision,receipt_revision:wrongType.receipts[0].revision,to:'deposit',reason:'Bank transfer was the deposit'};
 const change=(body,actor=manager,id=3)=>action(()=>service.reclassifyReceipt(proxy,id,actor,body));
 await assert.rejects(()=>change(switchType,user),e=>e.status===403);
 await assert.rejects(()=>change(switchType,{...manager,store_id:33}),e=>e.status===403);
 await assert.rejects(()=>change(switchType,manager,2),e=>e.status===404);
 await assert.rejects(()=>change({...switchType,value:1}),e=>e.status===400);
 await assert.rejects(()=>change({...switchType,reason:' '}),e=>e.status===400);
 await assert.rejects(()=>change({...switchType,receipt_revision:'0'}),e=>e.status===409);
 await assert.rejects(()=>change({...switchType,to:'rental'}),e=>e.status===409);
 const failure={query(sql,args){if(sql.startsWith('UPDATE himoto.orders SET draft_payload'))throw Error('Injected classification failure');return proxy.query(sql,args);}};
 await assert.rejects(()=>action(()=>service.reclassifyReceipt(failure,3,manager,switchType)),/Injected/);
 assert.deepEqual(await originalReceipt(),before);

 const corrected=await change(switchType);
 assert.deepEqual(corrected.balances,{deposit_held:1000000,rental_paid:0,remaining:450000});
 assert.equal(corrected.receipts.length,1);
 assert.equal(corrected.receipts[0].id,30);
 assert.equal(corrected.receipts[0].deposit,true);
 const {name,updated_at,...preserved}=await originalReceipt();
 assert.equal(name,'order:deposit');
 assert.notDeepEqual(updated_at,before.updated_at);
 assert.deepEqual(preserved,Object.fromEntries(Object.entries(before).filter(([key])=>!['name','updated_at'].includes(key))));
 const orderAfter=(await proxy.query('SELECT pid,total,order_status,draft_payload FROM himoto.orders WHERE id=3')).rows[0];
 assert.equal(Number(orderAfter.pid),1000000);
 assert.equal(Number(orderAfter.total),450000);
 assert.equal(orderAfter.order_status,'wait_payment');
 assert.equal(orderAfter.draft_payload.management_composer.receipt_reclassifications.length,1);
 const history=await readContractHistory(proxy,3);
 assert.equal(history.cashflow.find(v=>v.id===30).category,'deposit');
 const audit=history.changes.find(v=>v.id===`receipt-reclassification-${switchType.request_id}`);
 assert.equal(audit.actor,'#70001');
 assert.match(audit.detail,/#30.*Tiền thuê xe → Tiền cọc.*Bank transfer was the deposit/);
 assert.deepEqual(await change(switchType),corrected);
 await assert.rejects(()=>change({...switchType,reason:'Different correction'}),e=>e.status===409);
 await assert.rejects(()=>change({...switchType,request_id:randomUUID()}),e=>e.status===409);

 const reverse={...switchType,request_id:randomUUID(),revision:corrected.revision,receipt_revision:corrected.receipts[0].revision,to:'rental',reason:'Reverse classification'};
 await proxy.query(`INSERT INTO himoto.transactions(id,order_id,name,type,status,value,store_id,user_id,cash_id,payment_method,note,created_at,updated_at)
  VALUES(31,3,'order:deposit_refund','out','approved',200000,32,70001,1,1,'QA refund',now(),now())`);
 await assert.rejects(()=>change(reverse,accountant),/Cọc đã thu/);
 await proxy.query("UPDATE himoto.transactions SET status='cancelled' WHERE id=31");
 const restored=await change(reverse,accountant);
 assert.deepEqual(restored.balances,wrongType.balances);
 assert.equal((await proxy.query('SELECT order_status FROM himoto.orders WHERE id=3')).rows[0].order_status,'completed');
 const flipAgain={...switchType,request_id:randomUUID(),revision:restored.revision,receipt_revision:restored.receipts[0].revision};
 await proxy.query("UPDATE himoto.orders SET first_deposit_amount=500000 WHERE id=3");
 const capped=await service.readReceiptCorrections(proxy,3,manager);
 await assert.rejects(()=>change({...flipAgain,revision:capped.revision}),/Cọc đã thu/);
 await proxy.query(`UPDATE himoto.orders SET draft_payload=jsonb_set(draft_payload::jsonb,'{management_composer,return_settlements}',
  '[{"transaction_ids":[30]}]'::jsonb)::json WHERE id=3`);
 const linked=await service.readReceiptCorrections(proxy,3,manager);
 assert.deepEqual(linked.reclassifiable_receipt_ids,[]);
 await assert.rejects(()=>change({...flipAgain,revision:linked.revision}),e=>e.status===409);
 await proxy.query("INSERT INTO himoto.management_contract_payments(request_id,order_id,transaction_id,actor_id,request_hash,renewal_payload) VALUES($1,3,30,70001,$2,'{}')",[randomUUID(),'a'.repeat(64)]);
 assert.equal((await service.readReceiptCorrections(proxy,3,manager)).receipts.length,0);

 console.log(JSON.stringify({passed:true,checks:['existing receipt edits and splits','scope, role, and strict reclassification input','atomic rollback, stale revisions and idempotency','reclassification preserves received amount, account and timestamp','deposit and debt totals, status of returned contracts','visible audit history','deposit cap and existing refunds','linked return and renewal receipts excluded'],realBusinessWrites:0}));
 }finally{await c.query('ROLLBACK');c.release();await globalThis.himotoPool?.end();}}
main().catch(e=>{console.error({message:e.message,code:e.code,stack:e.stack});process.exitCode=1;});


