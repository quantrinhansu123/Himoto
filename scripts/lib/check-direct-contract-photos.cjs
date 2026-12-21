// Signed URLs are generated using fixture credentials. Storage reads are in memory.
const assert=require('node:assert/strict'),path=require('node:path'),{randomUUID,createHash}=require('node:crypto');
const {NextRequest}=require('next/server');
module.exports=async function({load,root,pg,user,service,writer,checks,loseCommit}){
  const original={...process.env};
  Object.assign(process.env,{PHOTO_STORAGE_PROVIDER:'cloudfly',CLOUDFLY_S3_ENDPOINT:'https://s3.cloudfly.vn',
    CLOUDFLY_S3_BUCKET:'qa-local',CLOUDFLY_S3_REGION:'hn',CLOUDFLY_S3_ACCESS_KEY_ID:'dummy',CLOUDFLY_S3_SECRET_ACCESS_KEY:'dummy',HIMOTO_DIRECT_PHOTOS:'1'});
  const {mobilePhotoBatch}=load(path.join(root,'lib/server/mobile-photo-batch'));
  const {validPhotoTicket,validBatchReceipts}=load(path.resolve('shared/mobile-photo-batch'));
  const client=load(path.join(root,'lib/server/cloudfly-videos')).cloudflyVideoClient(),send=client.send;
  try{
    const jpeg=await require('sharp')({create:{width:10,height:10,channels:3,background:'white'}}).jpeg().toBuffer();
    const sha256=createHash('sha256').update(jpeg).digest('hex');
    const slots=['rental-41','rental-42','rental-43'];
    const reviews=await service.reviewMobileDraftPhotos(user,'101',slots);
    const files=reviews.map(({review})=>({slot:review.slot,photoId:randomUUID(),sha256,bytes:jpeg.length,
      revision:review.target.revision,referenceRevision:review.target.referenceRevision,snapshot:review.target.snapshot}));
    const key=randomUUID();
    const call=(action,list=files,requestKey=key,id='101')=>mobilePhotoBatch(user,id,new NextRequest('https://fixture.invalid/photos',{
      method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':requestKey},body:JSON.stringify({action,files:list})}));
    await assert.rejects(()=>call('sign',[files[0],files[0]]),e=>e.status===400);
    await assert.rejects(()=>call('sign',files,key,'999'),e=>e.status===404);
    await assert.rejects(()=>call('sign',[{...files[0],bytes:2097153}]),e=>e.status===400);
    const tickets=await call('sign');
    for(const [i,ticket] of tickets.entries()){
      assert(validPhotoTicket(ticket,user.id,files[i]),new URL(ticket.url).searchParams.get('X-Amz-SignedHeaders'));
      assert(!validPhotoTicket(ticket,user.id+1,files[i]));
      assert(!validPhotoTicket({...ticket,url:ticket.url.replace('s3.cloudfly.vn','invalid.example')},user.id,files[i]));
      assert(!validPhotoTicket({...ticket,headers:{...ticket.headers,Authorization:'unsafe'}},user.id,files[i]));
    }
    let corrupt=true;
    client.send=async command=>{
      assert.equal(command.constructor.name,'GetObjectCommand');
      assert(tickets.some(t=>new URL(t.url).pathname==='/qa-local/'+command.input.Key));
      return {ETag:'"immutable"',ContentType:'image/jpeg',ContentLength:jpeg.length,Metadata:{sha256},Body:{
        transformToWebStream:()=>new Response(corrupt?Buffer.alloc(jpeg.length):jpeg).body}};
    };
    await assert.rejects(()=>call('commit'),e=>e.code==='PHOTO_MISMATCH');
    corrupt=false;
    await assert.rejects(()=>call('commit',[files[0],{...files[1],snapshot:'b'.repeat(64)}]),e=>e.status===409);
    assert.equal((await writer.readMobileMediaReceipt(user,key)).receipt,null);
    assert.equal((await service.reviewMobileDraftPhotos(user,'101',slots))[0].review.photo,null);
    loseCommit();
    await assert.rejects(()=>call('commit'),/lost commit/);
    const recovered=await service.reviewMobileDraftPhotos(user,'101',slots);
    assert(validBatchReceipts(recovered.map(r=>r.receipt),user.id,101,files,key));
    const replay=await call('commit');
    assert(validBatchReceipts(replay,user.id,101,files,key)&&replay.every(p=>p.replayed));
    await assert.rejects(()=>call('commit',files.slice(0,2)),e=>e.code==='REQUEST_KEY_REUSED');
    await assert.rejects(()=>call('commit',files,randomUUID()),e=>e.status===409);
    await assert.rejects(()=>call('sign'),e=>e.status===409);
    const count=await pg.query("SELECT count(*)::int n FROM himoto.management_record_photos WHERE entity_id=101 AND slot=ANY($1::text[]) AND data IS NULL AND storage_sha256=$2",[slots,sha256]);
    assert.equal(count.rows[0].n,3);
    checks.push('Private photo batch: signed actor, length, slot, digest, scoped access, atomic rollback, lost commit recovery, replay and overwrite rejection');
  }finally{
    client.send=send;
    for(const k of Object.keys(process.env))if(!(k in original))delete process.env[k];
    Object.assign(process.env,original);
  }
};
