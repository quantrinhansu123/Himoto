import "server-only";
import type { PoolClient } from "pg";
import type { NextRequest } from "next/server";
import type { SessionUser } from "./management-session";
import { hasPermission } from "@/lib/management/permissions";
import { isOwnershipStore } from "@/lib/management/contract-billing";
import { batteryPrefillFromVehicleContract } from "@/lib/management/battery-from-contract";
import { BatteryContractError,listBatteryContracts,countBatteryContracts,readBatteryContract,saveBatteryContract,deleteBatteryContract } from "./battery-contracts";
import { readBatteryWorkflow,applyBatteryAction } from "./battery-workflow";
import { withMobileData, withMobileReadData } from "./mobile-context";
import { himotoPool,ownerDatabase } from "./himoto-database";
import { BatteryTelegramError,readBatteryTelegram,saveBatteryTelegram } from "./battery-telegram";
import { MobileError } from "./mobile-session";
import { mobileBody,mobileRequestKey,idempotentMobileWrite } from "./mobile-writes";
import { mapApiRow } from "@/lib/management/repository";
import { CONTRACT_LIST_SQL } from './contract-drafts';
import { contractVehicleDetailsSql } from './contract-vehicle-reads';
import { batteryMatchesSearch,type MobileBatteryPage,type MobileBatteryResult } from "../../../shared/mobile-battery";
export function readMobileBatteryStaff(user:SessionUser){permission(user,'write');return transaction(user,true,async client=>({rows:(await client.query("SELECT id,full_name FROM himoto.staff_profiles WHERE status::text='active' ORDER BY id DESC")).rows.map(r=>({id:Number(r.id),name:String(r.full_name||'')}))}));}
function permission(user:SessionUser,action:"read"|"write"|"renew"|"return"="read"){const grant=action==="write"?"contracts.draft":action==="renew"?"contracts.renew":"contracts.return";if(!hasPermission(user,"contracts.read")||action!=="read"&&!hasPermission(user,grant))throw new MobileError("Tài khoản không có quyền thực hiện hợp đồng pin / sạc.",403,"FORBIDDEN");}
export function mobileBatteryId(id:string){if(!/^[1-9]\d{0,14}$/.test(id))throw new MobileError("Mã hợp đồng pin không hợp lệ.");return Number(id);}
async function transaction<T>(user:SessionUser,readonly:boolean,run:(client:PoolClient)=>Promise<T>,pool=himotoPool,crossStore=false){permission(user);const scope=readonly&&crossStore?withMobileReadData:withMobileData;return scope(user,"",async()=>{const client=await pool.connect();try{await client.query(readonly?"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY":"BEGIN");const value=await run(client);await client.query("COMMIT");return value;}catch(error){await client.query("ROLLBACK").catch(()=>{});if(error instanceof BatteryContractError||error instanceof BatteryTelegramError)throw new MobileError(error.message,error.status);throw error;}finally{client.release();}});}
export function mobileBatteryTelegram(user:SessionUser,id:string,key:string,write=false,confirmUnknown=false){const index=mobileBatteryId(id);if(key!=='rental')mobileRequestKey(key);return transaction(user,!write,async client=>write?await saveBatteryTelegram(client,index,key,user,{confirmUnknown}):(await readBatteryTelegram(client,index,key,user)).state,ownerDatabase);}
export function readMobileBatteryOptions(user:SessionUser){return transaction(user,true,async client=>{const stores=(await client.query("SELECT id,store_name,status,store_address FROM himoto.stores ORDER BY store_name,id")).rows.map(s=>({id:Number(s.id),name:String(s.store_name||""),status:String(s.status||""),address:String(s.store_address||"")}));const accounts=(await client.query(`SELECT id,'cash' AS kind,store_id,'' AS owner_type,status,COALESCE(NULLIF(name,''),'Két tiền mặt') AS label FROM himoto.cash WHERE lower(status)='active'
  UNION ALL SELECT id,'bank' AS kind,store_id,owner_type,status,concat_ws(' · ',bank_name,owner_name,account_number) AS label FROM himoto.banks WHERE lower(status)='active' ORDER BY kind,id`)).rows.map(a=>({...a,id:Number(a.id),store_id:Number(a.store_id)}));return{stores,accounts,defaultStoreId:user.scope_all?stores.find(s=>isOwnershipStore(s.name))?.id??null:user.store_id??null};});}
function readMobileBatteryData(user:SessionUser,raw:URLSearchParams){for(const[k]of raw)if(!['store_id','vehicle_contract_id','search','status','page'].includes(k)||raw.getAll(k).length!==1)throw new MobileError("Bộ lọc pin / sạc không hợp lệ.");const store=raw.get('store_id'),source=raw.get('vehicle_contract_id'),search=raw.get('search')||'',status=raw.get('status')||'',page=Number(raw.get('page')||1);if(store&&!/^[1-9]\d{0,14}$/.test(store)||source&&!/^[1-9]\d{0,14}$/.test(source)||search.length>200||!['','renting','returned','cancelled'].includes(status)||!Number.isSafeInteger(page)||page<1)throw new MobileError("Bộ lọc pin / sạc không hợp lệ.");return transaction(user,true,async client=>{const all=await listBatteryContracts(client,store?Number(store):undefined,source?Number(source):undefined),rows=all.filter(r=>(!status||r.status===status)&&batteryMatchesSearch(r,search)),scopeCount=all.length<5000?all.length:await countBatteryContracts(client,store?Number(store):undefined,source?Number(source):undefined);return{rows,scopeCount,statusCounts:['renting','returned','cancelled'].map(status=>({status,count:all.filter(r=>r.status===status).length}))};},himotoPool,true);}
export async function readMobileBatteryPage(user:SessionUser,raw:URLSearchParams):Promise<MobileBatteryPage>{
  const data=await readMobileBatteryData(user,raw),pages=Math.max(1,Math.ceil(data.rows.length/20)),page=Math.min(Number(raw.get('page')||1),pages);
  return {...data,total:data.rows.length,page,pages,rows:data.rows.slice((page-1)*20,page*20)};
}
export async function readMobileBatteryExportRows(user:SessionUser,raw:URLSearchParams){return (await readMobileBatteryData(user,raw)).rows;}

