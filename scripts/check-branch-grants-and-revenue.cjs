
const assert=require('node:assert/strict'),path=require('node:path');
const {NextRequest,NextResponse}=require('next/server');
const {load,root}=require('./lib/load-typescript.cjs');
const {parseAccountValues}=load(path.join(root,'../shared/account-management'));
const {hasPermission,hasWebRevenueAccess,canViewAllRevenueOnWeb,canAdjustIssuedRentalWindow}=load(path.join(root,'lib/management/permissions'));
const session=load(path.join(root,'lib/server/management-session'));
const {withAccessUser}=load(path.join(root,'lib/server/access-request'));
const {dataAccess}=load(path.join(root,'lib/server/access-context'));
const {saveManagedAccount}=load(path.join(root,'lib/server/account-management'));
const {recordOverdueRateReview}=load(path.join(root,'lib/server/overdue-rate-reviews'));

async function main(){
 const account={id:42,name:'QA',email:'qa@example.test',status:'active',role:'employee',role_id:4,role_slug:'employee',
  access_role:'branch_manager',access_enabled:true,scope_all:false,scope_all_read:true,scope_all_operations:true,access_store_id:32,
  store_grants:{32:['contracts.read','revenue.read'],35:['contracts.draft']},
  branch_options:[{id:32,name:'A',kind:'regular'},{id:35,name:'B',kind:'regular'}]};
 const edit={...account,login_name:'qa-manager',store_id:32,enabled:true,permissions:[]};
 assert.deepEqual(parseAccountValues(edit,false).permissions,['contracts.read','revenue.read']);
 assert.throws(()=>parseAccountValues({...edit,scope_all:true},false));
 assert.throws(()=>parseAccountValues({...edit,store_id:45},false));
 assert.throws(()=>parseAccountValues({...edit,access_role:'branch_staff'},false));
 assert.throws(()=>parseAccountValues({...edit,store_grants:{32:['accounts.manage']}},false));
 const admin={id:1,access_role:'admin',scope_all:true};
 const manager={id:2,access_role:'ownership_manager',store_kind:'lease_to_own',store_id:32,scope_all:false};
 const values={name:'QA revenue user',login_name:'qa-revenue-user',access_role:'branch_staff',
  store_id:32,scope_all:false,permissions:['contracts.read'],enabled:true,revision:'1'};
 assert.throws(()=>parseAccountValues({...values,scope_all_revenue:'true'},false),error=>error.status===400);
 assert.throws(()=>parseAccountValues({...values,scope_all_revenue:true,access_role:'telesale_queue'},false),
  error=>error.status===400);
 let grant=false;
 const writes=[],audits=[];
 const accountDb={query:async(sql,args)=>{
  if(sql.includes('FOR UPDATE OF u'))return {rows:[{...values,id:42,scope_all_revenue:grant}]};
  if(sql.startsWith('SELECT kind FROM himoto.stores'))return {rows:[{kind:'regular'}]};
  if(sql.startsWith('SELECT id FROM himoto.roles'))return {rows:[{id:4}]};
  if(sql.includes("AND status='leave'"))return {rowCount:0};
  if(sql.includes("a.access_role='admin' AND a.enabled"))return {rowCount:1};
  if(sql.startsWith('UPDATE himoto.management_account_access SET scope_all_revenue=')){
   writes.push(args);
   grant=args[1];
  }
  if(sql.includes('INSERT INTO himoto.management_access_audit')){
   audits.push([JSON.parse(args[3]).scope_all_revenue,JSON.parse(args[4]).scope_all_revenue]);
  }
  return {rows:[]};
 }};
 const noWrite={query:async()=>assert.fail('Grant must be rejected before database access')};
 for(const allowed of [true,false]){
  await assert.rejects(()=>saveManagedAccount(noWrite,manager.id,{...values,scope_all_revenue:allowed},42,manager),
   error=>error.status===403);
 }
 await saveManagedAccount(accountDb,admin.id,{...values,scope_all_revenue:true},42,admin);
 await saveManagedAccount(accountDb,admin.id,values,42,admin);
 await saveManagedAccount(accountDb,admin.id,{...values,scope_all_revenue:false},42,admin);
 await saveManagedAccount(accountDb,admin.id,{...values,scope_all_revenue:true},42,admin);
 await saveManagedAccount(accountDb,admin.id,{...values,access_role:'telesale_queue'},42,admin);
 assert.deepEqual(writes,[[42,true],[42,false],[42,true],[42,false]]);
 assert.deepEqual(audits,[[false,true],[true,true],[true,false],[false,true],[true,false]]);
 const db={query:async()=>({rows:[account]})};
 const home=await session.sessionUserById(42,0,db),branch=await session.sessionUserById(42,0,db,35);
 assert.equal(home.store_id,32);assert(hasPermission(home,'revenue.read'));assert(!hasPermission(home,'contracts.draft'));
 assert.equal(branch.store_id,35);assert(hasPermission(branch,'contracts.draft'));assert(!hasPermission(branch,'revenue.read'));
 assert(!branch.scope_all&&!branch.scope_all_read&&!branch.scope_all_operations);
 assert.equal(await session.sessionUserById(42,0,db,36),null);
 assert.equal(await session.sessionUserById(42,1,db,35),null);
 assert(canAdjustIssuedRentalWindow(branch));assert(!canAdjustIssuedRentalWindow({...branch,access_role:'branch_staff'}));
 const accountWithRevenue={...account,access_role:'branch_staff',store_grants:undefined,scope_all_revenue:true,
  scope_all_read:false,scope_all_operations:false,permissions:['contracts.read']};
 const special=await session.sessionUserById(42,0,{query:async()=>({rows:[accountWithRevenue]})});
 assert(hasWebRevenueAccess(special));assert(canViewAllRevenueOnWeb(special));
 assert(!hasPermission(special,'revenue.read'));assert(!special.scope_all);
 assert(!hasWebRevenueAccess({...special,access_role:'telesale_queue'}));
 const read=session.readSessionUser;
 let current={...home,scope_all_read:true},calls=0;
 try{
  session.readSessionUser=async()=>current;
  const handle=withAccessUser(async()=>{
   calls++;
   const scope=dataAccess.getStore();
   return NextResponse.json({store:scope.store_id,all:scope.scope_all,readOnly:scope.cross_store_read===true});
  });
  const get=url=>handle(new NextRequest('http://localhost'+url),{});
  for(const url of ['/api/auth/dashboard','/api/auth/rental-revenue/transactions','/api/auth/staff-sales','/api/auth/order/car-rental?summary=sales']){
   const ok=await get(url);assert.equal(ok.status,200);assert.deepEqual(await ok.json(),{store:32,all:false,readOnly:false});
   assert.equal((await get(url+(url.includes('?')?'&':'?')+'store_id=35')).status,403);
  }
  current={...home,access_role:'branch_staff'};
  assert.equal((await get('/api/auth/dashboard')).status,403);
  assert.equal((await get('/api/auth/order/car-rental?summary=operations')).status,200);
  assert.equal(calls,5);
  current=special;
  for(const url of [
   '/api/auth/dashboard?store_id=35',
   '/api/auth/rental-revenue/transactions',
   '/api/auth/staff-sales',
   '/api/auth/order/car-rental?summary=sales&store_id=35',
  ]){
   const allowed=await get(url);
   assert.equal(allowed.status,200);
   assert.deepEqual(await allowed.json(),{store:32,all:true,readOnly:true});
  }
  const operational=await get('/api/auth/order/car-rental?summary=operations');
  assert.equal(operational.status,200);
  assert.deepEqual(await operational.json(),{store:32,all:false,readOnly:false});
  assert.equal((await get('/api/auth/cashbook')).status,403);
 }finally{session.readSessionUser=read;}
 const recorded=[];
 const fixture={query:async(sql,args)=>{assert(sql.includes("d.return_at<now()"));recorded.push(args);}};
 await recordOverdueRateReview(fixture,10,42,'125000',125000);
 await recordOverdueRateReview(fixture,10,42,'125000','130000');
 assert.deepEqual(recorded,[[10,42,125000,130000]]);
 console.log('PASS branch grants, admin revenue grant and revoke, revenue route permissions and branch boundary, issued contract time role, rate change record');
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
