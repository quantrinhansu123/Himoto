// Timing and transport checks. No devices, storage, provider or Telegram writes.
require('./lib/offline-tests.cjs');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),ts=require('typescript');
const {load}=require('./lib/load-typescript.cjs');
const helpers=load(path.resolve('shared/photo-transfer'));
function compile(file,dependencies){
  const out={};
  const source=fs.readFileSync('mobile/src/lib/'+file+'.ts','utf8');
  new Function('require','exports',ts.transpile(source,{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}))(k=>dependencies[k],out);
  return out;
}
async function run(){
  const u=compile('contract-photo-upload',{'expo/fetch':{},'../../../shared/mobile-photo-batch':load(path.resolve('shared/mobile-photo-batch'))});
  assert.equal(u.initialPhotoWindow(1048576),1);
  assert.equal(u.initialPhotoWindow(240000),2);
  for(const speed of [128,256])for(const bytes of [393216,1048576,2097152]){
    assert(helpers.photoDeadline(bytes)>bytes*8/speed);
  }
  const oldNow=Date.now;
  let t=1000,x;
  Date.now=()=>t;
  global.XMLHttpRequest=class {
    constructor(){this.upload={};x=this;}
    open(method){this.method=method;}
    setRequestHeader(){}
    send(){}
    abort(){this.onabort();}
  };
  try{
    const samples=[];
    const req=helpers.transferPhoto('https://fixture.invalid',{method:'PUT',body:new ArrayBuffer(16)},65536,s=>samples.push(s));
    t+=9000;
    x.upload.onprogress({loaded:16384,total:65536});
    assert(samples.at(-1).slow);
    assert.equal(u.initialPhotoWindow(240000),1);
    assert.equal(samples.at(-1).loaded,16384);
    x.upload.onprogress({loaded:65536,total:65536});
    assert(samples.at(-1).waiting);
    x.status=200;x.responseText='{"ok":true}';x.onload();
    assert((await (await req).json()).ok);
    const ctrl=new AbortController();
    const cancelled=helpers.transferPhoto('https://fixture.invalid',{signal:ctrl.signal},1024,()=>{});
    ctrl.abort();
    await assert.rejects(cancelled);
    t+=92000;
    assert.equal(u.initialPhotoWindow(240000),2);
    const buffered=helpers.transferPhoto('https://fixture.invalid',{method:'PUT'},65536,s=>samples.push(s));
    x.upload.onprogress({loaded:65536,total:65536});
    t+=29000;
    x.status=200;x.responseText='{}';x.onload();
    assert((await buffered).ok);
    assert.equal(u.initialPhotoWindow(240000),1);
  }finally{Date.now=oldNow;delete global.XMLHttpRequest;}
  const ctrl=new AbortController();
  let release,delivered=0;
  const picker=compile('record-media-photo',{'expo-file-system':{},'./prepare-photo':{},'expo-image-picker':{launchImageLibraryAsync:()=>new Promise(done=>{release=done;})}});
  const waiting=picker.selectRecordMediaPhotos(false,ctrl.signal,()=>{delivered++;});
  ctrl.abort();await waiting;
  release({canceled:false,assets:[{uri:'file:///ignored'}]});
  await new Promise(done=>setImmediate(done));
  assert.equal(delivered,0);
  console.log('PASS slow link, safe timeouts, bytes versus receipts, cancelled uploads and late picker response');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
