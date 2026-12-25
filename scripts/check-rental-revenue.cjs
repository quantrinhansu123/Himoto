const assert=require('node:assert/strict'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {load,root}=require('./lib/load-typescript.cjs');
const {summarizeRentalRevenue,validRentalRevenue}=load(path.join(root,'lib/management/rental-revenue'));
const {rentalRevenue}=load(path.join(root,'lib/server/rental-revenue'));
const payments=load(path.join(root,'lib/server/contract-payments'));
const {bulkDelete}=load(path.join(root,'lib/server/bulk-delete'));
async function main(){
  const checks=[];
  const summary=summarizeRentalRevenue(['rental','renewal','late','early'].map((category,i)=>({day:'2026-10-21',category,amount:[1000,500,60,200][i],staff_id:i<2?'7':null,staff_name:i<2?'QA':null})));
  assert.equal(summary.total.revenue,1360);assert.equal(summary.company_fees,0);assert.equal(summary.unassigned.revenue,-200);assert.equal(summary.staff.reduce((n,r)=>n+r.revenue,0),summary.total.revenue);
  assert(validRentalRevenue(summary));assert(!validRentalRevenue({...summary,total:{...summary.total,revenue:0}}));assert(!validRentalRevenue({...summary,staff:[]}));
  assert.throws(()=>summarizeRentalRevenue([{day:'2026-10-21',category:'rental',amount:null}]));
  checks.push('Formula reconciles across days and assigned/unassigned staff, supports negative refund-only days, and rejects unknown amounts');
  const manual=summarizeRentalRevenue([
    {day:'2026-10-21',category:'rental',amount:1000,staff_id:null,staff_name:'  Nhân viên nhập tay QA  '},
    {day:'2026-10-21',category:'early',amount:200,staff_id:null,staff_name:'Nhân viên nhập tay QA'},
    {day:'2026-10-21',category:'rental',amount:500,staff_id:'7',staff_name:'Nhân viên nhập tay QA'},
    {day:'2026-10-21',category:'rental',amount:300,staff_id:null,staff_name:'Nhân viên khác QA'},
  ]);
  assert(validRentalRevenue(manual));assert.equal(manual.staff.length,3);assert.equal(manual.staff.find(row=>row.key.startsWith('name:nhân viên nhập')).revenue,800);assert.equal(manual.unassigned.revenue,0);assert.equal(manual.total.revenue,1600);
  checks.push('Manual NVKD names retain receipts/refunds in separate name groups without merging into a same-name employee ID or unassigned revenue');
  const company=summarizeRentalRevenue([
    {day:'2026-10-21',category:'renewal',amount:500,staff_id:null,staff_name:null},
    {day:'2026-10-21',category:'renewal',amount:300,staff_id:'8',staff_name:'Nhân viên gia hạn'},
  ]);
  assert.deepEqual(company.staff.map(row=>[row.key,row.name,row.revenue]),[['company','Công ty',500],['8','Nhân viên gia hạn',300]]);
  assert.equal(company.unassigned.revenue,0);assert.equal(company.total.renewal,800);assert(validRentalRevenue(company));
  checks.push('Identified renewal staff receive their renewal revenue while old unattributed renewals stay with the company');
  const lateFees=summarizeRentalRevenue([
    {day:'2026-10-21',category:'rental',amount:500000,staff_id:'7',staff_name:'Nhân viên làm hợp đồng'},
    {day:'2026-10-21',category:'late',amount:160000,staff_id:'8',staff_name:'Nhân viên thu phí'},
    {day:'2026-10-21',category:'late',amount:40000,staff_id:'user:9',staff_name:'Tài khoản thu phí'},
    {day:'2026-10-21',category:'late',amount:10000,staff_id:null,staff_name:null},
  ]);
  assert(validRentalRevenue(lateFees));
  assert.deepEqual(lateFees.staff.map(row=>[row.key,row.late,row.revenue]),[['7',0,500000],['8',160000,160000],['user:9',40000,40000],['company',10000,10000]]);
  checks.push('Late fees attributed to a staff profile or account accrue to the collector; unattributed late fees stay with the company');
  if(process.argv.includes('--live-temp')){
    require('@next/env').loadEnvConfig(process.cwd(),false,{info(){},error(){}});
    const {ownerDatabase}=load(path.join(root,'lib/server/himoto-database')),c=await ownerDatabase.connect();
    const tables=['orders','transactions','staff_profiles','management_contract_payments','management_contract_anomalies','order_vehicle_details','vehicles','users','banks','cash'];
    const db={query(sql,params){const rewritten=sql.replaceAll('himoto.','pg_temp.');assert(!rewritten.includes('himoto.'));return c.query(rewritten,params);}};
    const input=(revision,amount,patch={})=>({request_id:randomUUID(),revision,amount:String(amount),method:'cash',account_id:1,paid_at:'2026-10-21T00:01',note:'QA early rental refund',purpose:'rental_refund',...patch});
    const save=async data=>{await c.query('SAVEPOINT refund_case');try{const result=await payments.recordContractPayment(db,42,7,data);await c.query('RELEASE SAVEPOINT refund_case');return result;}catch(e){await c.query('ROLLBACK TO SAVEPOINT refund_case');await c.query('RELEASE SAVEPOINT refund_case');throw e;}};
    try{
      await c.query('BEGIN');
      for(const table of tables){
        if(table==='users'||table==='staff_profiles'){await c.query(`CREATE TEMP TABLE ${table} ON COMMIT DROP AS SELECT * FROM himoto.${table} WHERE false`);continue;}
        await c.query(`CREATE TEMP TABLE ${table} (LIKE himoto.${table} INCLUDING DEFAULTS) ON COMMIT DROP`);
        if(!['management_contract_payments','management_contract_anomalies'].includes(table)){await c.query(`ALTER TABLE pg_temp.${table} ALTER COLUMN id DROP DEFAULT`);await c.query(`ALTER TABLE pg_temp.${table} ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (START WITH 10000)`);}
      }
      await c.query(`INSERT INTO pg_temp.users(id,name) VALUES(7,'QA');
        INSERT INTO pg_temp.cash(id,store_id,name,status,opening_balance) VALUES(1,23,'QA cash','Active',0);
        INSERT INTO pg_temp.orders(id,contract_number,order_status,store_id,total,pid,total_rental_fees,draft_payload) VALUES
        (42,'QA-42','completed',23,'800',1500,1000,'{"management_composer":{"profile":{"sales_staff_id":"7"},"return_adjustments":[{"item_id":1,"early_discount":200}]}}'),
        (43,'QA-43','renting',23,'500',0,200,'{"management_composer":{"profile":{"sales_staff_id":"7"},"versions":[{"kind":"renewal","version":2,"created_at":"2026-10-20T10:00:00Z","amount":300}]}}'),
        (44,'QA-44','renting',23,'500',0,450,'{"management_composer":{"draft":{"extra_charges":[{"amount":"50"}]}}}');`);
      const fixtures=[
        [1,42,'order:deposit','in',500,'2026-10-20T10:00:00+07:00'],
        [2,42,'order:rental_fees','in',1000,'2026-10-20T10:00:00+07:00'],
        [3,43,'order:rental_fees','in',300,'2026-10-21T10:00:00+07:00'],
        [4,43,'order:renewal','in',100,'2026-10-21T10:01:00+07:00'],
        [5,43,'order:return_late','in',60,'2026-10-21T10:02:00+07:00'],
        [6,43,'order:return_repair','in',90,'2026-10-21T10:02:00+07:00'],
        [7,43,'order:extra','in',110,'2026-10-21T10:02:00+07:00'],
        [8,43,'order:deposit_refund','out',500,'2026-10-21T10:02:00+07:00'],
        [9,44,'order:rental_fees','in',30,'2026-10-20T10:02:00+07:00'],
        [10,44,'order:payment','in',100,'2026-10-21T10:02:00+07:00'],
        [11,44,'legacy unknown','addon',70,'2026-10-21T10:02:00+07:00'],
        [12,44,'order:rental_fees','in',9000,'2026-10-21T10:02:00+07:00','pending'],
        [13,44,'order:rental_fees','in',9000,'2026-10-22T00:00:00+07:00'],
        [14,43,'order:rental_fees','in',9000,'2026-10-21T10:02:00+07:00','approved',31],
      ];
      for(const [id,order,name,type,value,at,status='approved',store=23] of fixtures)await c.query(`INSERT INTO pg_temp.transactions(id,order_id,name,type,value,created_at,status,store_id,user_id,cash_id,note) VALUES($1,$2,$3,$4,$5,$6,$7,$8,7,1,'QA')`,[id,order,name,type,value,at,status,store]);
      await c.query(`INSERT INTO pg_temp.management_contract_payments(request_id,order_id,transaction_id,actor_id,request_hash,renewal_payload) VALUES($1,43,3,7,$2,'{"version":2,"amount":300}')`,[randomUUID(),'a'.repeat(64)]);
      const fresh=await payments.readPaymentContext(db,42);assert.equal(fresh.rental_refundable,200);assert.equal(fresh.deposit_held,500);
      await c.query(`INSERT INTO pg_temp.users(id,name) VALUES(8,'Nhân viên gia hạn QA');
        INSERT INTO pg_temp.staff_profiles(id,full_name,position,user_id,store_id) VALUES(7,'PKD QA','NVKD',7,23),(8,'Nhân viên gia hạn QA','QLCN',8,23);
        UPDATE pg_temp.management_contract_payments SET renewal_payload=renewal_payload||'{"actor_id":8}'::jsonb WHERE transaction_id=3;
        UPDATE pg_temp.orders SET customer_id=600,rent_at='2026-10-20T09:00:00+07:00' WHERE id=42;
        UPDATE pg_temp.orders SET customer_id=600,rent_at='2026-10-21T09:00:00+07:00' WHERE id=43`);
      const report=await rentalRevenue(db,'2026-10-21','2026-10-21',23);
      assert.deepEqual(report.total,{rental:80,renewal:400,late:60,early:0,outside_expense:0,revenue:540});assert.equal(report.unclassified_amount,70);
      assert.equal(report.company_fees,220,'Other company fees contain initial fees 20 + repairs 90 + extras 110; late fees count in revenue once');
      assert(!report.staff.some(row=>row.key==='7'),'PKD never gets renewals or repeat-contract revenue; branch totals retain them');
      assert.equal(report.staff.find(row=>row.key==='8').renewal,300);
      assert.equal(report.staff.find(row=>row.key==='company').renewal,100);
      await c.query('SAVEPOINT source_attribution');
      await c.query(`UPDATE pg_temp.management_contract_payments SET renewal_payload=renewal_payload||'{"revenue_source":{"id":7,"name":"Nguồn QA"}}'::jsonb WHERE transaction_id=3`);
      const attributed=await rentalRevenue(db,'2026-10-21','2026-10-21',23);
      assert.deepEqual(attributed.total,report.total);
      assert.equal(attributed.staff.find(row=>row.key==='7').renewal,300);
      assert(!attributed.staff.some(row=>row.key==='8'));
      await c.query(`UPDATE pg_temp.management_contract_payments SET renewal_payload=jsonb_set(renewal_payload,'{revenue_source}','{"id":0,"name":"Cửa hàng"}') WHERE transaction_id=3`);
      const storeSource=(await rentalRevenue(db,'2026-10-21','2026-10-21',23)).staff.find(row=>row.key==='store');
      assert.deepEqual([storeSource.name,storeSource.renewal],['Cửa hàng',300]);
      await c.query('ROLLBACK TO SAVEPOINT source_attribution');
      checks.push('TEMP: new saved sources override the renewal operator, unknown sources use Cửa hàng, and old receipt attribution and period totals stay intact');
      await c.query("UPDATE pg_temp.staff_profiles SET position='Quản lý cơ sở' WHERE id=7");
      const otherDepartment=await rentalRevenue(db,'2026-10-21','2026-10-21',23);
      assert.equal(otherDepartment.staff.find(row=>row.key==='company').renewal,100);
      assert(!otherDepartment.staff.some(row=>row.key==='7'));
      await c.query("UPDATE pg_temp.staff_profiles SET position='NVKD' WHERE id=7");
      const yesterday=await rentalRevenue(db,'2026-10-20','2026-10-20',23);assert.equal(yesterday.total.renewal,0);assert.equal(yesterday.total.rental,1000);
      assert.equal(yesterday.staff.find(row=>row.key==='7').rental,1000,'First-contract rent remains attributed to PKD');
      checks.push('TEMP: receipts drive Vietnam dates; unpaid renewal/discount snapshots do not move revenue, linked renewals count once, prior partial fees allocate before date filtering, cọc/repair/other fees excluded');
      const firstInput=input(fresh.revision,80),first=await save(firstInput);
      assert.equal(first.context.rental_refundable,120);assert.equal(first.context.paid_amount,920);assert.equal(first.context.total_amount,800);assert.equal(first.context.deposit_held,500);
      const replay=await save(firstInput);assert.equal(replay.replayed,true);assert.equal(replay.transaction_id,first.transaction_id);
      await c.query('SAVEPOINT refund_overage');
      const overage=await save(input(first.context.revision,121));
      const anomaly=(await c.query('SELECT amount,expected_amount FROM pg_temp.management_contract_anomalies WHERE transaction_id=$1',[overage.transaction_id])).rows[0];
      assert.deepEqual([Number(anomaly.amount),Number(anomaly.expected_amount)],[121,120]);
      await c.query('ROLLBACK TO SAVEPOINT refund_overage');
      await c.query('RELEASE SAVEPOINT refund_overage');
      const second=await save(input(first.context.revision,120));assert.equal(second.context.rental_refundable,0);assert.equal(second.context.paid_amount,800);
      const after=await rentalRevenue(db,'2026-10-21','2026-10-21',23);assert.equal(after.total.early,200);assert.equal(after.total.revenue,340);
      checks.push('TEMP: early refunds reduce paid and same-day KPI once; overage is logged and idempotent retries keep the original voucher');
      await bulkDelete(db,'transactions',[first.transaction_id,second.transaction_id]);
      const restored=await payments.readPaymentContext(db,42);assert.equal(restored.paid_amount,1000);assert.equal(restored.rental_refundable,200);assert.equal(restored.deposit_held,500);
      await c.query("UPDATE pg_temp.orders SET pid=1100 WHERE id=42");
      assert.equal((await payments.readPaymentContext(db,42)).rental_refundable,0);
      checks.push('TEMP: deleting refund vouchers reverses collected amount; the refundable balance reflects actual collections; foreign branch and out-of-period receipts do not leak');
      await c.query(`INSERT INTO pg_temp.orders(id,contract_number,order_status,store_id,total,pid,total_rental_fees,draft_payload)
        VALUES(45,'QA-cross-store','renting',23,'150',150,100,'{"management_composer":{"draft":{"extra_charges":[{"amount":"50"}]}}}');
        INSERT INTO pg_temp.transactions(id,order_id,name,type,value,created_at,status,store_id,user_id,cash_id,note) VALUES
        (15,45,'order:rental_fees','in',50,'2026-10-20T10:00:00+07:00','approved',31,7,1,'QA'),
        (16,45,'order:payment','in',100,'2026-10-21T10:00:00+07:00','approved',23,7,1,'QA');`);
      assert.equal((await rentalRevenue(db,'2026-10-21','2026-10-21',23)).total.revenue,640);
      checks.push('TEMP: selecting only orders with receipts in the requested period retains their complete cross-branch history, so prior fees are not deducted again');
      const {estimatedSales}=load(path.join(root,'lib/server/estimated-sales'));
      await c.query(`INSERT INTO pg_temp.orders(id,contract_number,customer_id,rent_at,order_status,store_id,total,pid,total_rental_fees,draft_payload)
        VALUES(46,'QA-COMPANY-FEES',900,'2026-10-21T09:00:00+07:00','renting',99,'1380',1380,1000,
          '{"management_composer":{"draft":{"extra_charges":[{"name":"VAT","amount":"100"},{"name":"Bảo hiểm","amount":"10"}]},"return_adjustments":[{"late_fee":50,"repair_fee":200,"early_discount":20}]}}');`);
      const estimated=await estimatedSales(db,'2026-10-21','2026-10-21',99);
      assert.equal(estimated.sales,1380,'Estimated sales use the saved contract amount');
      const {summarizeByStore,summarizeBySalesStaff}=load(path.join(root,'lib/management/source-sales'));
      const rows=[{id:46,status:'renting',start_date:'2026-10-21',store_id:99,total_amount:1380,rental_sales_amount:1020,sales_staff_id:7}];
      assert.equal(summarizeByStore(rows,'2026-10-21','2026-10-21','all').total.rent,1020);
      assert.equal(summarizeBySalesStaff(rows,'2026-10-21','2026-10-21','all').total.rent,1020);
      checks.push('TEMP: estimated sales use the contract total; staff/store summaries use the provided rental-attribution amount');
    }finally{await c.query('ROLLBACK').catch(()=>{});c.release();await globalThis.himotoPool?.end();}
  }
  console.log(JSON.stringify({passed:checks.length,checks,realBusinessWrites:0,productionSequenceChanges:0},null,2));
}
main().catch(e=>{console.error(e.name,e.code||'',e.message);process.exitCode=1;});
