// Route adapter checks only. Services/dispatchers mocked; no env/network/data.
require('./lib/offline-tests.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const {NextRequest,NextResponse}=require('next/server'),{load,root}=require('./lib/load-typescript.cjs');
async function main(){
  const {MobileError}=load(path.join(root,'lib/server/mobile-session')),response=load(path.join(root,'lib/server/mobile-response'));
  let authorized=true,fail=false,committed=false,action='send',reads=0,writes=0,dispatches=0,retractions=0;const callbacks=[];
  const dependencies={
    'next/server':{NextRequest,NextResponse,after:fn=>callbacks.push(fn)},
    '@/lib/server/mobile-session':{requireMobileSession:async()=>{if(!authorized)throw new MobileError('QA expired',401);return{user:{id:7}};}},
    '@/lib/server/mobile-response':response,
    '@/lib/server/mobile-telegram':{
      readMobileDeliveryProgress:async(_user,id)=>{assert.equal(id,'9301');return{active:[step]};},
      readMobileContractTelegram:async(_user,id)=>{reads++;assert.equal(id,'9301');return{events:[]};},
      readMobileTransferTelegram:async(_user,id,event)=>{reads++;assert.equal(id,'19303');assert.equal(event,'501');return{status:'pending'};},
      writeMobileContractTelegram:async(_user,id)=>{writes++;assert.equal(id,'9301');if(fail)throw new MobileError('QA rejected',409);committed=true;return{action};},
      writeMobileTransferTelegram:async(_user,id,event)=>{writes++;assert.equal(id,'19303');assert.equal(event,'501');if(fail)throw new MobileError('QA rejected',409);committed=true;return{action:'send'};},
    },
    '@/lib/server/contract-notifications':{dispatchContractNotifications:async(send,limit,db,orders,events)=>{assert(committed);assert.equal(send,undefined);assert.equal(db,undefined);if(events){assert.equal(limit,2);assert.deepEqual(events,[501]);assert.equal(orders,undefined);}else{assert.equal(limit,1);assert.deepEqual(orders,[9301]);}dispatches++;}},
    '@/lib/server/telegram-retractions':{dispatchTelegramRetractions:async(send,limit,db,orders)=>{assert(committed);assert.equal(send,undefined);assert.equal(db,undefined);assert.equal(limit,1);assert.deepEqual(orders,[9301]);retractions++;}},
  };
  function route(filename){const module={exports:{}};new Function('require','module','exports',ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(name=>{assert(name in dependencies,name);return dependencies[name];},module,module.exports);return module.exports;}
  const contract=route(path.join(root,'app/api/mobile/v1/contracts/[id]/telegram/route.ts')),transfer=route(path.join(root,'app/api/mobile/v1/vehicles/[id]/transfers/[eventId]/telegram/route.ts'));
  const request=method=>new NextRequest('https://qa.invalid/telegram',{method,...(method==='POST'?{body:'{}'}:{})});
  for(const [adapter,params]of[[contract,{id:'9301'}],[transfer,{id:'19303',eventId:'501'}]]){
    assert.equal((await adapter.GET(request('GET'),{params:Promise.resolve(params)})).status,200);assert.equal(callbacks.length,0);assert.equal(writes,0);
    authorized=false;assert.equal((await adapter.POST(request('POST'),{params:Promise.resolve(params)})).status,401);assert.equal(callbacks.length,0);authorized=true;
    fail=true;assert.equal((await adapter.POST(request('POST'),{params:Promise.resolve(params)})).status,409);assert.equal(callbacks.length,0);fail=false;
    for(const chosen of adapter===contract?['send','resume','retry_confirmed_absent','retract']:['send']){action=chosen;committed=false;const previous=dispatches+retractions;assert.equal((await adapter.POST(request('POST'),{params:Promise.resolve(params)})).status,200);assert(committed);assert.equal(dispatches+retractions,previous);assert.equal(callbacks.length,1);await callbacks.shift()();assert.equal(dispatches+retractions,previous+1);}
    writes=0;
  }
  assert.equal(reads,2);assert.equal(dispatches,4);assert.equal(retractions,1);
  const step={notice_id:'12',status:'sending',delivery_updated_at:new Date().toISOString(),delivery_retry_at:null,delivery_batch_count:4,delivery_message_count:5};
  const progress=()=>contract.GET(new NextRequest('https://qa.invalid/telegram?progress=1'),{params:Promise.resolve({id:'9301'})});
  authorized=false;assert.equal((await progress()).status,401);authorized=true;
  const current=await progress();
  assert.equal(current.status,200);
  assert.equal((await current.json()).active[0].delivery_message_count,5);
  assert.equal(callbacks.length,0);
  step.delivery_updated_at=new Date(Date.now()-301000).toISOString();
  await progress();assert.equal(callbacks.length,1);await callbacks.shift()();
  step.status='pending';step.delivery_retry_at=new Date(Date.now()+60000).toISOString();
  await progress();assert.equal(callbacks.length,0);
  step.delivery_retry_at=null;
  await progress();assert.equal(callbacks.length,1);await callbacks.shift()();
  assert.equal(reads,2);
  const {readContractTelegram}=load(path.join(root,'lib/server/contract-telegram'));
  const notices=[3,4].map(version=>({
    id:String(version),event_key:`manual:9301:${version}`,root_event_key:`renewal:9301:${version}`,
    event_type:'renewal',delivery_mode:'manual',status:'sent',message_ids:[version],
    payload:{renewal:{version}},content_hash:'a'.repeat(64),retraction:{state:'done'},
  }));
  const archive=[{version:3},{version:4,hidden_from_telegram:true}];
  const db={async query(sql){
    if(sql.includes('FROM himoto.orders o LEFT JOIN himoto.stores'))return{rows:[{
      store_id:1,order_status:'cancelled',draft_payload:{management_composer:{archived_renewal_versions:archive}},
    }]};
    if(sql.includes('WITH presence'))return{rows:[{version:'4'}]};
    assert(sql.includes('FROM himoto.management_contract_notifications'));
    return{rows:notices};
  }};
  for(const user of [{access_role:'admin'},{store_id:1,permissions:['contracts.read']}]){
    const {state}=await readContractTelegram(db,9301,7,user);
    assert.deepEqual(state.events.map(event=>[event.key,event.status]),[['renewal:9301:3','retracted']]);
    assert.equal(state.next_renewal_version,5);
    assert.deepEqual((await readContractTelegram(db,9301,7,user,'renewal:9301:4')).state.events,[]);
  }
  assert.equal(notices.length,2);
  const server=name=>load(path.join(root,'lib/server',name));
  const service=server('mobile-telegram'),key=require('node:crypto').randomUUID();
  let saved=0,previews=0;
  server('mobile-context').withMobileData=async(_u,_s,fn)=>fn();
  const commands=[];
  server('himoto-database').himotoPool={connect:async()=>({query:async sql=>{commands.push(sql);return{rows:[]};},release(){}})};
  server('contract-telegram').saveContractTelegram=async()=>{saved++;return 'send';};
  server('contract-telegram').readContractTelegram=async()=>{previews++;throw Error('simulated preview timeout');};
  server('mobile-writes').idempotentMobileWrite=async(_db,_u,_k,_op,_body,save)=>saved?{id:9301,revision:'1',replayed:true}:save();
  const send=prefer=>service.writeMobileContractTelegram({id:7,permissions:['contracts.read']},'9301',new NextRequest('https://qa.invalid/telegram',{
    method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key,Prefer:prefer},body:JSON.stringify({action:'send',event_key:'event',hash:'a'.repeat(64)})}));
  for(let i=0;i<2;i++)assert.deepEqual(await send('return=minimal'),{operation:'telegram.contract:9301',key,id:9301,action:'send',queued:true});
  assert.equal(saved,1);assert.equal(previews,0);assert.equal(commands.filter(c=>c==='COMMIT').length,2);
  await assert.rejects(()=>send(''),/simulated preview timeout/);
  assert.equal(previews,1);assert.equal(commands.at(-1),'ROLLBACK');
  console.log(JSON.stringify({passed:5,checks:['Inline enqueue and replay commit without preview queries while full receipts preserve their preview','GET with no pending work schedules nothing','Unauthorized/failed write schedules nothing','Explicit send/resume/retry or retract schedules only after committed service response and filters dispatcher to original contract or vehicle event','A hidden archived renewal is absent from list and direct reads, while other archived deliveries and renewal version numbering stay intact'],realTelegramRequests:0,dispatcher:'mock only'},null,2));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
