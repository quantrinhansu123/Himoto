require('./lib/offline-tests.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const {DatabaseSync}=require('node:sqlite'),{randomUUID}=require('node:crypto');
const {load}=require('./lib/load-typescript.cjs');
const data=new DatabaseSync(':memory:');
const db={execAsync:s=>data.exec(s),runAsync:(s,...a)=>data.prepare(s).run(...a),
  getFirstAsync:(s,...a)=>data.prepare(s).get(...a),getAllAsync:(s,...a)=>data.prepare(s).all(...a)};
const mocks={
  expo:{uuid:{v4:randomUUID}},
  'expo-file-system':{File:class{create(){} write(){}},Paths:{cache:'memory'}},
  './photo-batch-store':{openPhotoDatabase:async()=>db},
  './offline-policy':{OFFLINE_TTL:86400000},
  '../../../shared/mobile-record-media':load(path.resolve('shared/mobile-record-media')),
  '../../../shared/contract-photos':load(path.resolve('shared/contract-photos'))
};
const logic={};
new Function('require','exports',ts.transpile(fs.readFileSync('mobile/src/lib/return-photo-store.ts','utf8'),
  {target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}))(id=>{assert.ok(mocks[id],id);return mocks[id]},logic);
async function test(){
 const target={entity:'contracts',kind:'return',id:101,referenceId:301,revision:'10',referenceRevision:'11',snapshot:'b'.repeat(64),label:'QA'};
 const open=()=>logic.openReturnPhotos('branch-A.session-A.order-101.item-301',target);
 const store=await open(),items=[];
 for(let i=1;i<=5;i++) {
   const item={key:randomUUID(),slot:'return-301-'+i,group:'vehicle',kind:'image',bound:target,detectQr:true,
     file:{width:10,height:10,size:2,bytes:async()=>new Uint8Array([i,9]).buffer}};
   items.push(item);
   await store.add(item);
   if(i<=3)await store.markSending(item);
   if(i<=2)await store.remove(item.key);
 }
 const recovered=await (await open()).restore();
 assert.deepEqual(recovered.map(r=>r.key),items.slice(2).map(r=>r.key));
 assert.equal(recovered[0].attempted,true);
 assert.equal(!!recovered[1].attempted,false);
 assert.deepEqual([...new Uint8Array(await recovered[0].file.bytes())],[3,9]);
 assert.deepEqual(await (await logic.openReturnPhotos('session-B',target)).restore(),[]);
 await assert.rejects(()=>store.add({...items[0],bound:{...target,referenceId:302}}));
 const proof={current:true,actorId:7,requestId:items[2].key,target,bytes:2,slot:items[2].slot};
 assert.ok(logic.verifiedReturnPhoto(recovered[0],proof,7));
 assert.ok(logic.verifiedReturnPhoto(recovered[0],{...proof,slot:'return-301-document-2'},7));
 for(const patch of [{slot:'return-301-document-1'},{actorId:9},{current:false},{requestId:items[1].key},{bytes:3},
    {target:{...target,snapshot:'c'.repeat(64)}},{target:{...target,referenceId:302}}])
   assert.equal(logic.verifiedReturnPhoto(recovered[0],{...proof,...patch},7),false);
 await store.remove(items[2].key);
 data.exec('UPDATE return_images SET expires=1');
 assert.deepEqual(await (await open()).restore(),[]);
 const trace=load(path.resolve('mobile/src/lib/return-trace'));
 trace.configureReturnTrace('12345678-1234',()=> 'deadbeef');
 trace.setReturnNetwork('wifi');
 const start=trace.returnTrace('/contracts/101/returns/preview',{method:'POST'});
 trace.setReturnNetwork('cellular');
 assert.match(start.issue(),/deadbeef.*wifi.*cellular/);
 assert.equal(trace.returnTrace('/workspace',{}),null);
 const poll=load(path.resolve('mobile/src/lib/poll-delay'));
 assert.deepEqual([1,4,8].map(dataUpdateCount=>poll.pendingDelay({dataUpdateCount,errorUpdateCount:0})),[4000,8000,15000]);
 console.log('PASS offline SQLite restore 3/5, scope, lost acknowledgement, QR, expiry, local diagnostics and backoff');
}
test().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>data.close());
