
const assert=require('node:assert/strict'),path=require('node:path');
const {NextRequest,NextResponse}=require('next/server');
const {load,root}=require('./lib/load-typescript.cjs');
const {parseAccountValues}=load(path.join(root,'../shared/account-management'));
const {hasPermission,canAdjustIssuedRentalWindow}=load(path.join(root,'lib/management/permissions'));
const session=load(path.join(root,'lib/server/management-session'));
const {withAccessUser}=load(path.join(root,'lib/server/access-request'));
const {dataAccess}=load(path.join(root,'lib/server/access-context'));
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
 const db={query:async()=>({rows:[account]})};
 const home=await session.sessionUserById(42,0,db),branch=await session.sessionUserById(42,0,db,35);
 assert.equal(home.store_id,32);assert(hasPermission(home,'revenue.read'));assert(!hasPermission(home,'contracts.draft'));
 assert.equal(branch.store_id,35);assert(hasPermission(branch,'contracts.draft'));assert(!hasPermission(branch,'revenue.read'));
 assert(!branch.scope_all&&!branch.scope_all_read&&!branch.scope_all_operations);
 assert.equal(await session.sessionUserById(42,0,db,36),null);
 assert.equal(await session.sessionUserById(42,1,db,35),null);
 assert(canAdjustIssuedRentalWindow(branch));assert(!canAdjustIssuedRentalWindow({...branch,access_role:'branch_staff'}));
 const read=session.readSessionUser;
 let current={...home,scope_all_read:true},calls=0;
 try{
  session.readSessionUser=async()=>current;
  const handle=withAccessUser(async()=>{calls++;return NextResponse.json({store:dataAccess.getStore().store_id,all:dataAccess.getStore().scope_all});});
  const get=url=>handle(new NextRequest('http://localhost'+url),{});
  for(const url of ['/api/auth/dashboard','/api/auth/rental-revenue/transactions','/api/auth/staff-sales','/api/auth/order/car-rental?summary=sales']){
   const ok=await get(url);assert.equal(ok.status,200);assert.deepEqual(await ok.json(),{store:32,all:false});
   assert.equal((await get(url+(url.includes('?')?'&':'?')+'store_id=35')).status,403);
  }
  current={...home,access_role:'branch_staff'};
  assert.equal((await get('/api/auth/dashboard')).status,403);
  assert.equal((await get('/api/auth/order/car-rental?summary=operations')).status,200);
  assert.equal(calls,5);
 }finally{session.readSessionUser=read;}
 const recorded=[];
 const fixture={query:async(sql,args)=>{assert(sql.includes("d.return_at<now()"));recorded.push(args);}};
 await recordOverdueRateReview(fixture,10,42,'125000',125000);
 await recordOverdueRateReview(fixture,10,42,'125000','130000');
 assert.deepEqual(recorded,[[10,42,125000,130000]]);
 console.log('PASS branch grants, revenue route permissions and branch boundary, issued contract time role, rate change record');
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
