// Offline stress test with the actual upload loop, journal, ledger and controller.
const {start,add,metadata,scope,proof,review,journal,rules}=require('./check-mobile-contract-work.cjs');
const {load}=require('./lib/load-typescript.cjs');
const assert=require('node:assert/strict'),path=require('node:path'),{randomUUID}=require('node:crypto');
class ApiError extends Error {
 constructor(message,status,code){super(message);Object.assign(this,{status,code});}
}
const {createDraftWorkController}=load(path.resolve('mobile/src/lib/draft-work-controller'));
async function run(n,fault='none'){
 const ctx=await start(), photos=[];
 for(let i=0;i<n;i++)photos.push(await add(ctx,'rental-'+(i+1)));
 await metadata(ctx);
 const mem=new Map(),fs=require('fs'),ts=require('typescript');
 const mocks={'expo/fetch':{fetch:()=>assert.fail('external request')},'../../../shared/mobile-photo-batch':load(path.resolve('shared/mobile-photo-batch')),'react-native':{Platform:{OS:'ios'}},'expo-secure-store':{getItemAsync:async key=>mem.get(key)??null,setItemAsync:async(k,v)=>mem.set(k,v),deleteItemAsync:async k=>mem.delete(k)},'./contract-work-files':{openNativeContractWorkStore:async()=>ctx.j},'./draft-work-feature':load(path.resolve('mobile/src/lib/draft-work-feature')),'../../../shared/mobile-contract-work':rules};
 function logic(file){const output={}; const code=ts.transpile(fs.readFileSync('mobile/src/lib/'+file+'.ts','utf8'),{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS});new Function('require','exports',code)(n=>{if(!mocks[n])throw Error(n);return mocks[n]},output);return output}
 const {pendingWrites}=logic('pending-writes');logic('draft-work-links').installDraftWorkLedgerGuard(pendingWrites);
 const work=createDraftWorkController({store:ctx.j,scope,workId:ctx.id,baseDraftId:null,initialHead:ctx.head,makeUuid:randomUUID,ledger:pendingWrites});
 ctx.d.calls.length=0;
 const count=calls=>({total:calls.length,photoDigest:calls.filter(([action,k])=>action==='digest'&&k.endsWith('.jpg')).length,stateRead:calls.filter(([action,k])=>action==='read'&&k.endsWith('state.json')).length});

 const upload=logic('contract-photo-upload');
 const rows=photos.map(p=>({...p,durable:true,photo:{bytes:async()=>new ArrayBuffer(p.bytes)}}));
 let attempts=0,peak=0,completed=0,groups=0,proxy=0,active=0,problem='',putCount=0;
 const bySlot=new Map(),byKey=new Map(),network=()=>new ApiError('QA connection lost',0,'NETWORK');
 function save(slot,key){
   const photo=photos.find(p=>p.slot===slot);
   assert(photo&&!bySlot.has(slot)&&!byKey.has(key),'duplicate write');
   const receipt=proof({key,review:review(photo)},photo);
   bySlot.set(slot,receipt);byKey.set(key,receipt);
   return receipt;
 }
 const api={origin:scope.origin,
   draftPhotoReview:async(id,slots)=>slots.map(slot=>({review:review({slot}),receipt:bySlot.get(slot)??null})),
   signDraftPhotos:async(id,actor,files)=>{
     if(fault.startsWith('legacy'))throw new ApiError('disabled',409,'DIRECT_PHOTOS_DISABLED');
     return files.map(()=>({}));
   },
   commitDraftPhotos:async(id,actor,files,key)=>{
     assert(files.length<=3);groups++;
     if(fault==='before'&&groups===2)throw network();
     const receipts=files.map((f,i)=>save(f.slot,i?f.photoId:key));
     if(fault==='after'&&groups===2)throw network();
     return receipts;
   },
   uploadRecordMedia:async(target,slot,expected,bytes,key)=>{
     proxy++;
     if(fault==='legacy-before'&&proxy===4)throw network();
     const receipt=save(slot,key);
     if(fault==='legacy-after'&&proxy===4)throw network();
     return receipt;
   },
   mediaReceipt:async key=>({receipt:byKey.get(key)??null}),
   resolveWrite:async key=>({status:byKey.has(key)?'committed':'cancelled'})
 };
 const put=async file=>{
   peak=Math.max(peak,++active);putCount++;
   await new Promise(resolve=>setImmediate(resolve));active--;
   return fault!=='outage'&&!(fault==='fourth'&&file.slot==='rental-4');
 };
 const ref=current=>({current}),noop=()=>{},retryTimer=ref(null),runUploadRef=ref(null);
 const bindings={api,ApiError,session:{user:{id:scope.userId,storeId:scope.storeId,allStores:false}},
   ...load(path.resolve('shared/mobile-contract-photo-order')),...load(path.resolve('shared/mobile-media-delete')),
   ...load(path.resolve('shared/mobile-record-media')),...upload,stagePhotoWindow:(items,actor,signal,progress)=>upload.stagePhotoWindow(items,actor,signal,progress,put),
   offlineStatus:{get:()=>({connected:true})},pendingWrites,contractId:2001,vehicles:[{id:'303'}],copyAfter:false,
   docs:ref({work,getPhotos:()=>rows,getVideos:()=>[],markSaved:(id,savedTo)=>{rows.find(p=>p.id===id).savedTo=savedTo;}}),
   retryTimer,runUploadRef,running:ref(false),alive:ref(true),token:ref('qa'),retryCount:ref(0),attempt:ref(null),
   useProxy:ref(false),transfer:ref(null),approvedReplacement:ref(null),waitingForConnection:ref(false),
   photoPlan:{},completeRef:ref(async()=>{completed++;}),setError:m=>{problem=m;},setBusy:noop,setMeter:noop,setProgress:noop,setRetryNotice:noop,
   toast:{success:noop},haptics:{success:noop}};
 const component=fs.readFileSync('mobile/src/components/contract-photo-save.tsx','utf8');
 const loop=component.slice(component.indexOf('  async function runUpload('),component.indexOf('  const runUploadRef'));
 const code=ts.transpile(loop,{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS});
 const execute=runUploadRef.current=new Function(...Object.keys(bindings),code+';return runUpload;')(...Object.values(bindings));
 do{
   await execute(attempts++>0);
   if(retryTimer.current)clearTimeout(retryTimer.current);
   if(attempts===1&&['fourth','legacy-before'].includes(fault))assert.equal(bySlot.size,n-1,problem);
 }while(!completed&&retryTimer.current&&attempts<3);
 assert.equal(completed,1,problem);
 assert.equal(bySlot.size,n);assert.equal(byKey.size,n);
 assert(rows.every(p=>p.savedTo===2001));assert(!work.pending('photo'));
 assert.equal(await pendingWrites.lookup(scope,'media.contract:2001')??null,null);
 const stats=count(ctx.d.calls);
 ctx.d.lockKey=randomUUID(); // New process with an empty integrity cache.
 const restored=await journal(ctx.d).load(ctx.id);
 assert.equal(rules.remainingWorkPhotos(restored.work).length,0);
 if(fault==='none'){
   assert.equal(groups,1+Math.ceil(Math.max(0,n-2)/3));
   assert.equal(proxy,0);assert.equal(peak,Math.min(n,n===3?2:3));
   assert.equal(stats.photoDigest,0);assert(stats.total<=n*100);
 }
 if(fault==='outage')assert.equal(putCount,4);
 if(fault==='fourth')assert.equal(proxy,1);
 console.log({n,fault,peak,attempts,groups,proxy,...stats});
}
(async()=>{
 for(const n of [1,10,17,30])await run(n);
 for(const fault of ['fourth','before','after','outage','legacy-before','legacy-after'])await run(17,fault);
})().catch(e=>{console.error(e);process.exitCode=1;});
