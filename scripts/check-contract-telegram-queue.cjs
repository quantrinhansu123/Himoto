// Actual claim, lease, checkpoint and pending queries in a disposable SQL engine.
// No Telegram, customer, provider or production database connections.
require('./lib/offline-tests.cjs');
const assert=require('node:assert/strict'),path=require('node:path');
const {load,root}=require('./lib/load-typescript.cjs');
const server=name=>load(path.join(root,'lib/server',name));
async function run(){
  const arg=process.argv.indexOf('--pglite-path');assert(arg>0);
  const {PGlite}=require(path.resolve(process.argv[arg+1])),db=new PGlite();
  try{
    const noticeId=require('node:crypto').randomUUID();
    await db.exec(`
      CREATE SCHEMA himoto;
      CREATE TABLE himoto.orders(id bigint primary key,customer_id bigint,store_id bigint,order_status text,order_type text,draft_payload jsonb,deleted_at timestamptz,contract_number text,draft_reference text,customer_name text,customer_phone text,total text,pid text);
      CREATE TABLE himoto.customers(id bigint,name text);
      CREATE TABLE himoto.stores(id bigint,store_name text,kind text);
      CREATE TABLE himoto.management_telegram_settings(singleton boolean,bot_cipher text);
      CREATE TABLE himoto.management_store_telegram(store_id bigint,chat_id text,thread_id integer,enabled boolean);
      CREATE TABLE himoto.management_ownership_telegram(route text,chat_id text,thread_id integer,enabled boolean);
      CREATE TABLE himoto.management_telegram_delivery_leases(chat_id text,thread_id integer,lease_id uuid,notice_id uuid,expires_at timestamptz,PRIMARY KEY(chat_id,thread_id));
      CREATE TABLE himoto.management_contract_notifications(id uuid PRIMARY KEY,order_id bigint,store_id bigint,event_key text,root_event_key text,event_type text,payload jsonb,status text,error_code text,created_at timestamptz,sent_at timestamptz,delivery_review jsonb DEFAULT '[]',message_ids jsonb,delivery_mode text DEFAULT 'manual',retraction jsonb,delivery_target jsonb,vehicle_event_id bigint,battery_contract_id bigint);
      INSERT INTO himoto.management_telegram_settings VALUES(true,'fixture');
      INSERT INTO himoto.management_store_telegram VALUES(7,'qa',1,true);
      INSERT INTO himoto.stores VALUES(7,'QA','rental');
      INSERT INTO himoto.orders(id,store_id,order_status) VALUES(1,7,'rented');
      INSERT INTO himoto.management_contract_notifications(id,order_id,store_id,event_key,event_type,status,created_at,delivery_review)
      VALUES('${noticeId}',1,7,'QA','rental','pending',now()-interval '4 minutes','[{"at":"legacy"}]');
    `);
    const progress=async(id=1)=>server('contract-telegram').readDeliveryProgress(db,id,{id:1,store_id:7});
    const shared=load(path.resolve('shared/contract-telegram'));
    const initial=await progress();
    assert(shared.isDeliverySnapshot(initial));
    assert.equal(initial.active[0].notice_id,noticeId);
    assert.deepEqual(Object.keys(initial.active[0]).sort(),['delivery_album_index','delivery_album_total','delivery_batch_count','delivery_message_count','delivery_retry_at','delivery_updated_at','notice_id','status']);
    await assert.rejects(()=>progress(2),e=>e.status===404);
    const pending=()=>server('contract-telegram-pending').readPendingContractTelegram(db,7);
    assert.equal((await pending()).total,1);
    assert.equal((await server('contract-telegram-pending').readPendingContractTelegram(db,8)).total,0);
    // Fixed-boundary recovery fixtures exercise the original fallback first.
    process.env.HIMOTO_ADAPTIVE_ALBUMS='0';
    process.env.HIMOTO_TELEGRAM_PACING='0';
    const photos=Array.from({length:17},(_,i)=>({slot:'rental-'+(i+1),mime_type:'image/jpeg',bytes:Buffer.from([255,216,255,i+1]).toString('base64')}));
    await db.query('UPDATE himoto.management_contract_notifications SET payload=$1',[JSON.stringify({photos})]);
    const worker=server('contract-notifications'),delivery=server('telegram-delivery');
    server('integration-secrets').openIntegrationSecret=()=>({token:'123:qa'});
    Object.assign(server('telegram-retractions'),{dispatchTelegramRetractions:async()=>{},telegramBotIdentity:()=>123});
    const formatText=server('contract-notification-content').contractNotificationText;
    Object.assign(server('contract-notification-content'),{contractNotificationText:()=>'qa',hydrateNotificationPhotos:async(_,id,p)=>p});
    Object.assign(server('telegram-media-cache'),{cachedTelegramMedia:async(_,id,p)=>p,rememberTelegramMedia:async()=>{}});
    let failure='source',next=0;
    const calls=[];
    const batches=delivery.telegramMediaBatches,call=delivery.telegramCall;
    delivery.telegramMediaBatches=async function*(items,start,...options){
      let cursor=start;
      for await(const batch of batches(items,start,...options)){
        if(cursor===10&&failure==='source')throw new delivery.TelegramDeliveryError('MEDIA_FETCH_FAILED',true);
        cursor+=batch.length;
        yield batch;
      }
    };
    delivery.telegramCall=async(token,method,body,send,count=1)=>{
      if(method==='sendMediaGroup' && failure!=='uncertain'){
        const current=(await progress()).active[0],album=calls.length+1;
        assert.equal(current.delivery_album_index,album);
        assert.equal(current.delivery_album_total,4);
        assert(shared.deliveryAlbumLabel(current).includes(`album ${album}/4`));
        for(let i=0;i<count;i++)assert.equal(Buffer.from(await body.get(`photo${i}`).arrayBuffer()).at(-1),next+1+i);
      }
      calls.push([method,count]);
      if(failure==='uncertain')throw new delivery.TelegramDeliveryError('SEND_UNCERTAIN');
      return Array.from({length:count},()=>++next);
    };
    const dispatch=()=>worker.dispatchContractNotifications(global.fetch,1,db,[1]);
    const read=async()=>(await db.query('SELECT * FROM himoto.management_contract_notifications WHERE id=$1',[noticeId])).rows[0];
    const expire=()=>db.query("UPDATE himoto.management_telegram_delivery_leases SET expires_at=now()-interval '1 second'");
    await dispatch();
    let row=await read();
    assert.equal(row.status,'pending');assert.equal(row.message_ids.length,10);
    const state={events:[{notice_id:noticeId,status:'pending',delivery_attachment_count:17}]};
    assert.equal(shared.mergeDelivery(state,await progress()).events[0].delivery_message_count,10);
    assert.equal(shared.mergeDelivery({events:[{notice_id:'2',status:'sending'}]},await progress()),null);
    assert.equal(row.delivery_review.at(-1).retry_after,5);
    assert.equal(row.delivery_review.at(-1).error_code,'MEDIA_FETCH_FAILED');
    assert.equal((await pending()).total,0);
    await dispatch();assert.deepEqual((await read()).delivery_review,row.delivery_review);
    await expire();await dispatch();row=await read();
    assert.equal(row.delivery_review.at(-1).retry_after,20);
    failure=null;await expire();assert.equal((await dispatch()).sent,1);
    assert.deepEqual(calls,[['sendMediaGroup',5],['sendMediaGroup',5],['sendMediaGroup',4],['sendMediaGroup',3],['sendMessage',1]]);
    assert.equal(shared.mergeDelivery(state,await progress()),null);
    row=await read();assert.equal(row.message_ids.length,18);assert.equal(row.delivery_review.at(-1).media_count,17);
    assert.equal((await pending()).total,0);
    await db.query("UPDATE himoto.management_contract_notifications SET status='pending',error_code=NULL,message_ids=NULL,delivery_review='[]'");
    failure='uncertain';await dispatch();await dispatch();
    assert.equal((await read()).status,'unknown');assert.equal(calls.length,6);
    await db.query("UPDATE himoto.management_contract_notifications SET status='sending',error_code='DELIVERY_IN_FLIGHT'");
    server('contract-notification-content').hydrateNotificationPhotos=async()=>{throw new delivery.TelegramDeliveryError('MEDIA_FETCH_FAILED',true);};
    await dispatch();assert.equal((await read()).status,'unknown');assert.equal(calls.length,6);
    console.log('PASS stalled queue, store scope, lease, retries, 5 + 5 + 4 + 3 media, summary, ambiguous POST and interrupted worker');
    // Exercise the real multipart transport against local Telegram responses.
    delivery.telegramMediaBatches=batches;
    delivery.telegramCall=call;
    Object.assign(server('contract-notification-content'),{contractNotificationText:(_,p)=>p.code,hydrateNotificationPhotos:async(_,id,p)=>p});
    await db.exec(`
      INSERT INTO himoto.management_store_telegram VALUES(31,'-100123',null,true),(23,'-100456',null,true);
      INSERT INTO himoto.stores VALUES(31,'QA','rental'),(23,'Other','rental');
      INSERT INTO himoto.orders(id,store_id,order_status) VALUES(2,31,'renting');
    `);
    const mixed=await require('./lib/check-telegram-media-first.cjs')(db,db,'himoto',worker);
    console.log('PASS',mixed.length,'media-first checks, independent topics and continued delivery');
    delete process.env.HIMOTO_ADAPTIVE_ALBUMS;
    delete process.env.HIMOTO_TELEGRAM_PACING;
    await require('./lib/check-telegram-adaptive.cjs')(db,server);
    server('contract-notification-content').contractNotificationText=formatText;
    await db.exec(`
      ALTER TABLE himoto.management_contract_notifications ADD COLUMN IF NOT EXISTS photo_phases jsonb, ADD COLUMN IF NOT EXISTS content_hash text;
      CREATE TABLE himoto.transactions(order_id bigint,object_id bigint,object_type text,name text,status text,type text,value bigint,payment_method int,cash_id bigint,bank_id bigint,bank_owner_type text);
      INSERT INTO himoto.transactions VALUES(2,52,'vehicle_swap','order:extra','approved','in',88000,1,1,NULL,NULL),
        (2,51,'vehicle_swap','order:extra','cancelled','in',90000,1,1,NULL,NULL);
    `);
    const swap={code:'QA',at:new Date().toISOString(),customer:'QA',store:'QA',actor:'QA',photos:photos.slice(0,2),vehicle_swap:{from_license:'QA1',to_license:'QA2'}};
    const swapNotice=require('node:crypto').randomUUID();
    await db.query(`INSERT INTO himoto.management_contract_notifications(id,order_id,store_id,event_key,root_event_key,event_type,status,payload,created_at,photo_phases)
      VALUES($1,2,31,'manual:qa','vehicle-swap:2:51','vehicle_swap','pending',$2,now(),'["vehicle-swap-51"]')`,[swapNotice,JSON.stringify(swap)]);
    let sends=0;
    const mockSend=async(url,options)=>{
      sends++;
      if(url.endsWith('/sendMediaGroup')){
        await db.exec(`INSERT INTO himoto.transactions VALUES(2,51,'vehicle_swap','order:extra','approved','in',500000,2,NULL,7,'personal')`);
        return Response.json({ok:true,result:[{message_id:101},{message_id:102}]});
      }
      assert(url.endsWith('/sendMessage'));
      const text=JSON.parse(options.body).text;
      assert.match(text,/Phí đổi xe: 500\.000 đ/);assert.match(text,/CK TK cá nhân/);assert.doesNotMatch(text,/88\.000|90\.000/);
      return Response.json({ok:true,result:{message_id:103}});
    };
    assert.equal((await worker.dispatchContractNotifications(mockSend,1,db,[2])).sent,1);
    const receipt=(await db.query('SELECT payload,content_hash,message_ids FROM himoto.management_contract_notifications WHERE id=$1',[swapNotice])).rows[0];
    assert.deepEqual(receipt.message_ids,[101,102,103]);assert.equal(receipt.payload.vehicle_swap.fees[0].amount,500000);
    assert.equal(receipt.content_hash,server('contract-notification-content').notificationHash('vehicle_swap',receipt.payload));
    await worker.dispatchContractNotifications(mockSend,1,db,[2]);assert.equal(sends,2);
    console.log('PASS swap fee recorded during album upload, exact summary, matching history and no duplicate');
  }finally{await db.close();}
}
run().catch(e=>{console.error(e.message,e.stack?.slice(0,650));process.exitCode=1;});
