// Invoked by check-contract-telegram-queue.cjs in its isolated PGlite instance.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {randomUUID} = require('node:crypto');

module.exports = async function checkAdaptive(db, server) {
  const {TelegramAlbumPace,telegramMediaBatches} = server('telegram-delivery');
  const {dispatchContractNotifications} = server('contract-notifications');
  const {queueReportTelegram,deliverReportTelegram,dispatchPendingReportTelegram} = server('report-telegram');
  const {reserveTelegramMessages,TelegramGroupWait} = server('telegram-pacing');
  const {readShiftTelegram} = server('shift-telegram-domain');
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE himoto_scoped;
    CREATE TABLE himoto.management_report_deliveries(delivery_key text PRIMARY KEY,store_id bigint,route text,text text,
      status text DEFAULT 'pending',message_id bigint,error_code text,created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),attachments jsonb DEFAULT '[]',media_ids jsonb DEFAULT '[]',
      text_sent boolean DEFAULT false,delivery_target jsonb,suppressed_at timestamptz);
    ALTER TABLE himoto.management_telegram_settings ADD updated_at timestamptz DEFAULT now();
    ALTER TABLE himoto.management_store_telegram ADD updated_at timestamptz DEFAULT now();
    INSERT INTO himoto.stores VALUES(70,'Fixture','rental');
    INSERT INTO himoto.orders(id,store_id,order_status) VALUES(700,70,'renting');
    INSERT INTO himoto.management_store_telegram VALUES(70,'-70001',1,true),(71,'-70001',2,true);`);
  const migration=readFileSync('docs/sql/2026-12-24-telegram-pacing.sql','utf8');
  await db.exec(migration);
  await db.exec(migration);
  const files=Array.from({length:24},(_,i)=>({mime_type:'image/jpeg',slot:'rental-'+(i+1),bytes:Buffer.from([255,216,255,i]).toString('base64')}));
  const groups=async (ms, input=files) => {
    const pace=new TelegramAlbumPace(), seen=[], counts=[];
    for await (const batch of telegramMediaBatches(input,0,Date.now()+240000,false,true,pace)) {
      counts.push(batch.length);
      seen.push(...batch.map(m=>m.data.at(-1)));
      pace.record(batch.length,1000,ms);
    }
    assert.deepEqual(seen,input.map((_,i)=>i));
    return counts;
  };
  assert.deepEqual(await groups(200),[5,7,7,5]);
  assert.deepEqual(await groups(14000),[5,4,4,4,4,3]);
  const mixed=structuredClone(files);
  mixed[7].mime_type='video/mp4';
  assert.deepEqual(await groups(200,mixed),[5,2,1,7,7,2]);
  const cached=files.map((f,i)=>({...f,telegram_file_id:'file-'+i}));
  const warm=[];
  for await (const batch of telegramMediaBatches(cached,0,Date.now()+240000,false,true,new TelegramAlbumPace())) warm.push(batch);
  assert.deepEqual(warm.map(b=>b.length),[10,10,4]);
  assert.deepEqual(warm.flat().map(f=>f.file_id),cached.map(f=>f.telegram_file_id));

  const noticeId=randomUUID();
  await db.query(`INSERT INTO himoto.management_contract_notifications(id,order_id,store_id,event_key,root_event_key,event_type,
    payload,status,created_at) VALUES($1,700,70,'qa-700','qa-700','rental',$2,'pending',now())`,[noticeId,JSON.stringify({code:'QA',photos:files})]);
  let seq=0;
  const counts=[];
  const send=async (url,options)=>{
    const group=url.endsWith('/sendMediaGroup');
    const n=group ? JSON.parse(options.body.get('media')).length : 1;
    const messages=Array.from({length:n},()=>({message_id:++seq}));
    counts.push(n);
    return Response.json({ok:true,result:group?messages:messages[0]});
  };
  const dispatch=()=>dispatchContractNotifications(send,1,db,[700]);
  const notice=async()=> (await db.query('SELECT * FROM himoto.management_contract_notifications WHERE id=$1',[noticeId])).rows[0];
  await dispatch();
  const paused=await notice();
  assert.equal(paused.status,'pending');
  assert.deepEqual(counts,[5,7,7]);
  assert.equal(paused.delivery_review.at(-1).error_code,'GROUP_PACING');
  assert.equal(paused.message_ids.length,19);
  await dispatch();
  assert.equal(seq,19);
  const shift=files.slice(0,12).map(p=>({...p,shift_category:'vehicle_stock'}));
  await queueReportTelegram(db,'shift:700',71,'Fixture','store',shift);
  const report=async()=> (await db.query("SELECT * FROM himoto.management_report_deliveries WHERE delivery_key='shift:700'")).rows[0];
  await deliverReportTelegram('shift:700',db,send,Date.now()+165000);
  const waiting=await report();
  assert.equal(waiting.status,'pending');
  assert.equal(waiting.delivery_review.at(-1).error_code,'GROUP_PACING');
  assert.equal((await readShiftTelegram(db,'700')).resume_ready,false);
  assert.equal(seq,19);
  await reserveTelegramMessages(db,'-70002',10);
  await assert.rejects(()=>reserveTelegramMessages(db,'-70001',2),TelegramGroupWait);
  await db.exec(`UPDATE himoto.management_telegram_chat_pacing SET expires='{}' WHERE chat_id='-70001';
    UPDATE himoto.management_telegram_delivery_leases SET expires_at=now()-interval '1 second' WHERE chat_id='-70001';
    UPDATE himoto.management_report_deliveries SET telegram_retry_at=now()-interval '1 second';`);
  await dispatch();
  const complete=await notice();
  assert.equal(complete.status,'sent');
  assert.deepEqual(complete.message_ids,Array.from({length:25},(_,i)=>i+1));
  assert.equal((await dispatchPendingReportTelegram(db,send,1)).attempted,1);
  const done=await report();
  assert.equal(done.status,'sent');
  assert.deepEqual(done.media_ids,Array.from({length:12},(_,i)=>i+26));
  assert.equal(Number(done.message_id),38);
  assert.deepEqual(done.delivery_review.filter(x=>x.outcome==='media_received').map(x=>[x.media_offset,x.media_count,x.upload_bytes]),[[0,5,20],[5,7,28]]);
  assert.equal(done.delivery_review.at(-1).outcome,'summary_received');
  await dispatch(); await deliverReportTelegram('shift:700',db,send);
  assert.equal(seq,38);
  const {shareTelegramCooldown}=server('telegram-pacing');
  await shareTelegramCooldown(db,'-70002',75);
  await assert.rejects(()=>reserveTelegramMessages(db,'-70002',1),e=>e.seconds>70);
  await db.exec('SET ROLE himoto_scoped');
  await assert.rejects(()=>db.query("SELECT himoto.reserve_telegram_messages('-70001',1,0)"),e=>e.code==='42501');
  await db.exec('RESET ROLE');
  console.log('PASS dynamic sizes, mixed media order, per-chat pacing across topics, retry deadlines, 38 unique acknowledgements, scoped role denial');
};
