// Isolated PostgreSQL / synthetic FCM transport. No dotenv, external I/O or live accounts.
require('./lib/offline-tests.cjs');
globalThis.AsyncLocalStorage ??= require('node:async_hooks').AsyncLocalStorage;
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const {NextRequest}=require('next/server'),{load,root}=require('./lib/load-typescript.cjs');
async function run(){
 const arg=process.argv.indexOf('--pglite-path');assert(arg>=0);
 const {PGlite}=require(path.resolve(process.argv[arg+1])),pg=new PGlite(),checks=[];
 const raw={release(){},async query(sql,values){const result=!values&&sql.includes(';')?(await pg.exec(sql)).at(-1):await pg.query(sql,values);return {...result,rowCount:result.rows.length||result.affectedRows||0};}};
 global.himotoPool={connect:async()=>raw,query:raw.query.bind(raw)};
 const db=load(path.join(root,'lib/server/himoto-database'));
 const table=load(path.join(root,'lib/server/management-table'));
 const {dataAccess}=load(path.join(root,'lib/server/access-context'));
 const sessions=load(path.join(root,'lib/server/management-session'));
 const manager={id:7,name:'QA',role:'staff',access_role:'branch_manager',store_id:23,scope_all:false,permissions:['contracts.read','contracts.finalize','vehicles.read','vehicles.receive']};
 const other={...manager,id:8,store_id:24},staff={...manager,access_role:'branch_staff'},none={...manager,access_role:'custom',permissions:[]};
 // Contract due calculations are covered by the real web billing suites. This
 // seam checks that the notification adapter uses that projection and scope.
 table.readContractAttentionRows=async(c)=>{
  assert(dataAccess.getStore());
  const rows=(await c.query('SELECT o.id,o.contract_number AS code,o.store_id,s.store_name FROM himoto.orders o JOIN himoto.stores s ON s.id=o.store_id ORDER BY o.id')).rows;
  for(const row of rows) row.store_id=Number(row.store_id);
  return rows.flatMap(r=>[{...r,status:'overdue'}, {...r,id:Number(r.id)+100000,status:'renting',end_date:new Date(Date.now()+3600000).toISOString()}]);
 };
 const api=load(path.join(root,'lib/server/mobile-notifications')),dto=load(path.resolve('shared/mobile-notifications'));
 try{
  await pg.exec(`CREATE SCHEMA himoto;CREATE ROLE himoto_scoped;CREATE ROLE anon;CREATE ROLE authenticated;
   CREATE TABLE himoto.users(id bigint PRIMARY KEY,name text,email text,role text,role_id bigint,store_id bigint,status text DEFAULT 'active',deleted_at timestamptz);
   CREATE TABLE himoto.management_account_access(user_id bigint PRIMARY KEY,access_role text,store_id bigint,scope_all boolean DEFAULT false,permissions jsonb,enabled boolean DEFAULT true);
   INSERT INTO himoto.users(id,name,role,store_id,status) VALUES
     (7,'QA Manager','staff',23,'active'),
     (8,'QA Other','staff',24,'active');
   INSERT INTO himoto.management_account_access(user_id,access_role,store_id,scope_all,permissions,enabled) VALUES
     (7,'branch_manager',23,false,'["contracts.read","contracts.finalize","contracts.return","vehicles.read","vehicles.receive"]',true),
     (8,'branch_manager',24,false,'["contracts.read","contracts.finalize","contracts.return","vehicles.read","vehicles.receive"]',true);
   CREATE TABLE himoto.stores(id bigint PRIMARY KEY,store_name text,kind text);INSERT INTO himoto.stores VALUES(23,'QA Thuê sở hữu','lease_to_own'),(24,'QA khác','rental');
   CREATE TABLE himoto.staff_profiles(id bigint PRIMARY KEY,store_id bigint,user_id bigint,status text DEFAULT 'active');
   INSERT INTO himoto.staff_profiles(id,store_id,user_id) VALUES(701,23,7);
   CREATE TABLE himoto.orders(id bigint PRIMARY KEY,store_id bigint,contract_number text,draft_reference text,order_status text,order_type text,draft_payload jsonb DEFAULT '{}',deleted_at timestamptz);
   INSERT INTO himoto.orders VALUES(101,23,'QA101',NULL,'renting','daily','{}',NULL),(102,24,'QA102',NULL,'renting','ownership','{}',NULL),
    (103,23,'QA103',NULL,'draft','ownership','{}',NULL),(104,23,'QA104',NULL,'renting','ownership','{"management_composer":{"approval":{"at":"2026-11-05"}}}',NULL);
   CREATE TABLE himoto.vehicles(id bigint PRIMARY KEY,license text,name text,status text,store_id bigint,deleted_at timestamptz);
   INSERT INTO himoto.vehicles VALUES(201,'QA201','Xe QA','in_transit',23,NULL),(202,'QA202','Xe QA','in_transit',24,NULL),(203,'QA203','Xe QA','in_transit',23,NULL),(204,'QA204','Xe QA','in_transit',23,NULL);
   CREATE TABLE himoto.vehicle_location_events(id bigint PRIMARY KEY,vehicle_id bigint,event_type text,from_store_id bigint,to_store_id bigint,created_by bigint,created_at timestamp DEFAULT now(),ref_type text,ref_id bigint,audit_snapshot jsonb DEFAULT '{}');
   INSERT INTO himoto.vehicle_location_events(id,vehicle_id,event_type,from_store_id,to_store_id) VALUES(301,201,'manual_transfer',24,23),(302,202,'manual_transfer',23,24),(303,203,'manual_transfer',24,23),(304,204,'manual_transfer',24,23);
   UPDATE himoto.vehicle_location_events SET audit_snapshot='{"reconciliation":{"superseded":true}}' WHERE id=304;
   INSERT INTO himoto.vehicle_location_events(id,vehicle_id,event_type,ref_type,ref_id) VALUES(305,203,'manual_transfer_receive','vehicle_location_events',303);
   GRANT USAGE ON SCHEMA himoto TO himoto_scoped;GRANT SELECT ON ALL TABLES IN SCHEMA himoto TO himoto_scoped;
   ALTER TABLE himoto.orders ENABLE ROW LEVEL SECURITY;CREATE POLICY orders_scope ON himoto.orders TO himoto_scoped USING(current_setting('himoto.scope_all',true)='true' OR store_id=NULLIF(current_setting('himoto.store_id',true),'')::bigint);
   CREATE TABLE himoto.management_mobile_sessions(id uuid PRIMARY KEY,user_id bigint NOT NULL,password_version integer,token_hash char(64),expires_at timestamptz,revoked_at timestamptz);`);
  const a=await api.readMobileNotifications(manager);assert(dto.isMobileNotifications(a));
  assert.deepEqual(a.pushCategories,['shift','contract','transfer']);
  assert.deepEqual(a.groups.map(g=>[g.kind,g.count]),[['transfer',1],['due',3],['overdue',3],['approval',1]]);
  const b=await api.readMobileNotifications(other);assert.equal(b.groups.find(g=>g.kind==='transfer').count,1);assert.equal(b.groups.find(g=>g.kind==='approval').count,1);
  assert(!(await api.readMobileNotifications(staff)).groups.some(g=>g.kind==='approval'));
  assert.deepEqual((await api.readMobileNotifications(staff)).pushCategories,['shift','transfer']);
  assert.deepEqual((await api.readMobileNotifications({...manager,access_role:'telesale_queue'})).pushCategories,[]);
  // The actual web permission model grants fleet read/receive to every signed-in
  // account, including a custom account without contract grants. Preserve it.
  assert.deepEqual((await api.readMobileNotifications(none)).groups,[{kind:'transfer',count:1}]);
  const list=await api.readMobileNotificationList(manager,'approval',new URLSearchParams());assert(dto.isMobileNotificationList(list));assert.deepEqual(list.rows,[{id:101,label:'QA101'}]);
  const transfer=await api.readMobileNotificationList(manager,'transfer',new URLSearchParams());
  assert.deepEqual(transfer.rows,[{id:201,label:'QA201',target:'transfer',target_id:301}]);
  const transferNotice=load(path.join(root,'lib/server/mobile-notification-transfer')).readMobileTransferNotice;
  const notice=(user,id,eventId)=>transferNotice(user,String(id),new URLSearchParams({eventId:String(eventId)}));
  const pending=await notice(manager,201,301);
  assert(dto.isMobileTransferNotice(pending));assert.equal(pending.status,'pending');assert.equal(pending.canReceive,true);
  assert.equal((await notice(other,201,301)).canReceive,false);
  await assert.rejects(()=>notice({...manager,store_id:99},201,301),e=>e.status===404);
  const received=await notice(manager,203,303);
  assert.equal(received.status,'received');assert.equal(received.canReceive,false);assert(received.resolvedAt);
  assert.equal((await notice(manager,204,304)).status,'closed');
  await assert.rejects(()=>api.readMobileNotificationList(none,'approval',new URLSearchParams()),e=>e.status===403);
  await assert.rejects(()=>api.readMobileNotificationList(manager,'gps_alert',new URLSearchParams()),e=>e.status===403);
  await assert.rejects(()=>api.readMobileNotificationList(manager,'bad',new URLSearchParams()),e=>e.status===404);
  const admin={...manager,role:'admin',access_role:'admin',scope_all:true};
  const allDue=await api.readMobileNotificationList(admin,'due',new URLSearchParams());
  assert.equal(allDue.total,4);assert.deepEqual(allDue.stores.map(s=>[s.id,s.count]).sort((a,b)=>a[0]-b[0]),[[23,3],[24,1]]);
  const storeDue=await api.readMobileNotificationList(admin,'due',new URLSearchParams('store=24'));
  assert.deepEqual(storeDue.rows.map(row=>row.id),[100102]);
  assert.equal((await api.readMobileNotificationList(manager,'overdue',new URLSearchParams('store=24'))).total,0);
  await assert.rejects(()=>api.readMobileNotificationList(manager,'transfer',new URLSearchParams('store=24')),e=>e.status===400);
  await pg.exec(`CREATE TABLE himoto.management_attendance_locations(store_id bigint PRIMARY KEY,latitude numeric,longitude numeric);
    INSERT INTO himoto.management_attendance_locations VALUES(23,21.02,105.82);
    CREATE TABLE himoto.management_staff_attendance(id bigint PRIMARY KEY,actor_id bigint,staff_id bigint,staff_name text,store_id bigint,clock_in_at timestamptz,clock_out_at timestamptz,in_location jsonb,out_location jsonb);
    INSERT INTO himoto.management_staff_attendance VALUES
      (501,7,101,'NV Lệch GPS',23,now()-interval '1 hour',NULL,'{"latitude":21.03,"longitude":105.82,"accuracy":10,"timestamp":1700000000000}',NULL),
      (502,7,101,'NV GPS sai số cao',23,now()-interval '1 hour',NULL,'{"latitude":21.023,"longitude":105.82,"accuracy":400,"timestamp":1700000000000}',NULL);`);
  const adminNotif=await api.readMobileNotifications(admin);assert(dto.isMobileNotifications(adminNotif));
  assert.equal(adminNotif.groups.find(g=>g.kind==='gps_alert')?.count,1);
  const gpsList=await api.readMobileNotificationList(admin,'gps_alert',new URLSearchParams());assert(dto.isMobileNotificationList(gpsList));
  assert.equal(gpsList.rows.length,1);assert.equal(gpsList.rows[0].target,'attendance');assert.equal(gpsList.rows[0].target_id,501);
  assert(!(await api.readMobileNotifications(manager)).groups.some(g=>g.kind==='gps_alert'));
  assert.deepEqual(adminNotif.pushCategories,['shift','contract','transfer','deposit_refund','gps']);
  checks.push('Real scoped SQL: destination branch only, resolved/superseded transfers excluded; actual web approval helper and contract reader delegation; accounts without contract grants receive only the fleet group granted by web');
  const sql=fs.readFileSync(path.resolve('docs/sql/2026-11-05-mobile-push.sql'),'utf8');await pg.exec(sql);await pg.exec(sql);
  await pg.exec(fs.readFileSync(path.resolve('docs/sql/2026-11-06-mobile-refresh-tokens.sql'),'utf8'));
  await pg.exec(`CREATE FUNCTION himoto.access_store(id bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT current_setting('himoto.scope_all',true)='true' OR id=NULLIF(current_setting('himoto.store_id',true),'')::bigint $$;
    CREATE TABLE himoto.transactions(id bigint PRIMARY KEY,order_id bigint,store_id bigint,status text,type text,name text);`);
  await pg.exec(fs.readFileSync(path.resolve('docs/sql/2026-11-05-mobile-activity-events.sql'),'utf8'));
  const richSql=fs.readFileSync(path.resolve('docs/sql/2026-12-04-rich-notifications-and-telemetry.sql'),'utf8');await pg.exec(richSql);await pg.exec(richSql);
  const groupHash=require('node:crypto').createHash('sha256').update(JSON.stringify(['201:301'])).digest('hex').slice(0,24);
  const historicalIds=await pg.query(`INSERT INTO himoto.management_mobile_notifications
    (user_id, kind, category, title, body, dedupe_key, target_screen, target_params)
    VALUES (7,'transfer','transfer','QA','QA',$1,'transfer','{"id":"201"}'),
      (7,'transfer','transfer','QA','QA','transfer:201:301','transfer','{"id":"201"}') RETURNING id`,[`group:transfer:${groupHash}`]);
  // Replaying a notice after the same vehicle was sent again must open its original dispatch.
  await pg.exec(`ALTER TABLE himoto.vehicle_location_events DISABLE TRIGGER mobile_activity_transfer;
    INSERT INTO himoto.vehicle_location_events(id,vehicle_id,event_type,from_store_id,to_store_id,ref_type,ref_id)
      VALUES (306,201,'manual_transfer_reject',24,23,'vehicle_location_events',301),
        (307,201,'manual_transfer',24,23,NULL,NULL);`);
  for(const {id} of historicalIds.rows){
    const params=new URLSearchParams({notificationId:String(id)});
    const historic=await transferNotice(manager,'201',params);
    assert.equal(historic.eventId,301);assert.equal(historic.status,'rejected');assert.equal(historic.canReceive,false);
    await assert.rejects(()=>transferNotice(other,'201',params),e=>e.status===404);
  }
  assert.equal((await notice(manager,201,307)).status,'pending');
  await pg.exec(`DELETE FROM himoto.vehicle_location_events WHERE id IN(306,307);
    DELETE FROM himoto.management_mobile_notifications WHERE kind='transfer';
    ALTER TABLE himoto.vehicle_location_events ENABLE TRIGGER mobile_activity_transfer;`);
  checks.push('A transfer notice tracks the original dispatch across later transfers, including legacy group and event links, and respects branch and inbox ownership.');
  for(const role of ['anon','authenticated','himoto_scoped']){
   const privileges=(await pg.query(`SELECT has_table_privilege($1,'himoto.management_mobile_push_devices','SELECT') AS devices,has_table_privilege($1,'himoto.management_mobile_push_deliveries','SELECT') AS deliveries,has_table_privilege($1,'himoto.management_mobile_notifications','SELECT') AS inbox,has_table_privilege($1,'himoto.management_mobile_client_errors','SELECT') AS errors`,[role])).rows[0];assert.deepEqual(privileges,{devices:false,deliveries:false,inbox:false,errors:false});
  }
  process.env.HIMOTO_MOBILE_ENABLED='true';process.env.HIMOTO_MOBILE_PUSH_ENABLED='true';
  Object.assign(process.env,{GCP_PROJECT_ID:'himoto-offline',GCP_PROJECT_NUMBER:'123456789',GCP_SERVICE_ACCOUNT_EMAIL:'himoto-fcm@himoto-offline.iam.gserviceaccount.com',GCP_WORKLOAD_IDENTITY_POOL_ID:'himoto-test',GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID:'vercel-prod'});
  const fcm=load(path.join(root,'lib/server/mobile-push-fcm'));assert(fcm.mobilePushConfigured());
  let provider='sent',sends=0,lastSentMsg=null;
  global.fetch=async(url,init)=>{
   if(url==='https://sts.googleapis.com/v1/token'){
    const request=JSON.parse(init.body);assert.equal(request.subjectToken,'offline-synthetic-oidc');assert.equal(request.audience,'//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/himoto-test/providers/vercel-prod');assert(!('Authorization' in init.headers));
    return {ok:true,json:async()=>({access_token:'offline-federated-token',expires_in:3600})};
   }
   if(url.startsWith('https://iamcredentials.googleapis.com/')){
    assert.equal(init.headers.Authorization,'Bearer offline-federated-token');assert.deepEqual(JSON.parse(init.body).scope,['https://www.googleapis.com/auth/firebase.messaging']);assert.equal(JSON.parse(init.body).lifetime,'600s');
    return {ok:true,json:async()=>({accessToken:'offline-synthetic-access',expireTime:new Date(Date.now()+600000).toISOString()})};
   }
   assert.equal(url,'https://fcm.googleapis.com/v1/projects/himoto-offline/messages:send');sends++;
   const msg=JSON.parse(init.body).message;lastSentMsg=msg;
   assert(msg.data.kind && msg.data.screen==='notifications' && msg.data.targetScreen && msg.data.targetParams);
   assert(['PUBLIC','PRIVATE'].includes(msg.android.notification.visibility));
   assert(!JSON.stringify(msg).includes('customer'));
   if(provider==='unknown')throw Error('Synthetic lost response');
   return {ok:provider==='sent',status:provider==='sent'?200:provider==='failed'?400:404,json:async()=>provider==='sent'?{name:'projects/offline/messages/1'}:provider==='failed'?{error:{}}:{error:{details:[{errorCode:'UNREGISTERED'}]}}};
  };
  const c={projectId:'himoto-offline',projectNumber:'123456789',serviceAccount:'himoto-fcm@himoto-offline.iam.gserviceaccount.com',pool:'himoto-test',provider:'vercel-prod'};
  assert.equal(await fcm.federatedFcmToken(c,async()=>'offline-synthetic-oidc'),'offline-synthetic-access');
  assert.equal(await fcm.sendMobilePush('synthetic-device-token-123','transfer',{title:'Điều chuyển xe · 29A-123.45',body:'CS A chuyển sang CS B',targetScreen:'transfer',targetParams:{id:'201'},hideLockscreenDetail:false}),'sent');
  assert.equal(lastSentMsg.android.notification.visibility,'PUBLIC');assert.equal(lastSentMsg.android.ttl,'86400s');assert.equal(lastSentMsg.android.notification.channel_id,'himoto-urgent');
  assert.equal(await fcm.sendMobilePush('synthetic-device-token-123','shift_reminder',{title:'Lịch làm hôm nay',body:'Ca sáng 08:00-17:00',targetScreen:'attendance',hideLockscreenDetail:true}),'sent');
  assert.equal(lastSentMsg.android.notification.visibility,'PRIVATE');assert.equal(lastSentMsg.android.ttl,'43200s');assert.equal(lastSentMsg.android.notification.channel_id,'himoto-shift');
  provider='invalid';assert.equal(await fcm.sendMobilePush('synthetic-device-token-123','transfer'),'invalid');provider='sent';
  checks.push('Additive migrations rerun safely; credential/inbox/telemetry tables deny every scoped/client role; keyless Vercel OIDC → FCM supports rich title/body, deep-links, 12–24h TTL, HIGH channels, and lockscreen privacy toggle');
  const push=load(path.join(root,'lib/server/mobile-push'));
  sessions.sessionUserById=async id=>id===7?manager:other;
  const sid=randomUUID();await pg.query("INSERT INTO himoto.management_mobile_sessions VALUES($1,7,0,$2,now()+interval '1 day',NULL)",[sid,'a'.repeat(64)]);
  const req=token=>new NextRequest('https://fixture.invalid/notifications/device',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});
  await push.registerMobilePush(req('synthetic-device-token-123'),7,sid);assert((await push.readMobilePushStatus(sid)).enabled);
  const before=sends;let result=await push.dispatchMobilePush();assert.equal(result.checked,1);assert.equal(result.sent,0);assert.equal(sends,before);
  await pg.exec("UPDATE himoto.management_mobile_push_devices SET checked_at=now()-interval '10 minutes'");await push.dispatchMobilePush();assert.equal(sends,before);
  await pg.query("UPDATE himoto.orders SET draft_payload=$1 WHERE id=101",[{management_composer:{approval:{at:'2026-11-05'}}}]);
  await pg.exec("UPDATE himoto.management_mobile_push_devices SET checked_at=now()-interval '10 minutes'");await push.dispatchMobilePush();assert.equal(sends,before);
  await push.disableMobilePush(sid);assert.equal((await push.readMobilePushStatus(sid)).enabled,false);await push.dispatchMobilePush();assert.equal(sends,before);
  await push.registerMobilePush(req('synthetic-device-token-123'),7,sid);
  await pg.query('UPDATE himoto.management_mobile_sessions SET revoked_at=now() WHERE id=$1',[sid]);
  await pg.exec("UPDATE himoto.management_mobile_push_devices SET checked_at=now()-interval '10 minutes'");await push.dispatchMobilePush();assert.equal(sends,before);assert.equal((await push.readMobilePushStatus(sid)).enabled,false);
  checks.push('Scheduled scans do not recreate timeline summaries or duplicate actionable events');
  const otherSession=randomUUID();await pg.query("INSERT INTO himoto.management_mobile_sessions VALUES($1,8,0,$2,now()+interval '1 day',NULL)",[otherSession,'b'.repeat(64)]);
  await push.registerMobilePush(req('synthetic-device-token-123'),8,otherSession);
  assert.equal((await push.readMobilePushStatus(sid)).enabled,false);assert((await push.readMobilePushStatus(otherSession)).enabled);
  sessions.sessionUserById=async id=>id===7?manager:{...admin,id:8};
  provider='unknown';const beforeUnknown=sends;await push.dispatchMobilePush();assert.equal(sends,beforeUnknown+1);
  await push.dispatchAdminGpsPush();assert.equal(sends,beforeUnknown+1);
  assert.equal((await pg.query("SELECT count(*)::int AS n FROM himoto.management_mobile_push_deliveries WHERE outcome='unknown'")).rows[0].n,1);
  provider='invalid';await push.registerMobilePush(req('synthetic-device-token-other'),8,otherSession);await push.dispatchMobilePush();
  assert.equal((await pg.query("SELECT count(*)::int AS n FROM himoto.management_mobile_push_devices WHERE enabled AND token='synthetic-device-token-other'")).rows[0].n,0);
  sessions.sessionUserById=async id=>id===7?manager:other;
  provider='sent';const activitySession=randomUUID();
  await pg.query("INSERT INTO himoto.management_mobile_sessions VALUES($1,7,0,$2,now()+interval '1 day',NULL)",[activitySession,'c'.repeat(64)]);
  const activityRequest=new NextRequest('https://fixture.invalid/notifications/device',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:'synthetic-activity-device-123',activity:true})});
  await push.registerMobilePush(activityRequest,7,activitySession);
  await pg.exec("UPDATE himoto.orders SET order_status='renting' WHERE id=103");
  await pg.exec("INSERT INTO himoto.transactions VALUES(1,103,23,'approved','in','order:payment')");
  await push.dispatchMobilePush();
  const activityRows=(await pg.query(`SELECT e.kind,d.outcome FROM himoto.management_mobile_activity_deliveries d
    JOIN himoto.management_mobile_activity_events e ON e.id=d.event_id ORDER BY e.id`)).rows;
  assert.deepEqual(activityRows,[]);
  const sendsAfterActivity=sends;
  await pg.exec("UPDATE himoto.management_mobile_push_devices SET checked_at=now()-interval '10 minutes'");
  await push.dispatchMobilePush();assert.equal(sends,sendsAfterActivity);
  provider='unknown';
  await pg.exec("UPDATE himoto.orders SET draft_payload='{\"management_composer\":{\"versions\":[{\"kind\":\"renewal\",\"version\":2}]}}' WHERE id=103");
  await pg.exec("UPDATE himoto.management_mobile_push_devices SET checked_at=now()-interval '10 minutes'");
  await push.dispatchMobilePush();
  assert.equal((await pg.query("SELECT count(*)::int n FROM himoto.management_mobile_activity_deliveries WHERE outcome='unknown'")).rows[0].n,0);
  const sendsAfterUnknown=sends;
  await pg.exec("UPDATE himoto.management_mobile_push_devices SET checked_at=now()-interval '10 minutes'");
  await push.dispatchMobilePush();assert.equal(sends,sendsAfterUnknown);
  provider='sent';
  await push.registerMobilePush(req('synthetic-activity-device-123'),7,activitySession);
  await pg.exec("UPDATE himoto.orders SET draft_payload='{\"management_composer\":{\"versions\":[{\"kind\":\"renewal\",\"version\":2},{\"kind\":\"renewal\",\"version\":3}]}}' WHERE id=103");
  await pg.exec("UPDATE himoto.management_mobile_push_devices SET checked_at=now()-interval '10 minutes'");
  await push.dispatchMobilePush();
  assert.equal((await pg.query("SELECT count(*)::int n FROM himoto.management_mobile_activity_deliveries WHERE outcome='sent'")).rows[0].n,0);
  const upgradedRequest=new NextRequest('https://fixture.invalid/notifications/device',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:'synthetic-activity-device-123',activity:true})});
  await push.registerMobilePush(upgradedRequest,7,activitySession);
  await pg.exec("UPDATE himoto.orders SET draft_payload='{\"management_composer\":{\"versions\":[{\"kind\":\"renewal\",\"version\":2},{\"kind\":\"renewal\",\"version\":3},{\"kind\":\"renewal\",\"version\":4}]}}' WHERE id=103");
  await pg.exec("UPDATE himoto.management_mobile_push_devices SET checked_at=now()-interval '10 minutes'");
  let scopeReads=0;sessions.sessionUserById=async id=>id===7?(++scopeReads===1?manager:{...manager,permissions:['vehicles.read']}):other;
  await push.dispatchMobilePush();
  assert.equal((await pg.query("SELECT count(*)::int n FROM himoto.management_mobile_activity_deliveries d JOIN himoto.management_mobile_activity_events e ON e.id=d.event_id WHERE e.event_key='renewal:103:4'")).rows[0].n,0);
  sessions.sessionUserById=async id=>id===7?manager:other;
  await pg.exec("UPDATE himoto.management_mobile_push_devices SET checked_at=now()-interval '10 minutes'");
  await push.dispatchMobilePush();
  assert.equal((await pg.query("SELECT count(*)::int n FROM himoto.management_mobile_activity_deliveries d JOIN himoto.management_mobile_activity_events e ON e.id=d.event_id WHERE e.event_key='renewal:103:4' AND d.outcome='sent'")).rows[0].n,0);
  checks.push('Routine committed activity remains readable but never sends push, including devices previously opted in; actionable groups retain scoped deduplication');
  const testRequest=body=>new NextRequest('https://fixture.invalid/notifications/test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const testSends=sends;assert.deepEqual(await push.testMobilePush(testRequest({}),7,activitySession),{outcome:'sent'});assert.equal(sends,testSends+1);
  await assert.rejects(()=>push.testMobilePush(testRequest({}),7,activitySession),e=>e.code==='PUSH_TEST_LIMIT');
  await assert.rejects(()=>push.testMobilePush(testRequest({}),8,activitySession),e=>e.code==='PUSH_TEST_LIMIT');
  await assert.rejects(()=>push.testMobilePush(testRequest({token:'foreign-device'}),7,activitySession),e=>e.status===400);
  assert.equal(sends,testSends+1);checks.push('Self-test targets only the current actor/session device, refuses injected recipients and rate-limits repeated sends without business writes');
  const refreshSession=randomUUID(),refreshToken='d'.repeat(64);
  await pg.query("INSERT INTO himoto.management_mobile_sessions VALUES($1,7,0,$2,now()+interval '15 minutes',NULL)",[refreshSession,'e'.repeat(64)]);
  await push.registerMobilePush(req('synthetic-refresh-device-123'),7,refreshSession);
  await pg.query("UPDATE himoto.management_mobile_sessions SET expires_at=now()-interval '1 minute' WHERE id=$1",[refreshSession]);
  await pg.query("INSERT INTO himoto.management_mobile_refresh_sessions(session_id,token_hash,expires_at,absolute_expires_at) VALUES($1,$2,now()+interval '30 days',now()+interval '90 days')",[refreshSession,refreshToken]);
  sessions.sessionUserById=async id=>id===7?admin:other;
  await push.dispatchMobilePush();
  const refreshHash=require('node:crypto').createHash('sha256').update('synthetic-refresh-device-123').digest('hex');
  const delivered=async()=>Number((await pg.query('SELECT count(*) AS n FROM himoto.management_mobile_push_deliveries WHERE token_hash=$1',[refreshHash])).rows[0].n);
  const refreshDeliveries=await delivered();assert(refreshDeliveries>0);assert((await push.readMobilePushStatus(refreshSession)).enabled);
  await pg.query("UPDATE himoto.management_mobile_refresh_sessions SET expires_at=now()-interval '1 minute' WHERE session_id=$1",[refreshSession]);
  await pg.query("UPDATE himoto.management_mobile_push_devices SET checked_at=now()-interval '10 minutes' WHERE session_id=$1",[refreshSession]);await push.dispatchMobilePush();
  assert.equal((await push.readMobilePushStatus(refreshSession)).enabled,false);assert.equal(await delivered(),refreshDeliveries);
  await pg.query("UPDATE himoto.management_mobile_refresh_sessions SET expires_at=now()+interval '30 days' WHERE session_id=$1",[refreshSession]);
  await push.registerMobilePush(req('synthetic-refresh-device-123'),7,refreshSession);
  await pg.query('UPDATE himoto.management_mobile_sessions SET revoked_at=now() WHERE id=$1',[refreshSession]);await push.dispatchMobilePush();assert.equal((await push.readMobilePushStatus(refreshSession)).enabled,false);
  checks.push('Closed-app push survives 15-minute access expiry while refresh is valid; expired refresh and revoked device family stop delivery without extending API access');
  // Rich inbox, preferences, shift reminders, client error telemetry, and QR code verification
  sessions.sessionUserById=async id=>id===7?manager:other;
  const inboxApi=load(path.join(root,'lib/server/mobile-notification-inbox'));
  const eventsApi=load(path.join(root,'lib/server/mobile-notification-events'));
  const errApi=load(path.join(root,'lib/server/mobile-client-errors'));
  const {generateQrCode}=load(path.join(root,'lib/qr-svg'));
  const jsQR=require('jsqr');

  await inboxApi.createAndDispatchNotifications([{userId:7,kind:'transfer',title:'QA transfer',body:'QA',dedupeKey:'qa-inbox-transfer',sendPush:false}]);
  await pg.query(`INSERT INTO himoto.management_mobile_notifications (user_id,kind,category,title,body,dedupe_key)
    VALUES (7,'due','contract','QA obsolete summary','QA','qa-legacy-due')`);
  const inboxBefore=await inboxApi.readMobileInbox(manager,new URLSearchParams());
  assert(dto.isMobileInboxPage(inboxBefore));assert(inboxBefore.items.length>0);assert.equal(inboxBefore.unreadCount,1);
  assert(inboxBefore.items.every(i=>i.kind!=='due'&&i.kind!=='gps_alert'));
  const firstItemId=inboxBefore.items[0].id;
  const afterOne=await inboxApi.markMobileNotificationsRead(manager,{ids:[firstItemId]});
  assert.equal(afterOne.unreadCount,inboxBefore.unreadCount-1);
  const afterAll=await inboxApi.markMobileNotificationsRead(manager,{all:true});
  assert.equal(afterAll.unreadCount,0);

  // Preferences & category mute check (disable prior user-7 test devices so only prefSid is active)
  await pg.query('UPDATE himoto.management_mobile_push_devices SET enabled=false WHERE user_id=7');
  const prefSid=randomUUID();
  await pg.query("INSERT INTO himoto.management_mobile_sessions VALUES($1,7,0,$2,now()+interval '1 day',NULL)",[prefSid,'f'.repeat(64)]);
  await push.registerMobilePush(req('synthetic-pref-device-12345'),7,prefSid);
  const prefStatus=await inboxApi.updateMobilePushPreferences(prefSid,{hideLockscreenDetail:true,mutedCategories:['shift']});
  assert.equal(prefStatus.preferences.hideLockscreenDetail,true);assert.deepEqual(prefStatus.preferences.mutedCategories,['shift']);
  const sendsBeforeMute=sends;
  const mutedRes=await inboxApi.createAndDispatchNotifications([{userId:7,kind:'shift_schedule',category:'shift',title:'Lịch làm mới',body:'Ca sáng 08:00-17:00',dedupeKey:'qa-muted-shift-1',targetScreen:'shift_registration'}]);
  assert.equal(mutedRes.created,1);assert.equal(mutedRes.pushed,0);assert.equal(sends,sendsBeforeMute);
  await inboxApi.updateMobilePushPreferences(prefSid,{hideLockscreenDetail:false,mutedCategories:[]});

  // Shift reminders (07:05 daily, 07:30 pre-shift, 17:50 clock-out, Thu 18:15 next-week)
  await pg.exec(`ALTER TABLE himoto.staff_profiles ADD COLUMN IF NOT EXISTS user_id bigint;
    ALTER TABLE himoto.staff_profiles ADD COLUMN IF NOT EXISTS status text DEFAULT 'active';
    INSERT INTO himoto.staff_profiles(id,store_id,user_id,status) VALUES(701,23,7,'active') ON CONFLICT (id) DO UPDATE SET user_id=7,status='active';
    CREATE TABLE IF NOT EXISTS himoto.staff_shift_registrations(staff_id bigint,store_id bigint,work_date date,shift_code text);
    INSERT INTO himoto.staff_shift_registrations VALUES(701,23,'2026-12-10','S');`);
  // 2026-12-10 is a Thursday!
  const dailyRes=await eventsApi.dispatchShiftReminders({nowMs:Date.parse('2026-12-10T07:05:00+07:00'),force:true});
  assert.equal(dailyRes.created,1);assert.equal(dailyRes.pushed,0);
  const dailyDup=await eventsApi.dispatchShiftReminders({nowMs:Date.parse('2026-12-10T07:10:00+07:00'),force:true});
  assert.equal(dailyDup.created,0);
  const preRes=await eventsApi.dispatchShiftReminders({nowMs:Date.parse('2026-12-10T07:30:00+07:00'),force:true});
  assert.equal(preRes.created,1);assert.equal(preRes.pushed,1);
  assert.equal(lastSentMsg.android.ttl,'1800s');
  assert.equal((await eventsApi.dispatchShiftReminders({nowMs:Date.parse('2026-12-10T07:34:00+07:00'),force:true})).created,0);
  // Insert open attendance for 2026-12-10 and test 17:50 (50m after 17:00 end) clock-out reminder + 18:15 Thu reg-window reminder
  await pg.query("INSERT INTO himoto.management_staff_attendance(id,actor_id,staff_id,staff_name,store_id,clock_in_at,clock_out_at) VALUES(509,7,701,'NV QA',23,'2026-12-10T08:01:00+07:00',NULL)");
  const outRes=await eventsApi.dispatchShiftReminders({nowMs:Date.parse('2026-12-10T17:50:00+07:00'),force:true});
  assert.equal(outRes.created,1);assert.equal(outRes.pushed,1);
  const thuRes=await eventsApi.dispatchShiftReminders({nowMs:Date.parse('2026-12-10T18:15:00+07:00'),force:true});
  assert.equal(thuRes.created,1);assert.equal(thuRes.pushed,0);
  const shiftInbox=await inboxApi.readMobileInbox(manager,new URLSearchParams('category=shift'));
  assert(shiftInbox.items.some(i=>i.title.includes('Lịch làm việc hôm nay')));
  assert(shiftInbox.items.some(i=>i.title.includes('Sắp vào ca 08:00')));
  assert(shiftInbox.items.some(i=>i.title.includes('Nhắc chấm công ra ca')));
  assert(shiftInbox.items.some(i=>i.title.includes('Nhắc đăng ký ca tuần')));
  await pg.exec(`CREATE TABLE himoto.management_shift_reports(store_id bigint,report_date date,status text,payload jsonb,id bigserial,updated_at timestamptz DEFAULT now());
    INSERT INTO himoto.staff_shift_registrations VALUES(701,23,'2026-12-14','S'),(701,23,'2026-12-15','S');
    INSERT INTO himoto.management_staff_attendance(id,actor_id,staff_id,staff_name,store_id,clock_in_at,clock_out_at)
    VALUES(510,7,701,'NV QA',23,'2026-12-14T08:01:00+07:00','2026-12-14T17:01:00+07:00'),
          (511,7,701,'NV QA',23,'2026-12-15T08:01:00+07:00','2026-12-15T17:01:00+07:00');
    INSERT INTO himoto.management_shift_reports(store_id,report_date,status,payload) VALUES
      (23,'2026-12-14','submitted','{"report_type":"mid_shift"}'),
      (23,'2026-12-14','draft','{"report_type":"end_shift"}'),
      (23,'2026-12-15','submitted','{}');`);
  assert.equal((await eventsApi.dispatchShiftReminders({nowMs:Date.parse('2026-12-14T17:50:00+07:00'),force:true})).created,1);
  assert.equal((await eventsApi.dispatchShiftReminders({nowMs:Date.parse('2026-12-15T17:50:00+07:00'),force:true})).created,0);
  // Verify legacy group snapshot rows (GPS/approval spam) are hidden from inbox & unread count
  await pg.query(`INSERT INTO himoto.management_mobile_notifications (user_id,kind,category,title,body,dedupe_key)
    VALUES (7,'approval','contract','3 hợp đồng thuê sở hữu chờ duyệt','QA','group:approval:abc123'),
           (7,'gps_alert','gps','Cảnh báo lệch GPS (36 mục)','QA','group:gps_alert:def456')`);
  const inboxAfterSpam=await inboxApi.readMobileInbox(admin,new URLSearchParams());
  assert(!inboxAfterSpam.items.some(i=>i.title.includes('3 hợp đồng')||i.title.includes('Cảnh báo lệch GPS')));
  checks.push('Read/unread hides old group/GPS snapshots and uses real management_account_access schema; shift reminders fire daily, pre-shift, clock-out and Thu reg window without duplicating');

  const {workAsyncStorage}=require('next/dist/server/app-render/work-async-storage.external');
  async function runAfter(call) {
    const tasks=[];
    workAsyncStorage.run({afterContext:{after:task=>tasks.push(task)}},call);
    assert.equal(tasks.length,1);
    const pending=tasks[0]();
    assert(pending && typeof pending.then==='function');
    await pending;
  }
  const transferEvent=()=>eventsApi.notifyVehicleTransferCreated({vehicleId:201,eventId:301,toStoreId:23,actorId:8});
  const beforeTransfer=sends;
  await runAfter(transferEvent);await runAfter(transferEvent);
  assert.equal(sends,beforeTransfer+1);
  assert.equal(lastSentMsg.data.kind,'transfer');
  assert.deepEqual(JSON.parse(lastSentMsg.data.targetParams),{id:'201',eventId:'301'});
  await runAfter(()=>eventsApi.notifyVehicleTransferCreated({vehicleId:203,eventId:303,toStoreId:23,actorId:8}));
  assert.equal(sends,beforeTransfer+1);

  await pg.query("UPDATE himoto.orders SET draft_payload='{}' WHERE id=101");
  const approvalEvent=()=>eventsApi.notifyOwnershipApprovalNeededIfPending({orderId:101,actorId:8});
  await runAfter(approvalEvent);await runAfter(approvalEvent);
  assert.equal(sends,beforeTransfer+2);assert.equal(lastSentMsg.data.kind,'approval');

  const payment=load(path.join(root,'lib/server/contract-payments'));
  let held=0;
  payment.readPaymentContext=async()=>({ status:'completed',all_returned:true,remaining:0,deposit_held:held,code:'QA101' });
  await pg.exec(`CREATE TABLE himoto.order_vehicle_details (id bigint,order_id bigint,completed_at timestamp,deleted_at timestamp);
    UPDATE himoto.orders SET order_status='completed' WHERE id=101;
    INSERT INTO himoto.order_vehicle_details VALUES (901,101,now(),NULL);`);
  const refundEvent=()=>eventsApi.notifyReturnPendingDepositRefund({orderId:101,itemId:901});
  await runAfter(refundEvent);assert.equal(sends,beforeTransfer+2);
  held=500000;
  await runAfter(refundEvent);await runAfter(refundEvent);
  assert.equal(sends,beforeTransfer+3);assert.equal(lastSentMsg.data.kind,'deposit_refund');
  assert.deepEqual(JSON.parse(lastSentMsg.data.targetParams),{id:'101',itemId:'901'});
  checks.push('After-response tasks await provider work. Real pending transfers, approvals and refund balances push once to the scoped recipient with the matching record link.');

  // Client error telemetry & PII redaction
  const rec=await errApi.recordMobileClientError(manager,{platform:'android',appVersion:'1.0.13',screen:'/notifications',source:'error_boundary',message:'Failed Bearer secret123 phone 0912345678 id 001234567890',stack:'Error at line 1'});
  assert.deepEqual(rec,{recorded:true});
  await assert.rejects(()=>errApi.readMobileClientErrors(manager),e=>e.status===403);
  const adminErrors=await errApi.readMobileClientErrors(admin);
  assert.equal(adminErrors.rows.length,1);
  assert(!adminErrors.rows[0].message.includes('secret123'));
  assert(!adminErrors.rows[0].message.includes('0912345678'));
  assert(!adminErrors.rows[0].message.includes('001234567890'));
  assert(adminErrors.rows[0].message.includes('[REDACTED]')&&adminErrors.rows[0].message.includes('[PHONE]')&&adminErrors.rows[0].message.includes('[ID_NUMBER]'));
  checks.push('Client error telemetry records sanitized errors with PII redaction and restricts viewer to Admin only');

  // Exercise real settings persistence, deduplication and transport selection on both platforms.
  const channels = [
    ['shift', 'shift_schedule', 'shift_registration', 'himoto-shift'],
    ['shift', 'shift_reminder', 'attendance', 'himoto-shift'],
    ['contract', 'approval', 'contract', 'himoto-urgent'],
    ['transfer', 'transfer', 'transfer', 'himoto-urgent'],
    ['deposit_refund', 'deposit_refund', 'deposit_refund', 'himoto-urgent'],
  ];
  const transport = global.fetch;
  const apple = [];
  global.fetch = async (url, init) => {
    if (url !== 'https://exp.host/--/api/v2/push/send') return transport(url, init);
    apple.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ data: { status: 'ok', id: 'TEST' } }) };
  };
  sessions.sessionUserById=async id=>id===7?admin:other;
  await pg.query('UPDATE himoto.management_mobile_push_devices SET enabled=false');
  await push.registerMobilePush(req('synthetic-pref-device-12345'),7,prefSid);
  await inboxApi.updateMobilePushPreferences(prefSid,{hideLockscreenDetail:true, mutedCategories:['shift','contract']});
  const activeDevices=async()=> (await pg.query('SELECT count(*)::int n FROM himoto.management_mobile_push_devices WHERE session_id=$1 AND enabled',[prefSid])).rows[0].n;
  assert(fcm.isExpoPushToken('ExponentPushToken[synthetic-device]'));
  assert(fcm.isExpoPushToken('ExpoPushToken[synthetic-device]'));
  for (const platform of ['android','ios']) {
    const device = platform==='ios' ? 'ExpoPushToken[fixture-rotation-123]' : 'synthetic-new-token-rotation-123';
    const rotated=await push.registerMobilePush(req(device),7,prefSid);
    assert.equal(await activeDevices(),1);
    assert.deepEqual(rotated.preferences,{hideLockscreenDetail:true,mutedCategories:['shift','contract']});
    const count=()=>sends+apple.length;
    const latest=()=>platform==='ios' ? apple.at(-1) : { ...lastSentMsg.notification, data:lastSentMsg.data, channelId:lastSentMsg.android.notification.channel_id };
    for (const [category,kind,targetScreen,channel] of channels) {
      for (const [step,muted,privateMode] of [[1,false,false],[2,true,false],[3,false,true]]) {
        const preferences={hideLockscreenDetail:privateMode,mutedCategories:muted?[category]:[]};
        await inboxApi.updateMobilePushPreferences(prefSid,preferences);
        assert.deepEqual((await push.readMobilePushStatus(prefSid)).preferences,preferences);
        const event={userId:7,kind,title:'Private QA title',body:'Private QA body',targetScreen,targetParams:{id:'101'},dedupeKey:['matrix',platform,kind,step].join('-')};
        const prior=count();
        const delivered=await inboxApi.createAndDispatchNotifications([event]);
        assert.deepEqual(delivered,{created:1,pushed:muted?0:1},platform+' '+kind+' step '+step);
        assert.deepEqual(await inboxApi.createAndDispatchNotifications([event]),{created:0,pushed:0});
        assert.equal(count()-prior,muted?0:1);
        if(!muted){
          const received=latest();
          assert.equal(received.channelId,channel);
          assert.equal(received.data.targetScreen,targetScreen);
          assert.equal(received.data.kind,kind);
          assert.equal(received.title.includes('Private QA'),!privateMode);
          assert.equal(received.body.includes('Private QA'),!privateMode);
        }
      }
    }
    for (const muted of [false,true,false]) {
      await inboxApi.updateMobilePushPreferences(prefSid,{hideLockscreenDetail:true,mutedCategories:muted?['gps']:[]});
      // Fresh snapshot per run to model a newly seen admin alert.
      await pg.query("UPDATE himoto.management_mobile_push_devices SET state='{}'::jsonb WHERE session_id=$1 AND enabled",[prefSid]);
      const prior=count();
      await push.dispatchAdminGpsPush();
      await push.dispatchAdminGpsPush();
      assert.equal(count()-prior,muted?0:1,platform+' GPS enabled/disabled');
      if(!muted) {
        assert.equal(latest().channelId,'himoto-urgent');
        assert.equal(latest().data.kind,'gps_alert');
      }
    }
    await inboxApi.updateMobilePushPreferences(prefSid,{hideLockscreenDetail:true,mutedCategories:['shift','contract']});
    await push.disableMobilePush(prefSid);
    const off = await inboxApi.createAndDispatchNotifications([{userId:7,kind:'transfer',title:'QA',body:'QA',dedupeKey:'disabled-'+platform}]);
    assert.deepEqual(off,{created:1,pushed:0});
    assert.equal(await activeDevices(),0);
    checks.push(platform + ': five groups independently on/off/on, private content, route, channel, no duplicates, session token rotation and master off');
  }
  global.fetch=transport;

  // QR SVG generation verified with real jsQR decoder
  const testApkUrl='https://github.com/quantrinhansu123/Himoto/releases/download/android-v1.0.13/Himoto-1.0.13-android-release.apk';
  const qr=generateQrCode(testApkUrl);
  const scale=4,totalPx=qr.viewBoxSize*scale,rgba=new Uint8ClampedArray(totalPx*totalPx*4).fill(255);
  for(let r=0;r<qr.size;r++)for(let c=0;c<qr.size;c++)if(qr.matrix[r*qr.size+c])for(let dy=0;dy<scale;dy++)for(let dx=0;dx<scale;dx++){const idx=((r+qr.quietZone)*scale+dy)*totalPx*4+((c+qr.quietZone)*scale+dx)*4;rgba[idx]=rgba[idx+1]=rgba[idx+2]=0;}
  assert.equal(jsQR(rgba,totalPx,totalPx)?.data,testApkUrl);
  checks.push('Download page inline SVG QR encoder round-trips cleanly through jsQR');

  process.env.HIMOTO_MOBILE_ENABLED='false';assert.equal(fcm.mobilePushConfigured(),false);await push.dispatchMobilePush();
  checks.push('Changing account rebinds one device without keeping the prior session subscription; lost provider responses retain original fingerprints with no blind resend; invalid tokens and disabled mobile gate stop dispatch');
  const argOut=process.argv.indexOf('--output');const report={ok:true,groups:checks,productionWrites:0,externalPushMessages:0};
  if(argOut>=0){const out=path.resolve(process.argv[argOut+1]);assert(out.startsWith(path.resolve('.backups')+path.sep)&&!fs.existsSync(out));fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(report,null,2));}
  console.log(JSON.stringify(report,null,2));
 }finally{delete process.env.HIMOTO_FCM_SERVICE_ACCOUNT_JSON;delete process.env.HIMOTO_MOBILE_PUSH_ENABLED;await pg.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
