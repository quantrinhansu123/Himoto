const assert=require('node:assert/strict'),path=require('node:path');
const {load,root}=require('./load-typescript.cjs');
module.exports=async function checkParity(db,c,schema){
 const normalize=load(path.join(root,'lib/server/gps-providers')).normalizeProtrackDevice;
 const selected=load(path.join(root,'lib/server/selected-vehicle-gps')).readSelectedVehicleGps;
 const {VEHICLE_GPS_JOIN_SQL}=load(path.join(root,'lib/server/vehicle-gps-query'));
 const {evaluateVehicleGpsSnapshot}=load(path.join(root,'lib/server/gps-audit'));
 const {persistGpsObservations}=load(path.join(root,'lib/server/gps-sync'));
 const now=Date.UTC(2026,9,18,14,27),base={imei:'QA',devicename:'QA',hearttime:now,gpstime:now,systime:now,speed:12,validate:true,block:false,icontype:22,accstatus:0};
 const cases=[
  [{},'online'],[{hearttime:now-7*60000,systime:now-7*86400000,gpstime:now-7*86400000},'stopped'],
  [{hearttime:now-1500000},'online'],[{hearttime:now-1500001},'offline'],
  [{systime:now-35000},'online'],[{systime:now-35001},'stopped'],
  [{speed:4},'stopped'],[{speed:4,icontype:33},'online'],[{speed:0},'stopped'],
  [{speed:-9},'warning'],[{speed:-1},'warning'],[{speed:null},'warning'],
  [{hearttime:null},'warning'],[{hearttime:now+60001},'warning'],
  [{systime:now+60001},'warning'],[{systime:null,gpstime:null},'warning'],
  [{validate:false},'warning'],[{block:true},'warning'],
 ];
 for(const [patch,state]of cases)assert.equal(normalize({...base,...patch},now).state,state,JSON.stringify(patch));
 assert.equal(normalize({...base,hearttime:now/1000,systime:now/1000,gpstime:now/1000},now/1000).state,'online');
 assert.equal(normalize({...base,accstatus:undefined},now).ignition,null);assert.equal(normalize(base,now).ignition,false);
 const iop=load(path.join(root,'lib/server/gps-providers')).normalizeIopDevice;
 const iopBase={status:0,speed:42,gpsTime:now-86400000,sysTime:now-1000,heartTime:now,accStatus:false,lat:'21.1',lng:'105.1'};
 for(const [status,state]of [[0,'stopped'],[1,'online'],[10,'offline'],[2,'warning'],[20,'warning'],[30,'warning'],[99,'warning'],[null,'warning']]){
   for(const speed of [null,0,6,42]){
     const row=iop({imei:'QA-IOP',deviceStatusBean:{...iopBase,status,speed}});assert.equal(row.state,state,`IOPGPS status=${status} speed=${speed}`);
     assert.equal(row.ignition,false);assert.equal(row.latitude,21.1);assert.equal(row.reported_at,new Date(now-1000).toISOString());
   }
 }
 const iopSeconds=iop({imei:'QA-IOP',deviceStatusBean:{...iopBase,gpsTime:now/1000,sysTime:now/1000,heartTime:now/1000,accStatus:undefined}});
 assert.equal(iopSeconds.heartbeat_at,new Date(now).toISOString());assert.equal(iopSeconds.recorded_at,new Date(now).toISOString());assert.equal(iopSeconds.ignition,null);
 const label=load(path.join(root,'lib/management/gps')).GPS_STATE_LABELS;assert.equal(label.stopped,'ON · Đang dừng');
 await c.query('SAVEPOINT gps_parity');
 try{
   await c.query(`UPDATE ${schema}.gps_devices SET provider_status='not_visible_in_account',sync_received_at=now(),heartbeat_at=now()+interval '1 day' WHERE vehicle_id=101`);
   const iopAccount='00000000-0000-4000-8000-000000000051',protrackAccount='00000000-0000-4000-8000-000000000052';
   await c.query(`INSERT INTO ${schema}.management_gps_accounts(id,provider,label,username,secret_cipher,last_success_at)
     VALUES($1,'iopgps','QA connected','qa-parity-iop','unused',now()-interval '1 second'),
       ($2,'protrack','QA offline','qa-parity-protrack','unused',now())`,[iopAccount,protrackAccount]);
   await c.query(`INSERT INTO ${schema}.gps_devices(provider,external_device_id,imei,vehicle_id,mapping_status,management_status,provider_status,sync_received_at,heartbeat_at,provider_reported_at,position_recorded_at,last_ignition,source_account_id,last_latitude,last_longitude)
     VALUES('iopgps','qa-parity-device','qa-parity-device',101,'manual','stopped','0',now()-interval '1 second',now()-interval '7 minutes',now()-interval '7 days',now()-interval '7 days',false,$1,21,105),
       ('protrack','qa-parity-offline','qa-parity-offline',101,'auto','offline','offline',now(),now()-interval '30 days',now()-interval '30 days',now()-interval '30 days',false,$2,22,106)`,[iopAccount,protrackAccount]);
   const readList=async()=>(await db.query(`SELECT gps.normalized_status,gps.position_recorded_at,gps.last_ignition FROM himoto.vehicles v ${VEHICLE_GPS_JOIN_SQL} WHERE v.id=101`)).rows[0];
   const readShift=async()=>(await evaluateVehicleGpsSnapshot(db,[{id:101,license:'29B1-123.45',name:'Vehicle QA'}],{latitude:21,longitude:105}))[0];
   let list=await readList(),pick=(await selected(db,[101]))[0];
   assert.equal(list.normalized_status,'stopped');assert.equal(pick.status,'stopped');assert(pick.position_at&&pick.heartbeat_at);assert.equal(list.last_ignition,false);
   const shift=await readShift();assert.equal(shift.status,'stopped');assert.equal(shift.alert,false);assert.equal(shift.recorded_at,pick.position_at);
   await c.query(`UPDATE ${schema}.gps_devices SET management_status='warning',provider_status='invalid_heartbeat' WHERE external_device_id='qa-parity-offline'`);
   assert.equal((await readList()).normalized_status,'stopped');assert.equal((await readShift()).status,'stopped');
   await c.query(`UPDATE ${schema}.management_gps_accounts SET last_success_at=now()-interval '11 minutes' WHERE id=$1`,[iopAccount]);
   assert.equal((await readList()).normalized_status,'warning');assert.equal((await readShift()).status,'warning');
   await c.query(`UPDATE ${schema}.gps_devices SET provider_status='not_visible_in_account' WHERE external_device_id='qa-parity-offline'`);
   await c.query(`UPDATE ${schema}.gps_devices SET sync_received_at=now()-interval '11 minutes' WHERE external_device_id='qa-parity-device'`);
   list=await readList();pick=(await selected(db,[101]))[0];assert.equal(list.normalized_status,'stale');assert.equal(pick.status,'stale');
   const staleShift=await readShift();assert.equal(staleShift.status,'stale');assert.equal(staleShift.alert,true);
   await c.query(`UPDATE ${schema}.management_gps_accounts SET last_success_at=NULL WHERE id=$1`,[iopAccount]);
   await c.query(`UPDATE ${schema}.gps_devices SET sync_received_at=NULL WHERE external_device_id='qa-parity-device'`);
   assert.equal((await readList()).normalized_status,'stale');assert.equal((await selected(db,[101]))[0].status,'stale');
   await c.query(`UPDATE ${schema}.gps_devices SET provider_status='not_visible_in_account' WHERE external_device_id='qa-parity-device'`);
   const unavailableShift=await readShift();assert.equal(unavailableShift.status,'unavailable');assert.equal(unavailableShift.alert,true);
   const observation={external_id:'qa-evidence-only',name:'QA evidence',license:'',state:'stopped',provider_status:'connected',latitude:21,longitude:105,speed:12,ignition:false,heartbeat_at:new Date(now).toISOString(),reported_at:new Date(now-86400000).toISOString(),recorded_at:new Date(now-86400000).toISOString()};
   await persistGpsObservations(db,'protrack',[observation]);
   const evidence=async()=>(await c.query(`SELECT heartbeat_at,provider_reported_at,position_recorded_at,last_ignition,last_latitude,ctid::text AS tuple FROM ${schema}.gps_devices WHERE external_device_id='qa-evidence-only'`)).rows[0];
   const saved=await evidence();assert.equal(saved.last_ignition,false);assert.equal(saved.provider_reported_at.toISOString(),observation.reported_at);
   await persistGpsObservations(db,'protrack',[{...observation,heartbeat_at:new Date(now+5000).toISOString(),latitude:22,longitude:null,recorded_at:new Date(now+5000).toISOString()}]);
   const updated=await evidence();assert.notEqual(updated.tuple,saved.tuple);assert.equal(updated.heartbeat_at.toISOString(),new Date(now+5000).toISOString());assert.equal(updated.position_recorded_at.toISOString(),saved.position_recorded_at.toISOString());assert.equal(Number(updated.last_latitude),21);
 }finally{await c.query('ROLLBACK TO SAVEPOINT gps_parity');await c.query('RELEASE SAVEPOINT gps_parity');}
 return ['IOPGPS native status codes 0=static, 1=moving, 10=offline override stored speed; sleep/unused/expired/missing remain warning; packet/fix/heartbeat and ignition are independent',
 'Protrack status matches its current monitor: 25-minute heartbeat and 35-second motion boundaries, low-speed icon exception, stale stored speed, ignition independence, seconds/milliseconds and invalid timestamps',
 'Vehicle list, contract/return selection and shift audit prefer a fresh connected GPS over a later OFF/warning read, keep evidence from that device, and preserve stale/unavailable fallbacks'];
};
