require('./lib/offline-tests.cjs');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),ts=require('typescript'),{load,root}=require('./lib/load-typescript.cjs');
const core=load(path.join(root,'lib/management/permissions')),dto=load(path.resolve('shared/mobile-managed-accounts')),{mobileUser}=load(path.join(root,'lib/server/mobile-session'));
let cases=0;
for(const role of Object.keys(core.ACCESS_ROLES))for(const scopeAll of [false,true])for(const store of [null,23,35])for(const id of [145,160,202,203]){
 const raw={id,name:'QA',email:'qa@example.invalid',role:'staff',access_role:role,permissions:[...core.ACCESS_ROLES[role].permissions],scope_all:scopeAll,store_id:store,store_kind:store===35?'lease_to_own':'physical'};
 const canonical=role==='ownership_manager'?{...raw,store_kind:'lease_to_own'}:core.isOwnershipManager(raw)?{...raw,access_role:'ownership_manager'}:raw,projected=mobileUser(canonical);
 for(const name of ['canManageAccounts','isOwnershipManager','canSettleContract','canRecoverAccountPasswords']){assert.equal(dto[name](projected),core[name](canonical),`${role}:${scopeAll}:${store}:${id}:${name}`);assert.equal(dto[name](canonical),core[name](canonical),'Raw domain compatibility '+name);cases++}
}
for(const name of ['canManageAccounts','isOwnershipManager','canSettleContract','canRecoverAccountPasswords']){assert.equal(dto[name](null),false);assert.equal(dto[name](undefined),false)}
assert.equal(dto.canManageAccounts({id:203,name:'QA',email:'qa@example.invalid',role:'branch_staff',permissions:['accounts.manage'],storeId:35,allStores:false}),false);
assert.equal(dto.canManageAccounts({id:203,name:'QA',email:'qa@example.invalid',role:'ownership_manager',permissions:['accounts.manage'],storeId:null,allStores:false}),false);
for(const scoped of [true,false]){
 const user={id:scoped?162:145,name:'QA',email:'qa@example.invalid',role:scoped?'ownership_manager':'admin',permissions:[...core.ACCESS_PERMISSIONS],storeId:scoped?35:null,allStores:!scoped},state=[];let cursor=0,part='scope';
 const react={useEffect(){},useRef:v=>({current:v}),useState(initial){const slot=cursor++;state[slot]=slot===2?part:typeof initial==='function'?initial():initial;return[state[slot],next=>{state[slot]=typeof next==='function'?next(state[slot]):next}]}},mod={exports:{}};
 const deps={react,'react/jsx-runtime':require('../mobile/node_modules/react/jsx-runtime'),'react-native-safe-area-context':{SafeAreaView:'SafeAreaView'},'react-native':{KeyboardAvoidingView:'KeyboardAvoidingView',Platform:{OS:'android'},Pressable:'Pressable',ScrollView:'ScrollView',Text:'Text',View:'View'},'expo-router':{router:{},usePreventRemove:()=>()=>{}},expo:{uuid:{}},'lucide-react-native':{Check:'Check',Square:'Square'},'@/providers/session':{useSession:()=>({api:{},session:{user}})},'@/lib/pending-writes':{pendingWrites:{}},'@/theme':{useTheme:()=>({})},'./keyboard-form-scroll-view':{KeyboardFormScrollView:'KeyboardFormScrollView'},'./collapsible-list':{CollapsibleList:'CollapsibleList'},'./ui':{Button:'Button',Card:'Card',InlineError:'InlineError',SegmentedBar:'SegmentedBar'},'./form-fields':{CheckboxField:'CheckboxField',ChoiceField:'ChoiceField',FormField:'FormField'},'./editor-sheet':{ConfirmEdit:'ConfirmEdit'},'./account-issued-credentials':{AccountIssuedCredentials:'AccountIssuedCredentials'},'../../../shared/mobile-managed-accounts':dto};
 new Function('require','module','exports',ts.transpileModule(fs.readFileSync('mobile/src/components/managed-account-form.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText)(name=>{assert(Object.hasOwn(deps,name),name);return deps[name]},mod,mod.exports);
 const tree=mod.exports.ManagedAccountForm({record:null,storeId:23,options:{stores:[{id:23,name:'Branch',kind:'physical'},{id:35,name:'Ownership',kind:'lease_to_own'}],canRevealPasswords:false}});
 const nodes=t=>!t||typeof t!=='object'?[]:Array.isArray(t)?t.flatMap(nodes):[t,...nodes(t.props?.children)],fields=nodes(tree),roles=fields.find(n=>n.props?.label==='Vai trò tài khoản'),store=fields.find(n=>n.props?.label==='Phạm vi cơ sở tài khoản');
 assert(roles&&store);assert.equal(roles.props.choices.some(c=>c.value==='admin'),!scoped);assert.equal(roles.props.choices.some(c=>c.value==='headquarters_sales'),!scoped);assert.equal(store.props.choices.some(c=>c.value==='all'),!scoped);
 if(scoped){assert.equal(state[0].store_id,35);assert.equal(store.props.disabled,true);assert.deepEqual(store.props.choices.map(c=>c.value),['35']);roles.props.onChange('hr');assert.equal(state[0].store_id,35);assert.equal(state[0].scope_all,false)}
 cursor=0;part='permissions';
 const permissionTree=mod.exports.ManagedAccountForm({record:{...dto.newManagedAccount(scoped?35:23),email:'qa@example.invalid',status:'active',permissions:[]},storeId:23,options:{stores:[],canRevealPasswords:false}});
 const permissionNodes=nodes(permissionTree);
 for(const permission of core.BASE_WORKSPACE_PERMISSIONS){
   const field=permissionNodes.find(n=>n.props?.accessibilityLabel===core.ACCESS_PERMISSION_LABELS[permission]+' (mặc định)');
   assert.deepEqual(field?.props.accessibilityState,{checked:true,disabled:true});
   assert(core.hasPermission({access_role:'branch_staff',permissions:[]},permission));
 }
 const grant=permissionNodes.find(n=>n.props?.accessibilityLabel===core.ACCESS_PERMISSION_LABELS['contracts.draft']);
 assert.deepEqual(grant?.props.accessibilityState,{checked:false,disabled:false});
 const importModule={exports:{}},importDeps={...deps,'@tanstack/react-query':{},'@/lib/pick-workbook':{},'@/lib/contract-import-backup':{},'@/hooks/use-csv-export':{},'@/components/ui':{StateView:'StateView'},'@/components/form-fields':{},'@/components/editor-sheet':{}};
 new Function('require','module','exports',ts.transpileModule(fs.readFileSync('mobile/src/app/import-contracts.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText)(name=>{assert(Object.hasOwn(importDeps,name),name);return importDeps[name]},importModule,importModule.exports);
 assert.equal(importModule.exports.default().type==='StateView',scoped,'Source workbook import follows its admin-only API, separately from scoped account administration');
}
console.log(JSON.stringify({ok:true,cases,formScenarios:2,checks:['Canonical mobile user and server user retain equivalent manager, settlement and individual password recovery rights','Lease managers keep account management in their own scope; a projected grant alone cannot elevate staff','Null/missing store and all-store ownership projections fail closed','Production account form hides global roles/scope for lease managers and keeps their own store on role changes; admin choices remain available'],externalNetwork:false}));
