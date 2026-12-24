// Disposable PostgreSQL fixture for the exact bank lookup used at shift close.
require('./lib/offline-tests.cjs');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const at = process.argv.indexOf('--pglite-path');
assert(at > 0 && process.argv[at+1], 'Provide an isolated PGlite path');
const {PGlite} = require(path.resolve(process.argv[at+1]));
(async()=>{
 const pg=new PGlite();
 const code=fs.readFileSync('src/lib/server/ownership-report.ts','utf8');
 const sql=code.split('const balances=(await db.query(`')[1].split('`,[store,date]')[0];
 assert(sql.includes('t.bank_id=b.id'));
 await pg.exec(`CREATE SCHEMA himoto;
 CREATE TABLE himoto.transactions (id bigint,bank_id numeric,created_at timestamptz, type varchar,status varchar, value bigint,store_id bigint);
 CREATE TABLE himoto.banks (id bigint,store_id numeric,owner_type varchar,opening_balance bigint,created_at timestamptz);
 INSERT INTO himoto.banks VALUES(1,10,'company',100000,'2024-01-01'),(2,10,'personal',NULL,NULL),(3,11,'company',99000,NULL),(4,11,'personal',320000,'2026-12-25 00:00:00+07'),(72,12,'company',190000,'2024-05-01'),(73,12,'company',400000,'2024-05-01'),(90,12,'personal',10000,NULL);
 INSERT INTO himoto.transactions SELECT i,CASE WHEN i%2=0 then null ELSE 1+(i%47) END,'2026-12-25 00:00:00+07'::timestamptz - (i%1000)*interval '1 day', CASE WHEN i%7=0 THEN 'out' WHEN i%5=0 THEN 'addon' WHEN i%97=0 THEN 'na' ELSE 'in' END,CASE WHEN i%37=0 THEN 'cancelled' WHEN i%41=0 THEN 'pending' ELSE 'approved' END,(i%43)*1000, 10+(i%3) FROM generate_series(1,96757) g(i);
 INSERT INTO himoto.transactions VALUES(97001,72,'2026-12-24 23:59:59+07','in','approved',300000,11),(97002,72,'2026-12-25 00:00:00+07','in','approved',700000,12),(97003,73,'2026-12-24 22:30+07','out','approved',90000,12),(97004,72,'2026-12-24 01:23+07','addon','approved',15000,12),(97005,73,'2026-12-24 01:22+07','in','cancelled',90000,12);
 CREATE INDEX transactions_store_created_idx ON himoto.transactions(store_id,created_at);
 CREATE INDEX transactions_created_type_idx ON himoto.transactions(created_at,type);
 ANALYZE himoto.transactions; ANALYZE himoto.banks;`);
 const samples=[[10,'2026-12-24'],[11,'2026-12-24'],[12,'2026-12-24'],[10,'2025-06-01'],[12,'2026-12-25'],[13,'2026-12-24']];
 const query=async p=>(await pg.query(sql,p)).rows.map(x=>[x.owner_type,Number(x.balance)]).sort();
 const test=async (indexed=false)=>{
  const res=[]; for(const p of samples)res.push(await query(p));
  assert.equal(res[2].find(r=>r[0]==='company')[1],815000);
  const times=[];for(let i=0;i<12;i++){const start=performance.now();await query(samples[0]);if(i) times.push(performance.now()-start);}
  const plan=(await pg.query('explain (analyze,buffers,format json,timing off) '+sql,samples[0])).rows[0]['QUERY PLAN'][0].Plan;
  const nodes=[]; const find=n=>{if(n['Relation Name']==='transactions'||n['Index Name'])nodes.push([n['Node Type'],n['Index Name']??'',n['Actual Loops'],n['Actual Rows'],n['Rows Removed by Filter']]); for(const p of n.Plans||[])find(p)};find(plan);
  if(indexed) assert(nodes.some(row=>row[1]==='idx_transactions_approved_bank_created'));
  console.log(JSON.stringify({median_ms:times.sort((a,b)=>a-b)[5].toFixed(1),nodes}));
  return res;
 };
 const original=await test();
 const migration=fs.readFileSync('docs/sql/2026-12-24-ownership-bank-lookup.sql','utf8');
 await pg.exec(migration);
 await pg.exec(migration);
 await pg.exec('ANALYZE himoto.transactions');
 const indexed=await test(true);assert.deepEqual(original,indexed);
 console.log('PASS 6/6, artificial in-memory data only');await pg.close();
})().catch(e=>{console.error(e.message);process.exitCode=1})
