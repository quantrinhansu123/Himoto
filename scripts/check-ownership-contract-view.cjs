const assert=require('node:assert/strict'),path=require('node:path');
const {load,root}=require('./lib/load-typescript.cjs');
const {sessionUserById}=load(path.join(root,'lib/server/management-session'));
const {withMobileData,withMobileReadData}=load(path.join(root,'lib/server/mobile-context'));
const {dataAccess}=load(path.join(root,'lib/server/access-context'));
const {canWriteCrossStoreCollectionFollowup}=load(path.join(root,'lib/management/collection-report'));
async function main(){
  for(const role of ['ownership_staff','ownership_manager','branch_staff']){
    const account={id:10,name:'QA',email:'qa',status:'active',role:'staff',role_slug:'',access_role:role,access_enabled:true,access_store_id:23,ownership_store_id:23,store_kind:'lease_to_own',scope_all:false,permissions:['contracts.read','contracts.draft'],staff_positions:[]};
    const user=await sessionUserById(10,0,{query:async()=>({rows:[account]})});
    const allowed=role!=='branch_staff';assert.equal(!!user.scope_all_contracts_read,allowed);
    assert.equal(canWriteCrossStoreCollectionFollowup(user),false);
    const read=await withMobileReadData(user,'',async()=>dataAccess.getStore(),undefined,true);
    assert.equal(read.scope_all,allowed);assert.equal(!!read.cross_store_read,allowed);
    const write=await withMobileData(user,'',async()=>dataAccess.getStore());assert.equal(write.scope_all,false);
  }
  console.log('Ownership contract read scopes and write isolation verified.');
}
main().catch(e=>{console.error(e);process.exitCode=1});