export function readMobileBattery(user:SessionUser,id:string){const index=mobileBatteryId(id);return transaction(user,true,client=>readBatteryWorkflow(client,index),himotoPool,true);}
export function readMobileBatteryPrefill(user: SessionUser, rawId: string) {
  permission(user, "write");
  const id = mobileBatteryId(rawId);
  return transaction(user, true, async client => {
    const raw = (await client.query(contractVehicleDetailsSql(
      `${CONTRACT_LIST_SQL} AND o.id=$1`, "ARRAY[$1::bigint]",
    ), [id])).rows[0];
    if (!raw || ['draft', 'cancelled'].includes(String(raw.status))) {
      throw new MobileError("Chỉ lập pin / sạc từ hợp đồng xe đã phát hành và chưa hủy.", 409);
    }
    const row = mapApiRow("contracts", raw);
    const customers = row.customer_id ? (await client.query(`SELECT id,name,phone,address,id_card,
      id_card_issued_on::text AS id_card_issued_on,id_card_issued_by FROM himoto.customers WHERE id=$1`,
      [Number(row.customer_id)])).rows.map(customer => mapApiRow("customers", customer)) : [];
    return {
      sourceId: id,
      sourceCode: row.code,
      values: batteryPrefillFromVehicleContract({ stores: [], staff: [], vehicles: [], contracts: [], customers }, row),
    };
  });
}
export async function saveMobileBattery(user:SessionUser,rawId:string|null,request:NextRequest){permission(user,"write");const key=mobileRequestKey(request.headers.get("Idempotency-Key")),id=rawId===null?undefined:mobileBatteryId(rawId),raw=await mobileBody(request,24576);if('request_id'in raw)throw new MobileError("Mã lần lưu chỉ lấy từ header.");const operation=id===undefined?'battery.create':`battery.update:${id}`;return transaction(user,false,client=>idempotentMobileWrite(client,user.id,key,operation,raw,async()=>{const saved=await saveBatteryContract(client,user.id,id===undefined?{...raw,request_id:key}:raw,id);return{id:saved.id,revision:saved.revision};}));}
export async function deleteMobileBattery(user:SessionUser,rawId:string,request:NextRequest){permission(user,"write");const id=mobileBatteryId(rawId),key=mobileRequestKey(request.headers.get('Idempotency-Key')),raw=await mobileBody(request,1024);if(Object.keys(raw).some(k=>k!=='revision')||typeof raw.revision!=='string')throw new MobileError("Phiên bản hợp đồng pin không hợp lệ.");return transaction(user,false,client=>idempotentMobileWrite(client,user.id,key,`battery.delete:${id}`,raw,async()=>{await deleteBatteryContract(client,id,raw.revision as string,user.id);const row=(await client.query('SELECT xmin::text AS revision FROM himoto.battery_contracts WHERE id=$1',[id])).rows[0];return{id,revision:String(row.revision)};}));}
export async function actionMobileBattery(user:SessionUser,rawId:string,request:NextRequest){const id=mobileBatteryId(rawId),key=mobileRequestKey(request.headers.get('Idempotency-Key')),raw=await mobileBody(request,8192);permission(user,raw.action==='return'?'return':'renew');if('request_id'in raw)throw new MobileError("Mã thao tác pin chỉ lấy từ header.");if(!['renew','collect_renewal','return'].includes(String(raw.action)))throw new MobileError("Thao tác pin không hợp lệ.");return transaction(user,false,client=>idempotentMobileWrite(client,user.id,key,`battery.${raw.action}:${id}`,raw,async()=>{const result=await applyBatteryAction(client,id,user.id,{...raw,request_id:key});return{id,revision:result.contract.revision};}));}
export function readMobileBatteryResult(user:SessionUser,key:string):Promise<MobileBatteryResult>{mobileRequestKey(key);return transaction(user,true,async client=>{const row=(await client.query("SELECT operation,resource_id,resource_revision FROM himoto.management_mobile_requests WHERE user_id=$1 AND request_id=$2 AND operation ~ '^battery[.](create|(update|delete|renew|collect_renewal|return|media):[1-9][0-9]*)$'",[user.id,key])).rows[0];if(!row?.resource_id)throw new MobileError("Chưa có xác nhận hợp đồng pin. Giữ mã để đối chiếu.",404,"NOT_FOUND");const index=Number(row.resource_id),visible=(await client.query('SELECT id,deleted_at FROM himoto.battery_contracts WHERE id=$1',[index])).rows[0];if(!visible)throw new MobileError("Hồ sơ pin đã ra ngoài phạm vi hiện tại.",403,"FORBIDDEN");const deleted=!!visible.deleted_at;return{key,operation:String(row.operation),receipt:{id:index,revision:String(row.resource_revision)},current:deleted?null:await readBatteryContract(client,index),deleted};});}
