import "server-only";
import type { PoolClient } from "pg";
import type { NextRequest } from "next/server";
import type { SessionUser } from "./management-session";
import { hasPermission, isAdminAccount } from "@/lib/management/permissions";
import { scheduleAdminGpsPush } from "./gps-audit";
import { canMobileCrossStoreRead,withMobileData,withMobileReadData } from "./mobile-context";
import { himotoPool } from "./himoto-database";
import { MobileError } from "./mobile-session";
import { listShiftReports,saveShiftReport } from "./shift-report-domain";
import { readShiftAuditSnapshot,saveShiftAudit } from "./shift-audit-domain";
import { ShiftRequestError } from "./shift-report-requests";
import { readShiftTelegram,retryShiftTelegram } from "./shift-telegram-domain";
import { queueShiftReopen,readShiftReopen } from "./shift-report-reopen";
import { ShiftAutofillError,parseShiftAutofill,readShiftAutofill } from "./shift-autofill";
import { idempotentMobileWrite,mobileBody,mobileRequestKey } from "./mobile-writes";
import { parseShiftInput,type ShiftReport,type MobileShiftSave,type MobileAuditSave,type MobileShiftResult } from "../../../shared/mobile-shift-reports";
import {SHIFT_STOCK_FORMAT_HEADER, SHIFT_STOCK_PLATE_FORMAT} from "../../../shared/shift-stock-check";

export function mobileShiftPhotoView(row:ShiftReport,headers:Headers):ShiftReport {
  // Older installed versions can still open the report and see its saved count.
  if (headers.get(SHIFT_STOCK_FORMAT_HEADER)===SHIFT_STOCK_PLATE_FORMAT ||
      !row.stock_captures?.some(capture=>capture.vehicle_photo_id===null)) return row;
  const compatible={...row};
  delete compatible.stock_captures;
  return compatible;
}

function permission(user:SessionUser,action:"read"|"write"|"audit"="read") {
  if(!hasPermission(user,"contracts.read")||action==="write"&&!hasPermission(user,"contracts.draft")&&!hasPermission(user,"finance.write")||action==="audit"&&!hasPermission(user,"shift.review"))throw new MobileError("Tài khoản không có quyền thực hiện báo cáo ca.",403,"FORBIDDEN");
}
export function mobileShiftId(id:string){if(!/^[1-9]\d{0,14}$/.test(id))throw new MobileError("Mã báo cáo không hợp lệ.");return Number(id);}
function fields(raw:URLSearchParams,keys:string[]){for(const[k]of raw)if(!keys.includes(k)||raw.getAll(k).length!==1)throw new MobileError("Bộ lọc báo cáo ca không hợp lệ.");}
async function transaction<T>(user:SessionUser,read:boolean,run:(client:PoolClient)=>Promise<T>,crossStore=false) {
  permission(user);const scope=read&&crossStore?withMobileReadData:withMobileData;return scope(user,"",async()=>{const client=await himotoPool.connect();try{
    await client.query(read?"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY":"BEGIN");await client.query("SET LOCAL lock_timeout='5s'");const result=await run(client);await client.query("COMMIT");return result;
  }catch(error){await client.query("ROLLBACK").catch(()=>{});if(error instanceof ShiftRequestError)throw new MobileError(error.message,error.status,error.code);if(error instanceof ShiftAutofillError)throw new MobileError(error.message,error.status);if((error as {code?:string}).code==='23505')throw new MobileError("PGD đã có báo cáo cùng loại trong ngày này.",409,"SHIFT_REPORT_EXISTS");throw error;}finally{client.release();}});
}
function report(row:ShiftReport):ShiftReport {return {...row,updated_at:new Date(row.updated_at).toISOString(),media:row.media?.map(m=>({...m,url:`/api/mobile/v1/shift-reports/${row.id}/media/${m.id}`}))};}
async function current(client:PoolClient,id:number,isAdmin=false) {const row=(await listShiftReports(client,null,null,id,false,null,isAdmin))[0];if(!row)throw new MobileError("Báo cáo không tồn tại hoặc ngoài phạm vi truy cập.",404,"NOT_FOUND");return report(row);}
export function readMobileShiftOptions(user:SessionUser){return transaction(user,true,async client=>({canWrite:hasPermission(user,"contracts.draft")||hasPermission(user,"finance.write"),canReview:hasPermission(user,"shift.review"),stores:(await client.query("SELECT id,store_name,kind FROM himoto.stores ORDER BY store_name,id")).rows.map(s=>({id:Number(s.id),name:String(s.store_name||""),kind:String(s.kind||"")}))}),true);}
export function readMobileShifts(user:SessionUser,params:URLSearchParams){fields(params,["store_id","date","all","report_type"]);if(params.has('all')&&params.get('all')!=='1')throw new MobileError('Bộ lọc báo cáo ca không hợp lệ.');const admin=isAdminAccount(user);return transaction(user,true,async client=>({rows:(await listShiftReports(client,params.get("store_id"),params.get("date"),undefined,params.get('all')==='1',params.get("report_type"),admin)).map(report)}),true);}
export function readMobileShift(user:SessionUser,rawId:string){const id=mobileShiftId(rawId);const admin=isAdminAccount(user);return transaction(user,true,client=>current(client,id,admin),true);}
export function readMobileShiftAutofill(user:SessionUser,params:URLSearchParams){fields(params,["store_id","date","section"]);const input=parseShiftAutofill(params);if(!canMobileCrossStoreRead(user)&&input.store_id!==user.store_id)throw new MobileError("PGD ngoài phạm vi được phân công.",403,"FORBIDDEN");return transaction(user,true,client=>readShiftAutofill(client,input),true);}
export async function saveMobileShift(user:SessionUser,request:NextRequest){
  permission(user,"write");const key=mobileRequestKey(request.headers.get("Idempotency-Key")),body=await mobileBody(request,65536);
  if(Object.keys(body).some(k=>!["payload","id","revision","status"].includes(k)))throw new MobileError("Thông tin báo cáo không hợp lệ.");
  let input;try{input=parseShiftInput(body.payload);}catch(error){throw new MobileError((error as Error).message);}
  const raw={...body,payload:input} as unknown as MobileShiftSave;const operation=raw.id==null?"shift.create":`shift.update:${mobileShiftId(String(raw.id))}`;
  const receipt=await transaction(user,false,client=>idempotentMobileWrite(client,user.id,key,operation,raw,async()=>{const saved=await saveShiftReport(client,{...user,store_id:user.store_id??null,scope_all:user.scope_all===true},raw,key);return{id:Number(saved.id),revision:String(saved.revision)};}));
  if (raw.status === "submitted" && !receipt.replayed) scheduleAdminGpsPush();
  return {key,operation,receipt,deliveryKey:raw.status==="submitted"?`shift:${receipt.id}`:null};
}
export function readMobileShiftSnapshot(user:SessionUser,id:string){mobileShiftId(id);return transaction(user,true,client=>readShiftAuditSnapshot(client,id),true);}
export function readMobileShiftTelegram(user:SessionUser,id:string,stage='pgd'){
  mobileShiftId(id);
  return transaction(user,true,async client=>{
    const delivery=await readShiftTelegram(client,id,stage);
    if(!delivery)return null;
    const messageId=delivery.message_id===null?null:Number(delivery.message_id);
    return {...delivery,message_id:Number.isSafeInteger(messageId)?messageId:null};
  });
}
export function readMobileShiftReopen(user:SessionUser,rawId:string){
  const id=mobileShiftId(rawId);
  return transaction(user,true,client=>readShiftReopen(client,{
    ...user,store_id:user.store_id??null,scope_all:canMobileCrossStoreRead(user),
    cross_store_read:user.scope_all!==true&&user.scope_all_read===true,
  },id),true);
}
export function queueMobileShiftReopen(user:SessionUser,id:number,body:unknown){
  permission(user,"write");
  return transaction(user,false,client=>queueShiftReopen(client,{
    ...user,store_id:user.store_id??null,scope_all:user.scope_all===true,
  },id,body));
}
export function retryMobileShiftTelegram(user:SessionUser,id:string,stage='pgd',confirmUnknown=false,resend=false){permission(user,stage==='audit'?'audit':'write');mobileShiftId(id);return transaction(user,false,client=>retryShiftTelegram(client,id,stage,confirmUnknown,resend));}
export async function saveMobileShiftAudit(user:SessionUser,id:string,request:NextRequest){
  permission(user,"audit");mobileShiftId(id);const key=mobileRequestKey(request.headers.get("Idempotency-Key")),raw=await mobileBody(request,131072);
  if(Object.keys(raw).some(k=>!["input","revision","report_revision","status","fingerprint"].includes(k)))throw new MobileError("Thông tin đối soát không hợp lệ.");
  return transaction(user,false,client=>idempotentMobileWrite(client,user.id,key,`shift.audit:${id}`,raw,async()=>{const saved=await saveShiftAudit(client,{...user,store_id:user.store_id??null,scope_all:user.scope_all===true},id,raw as unknown as MobileAuditSave,key);return{id:Number(saved.id),revision:String(saved.revision)};}));
}
export function readMobileShiftResult(user:SessionUser,key:string):Promise<MobileShiftResult>{mobileRequestKey(key);const admin=isAdminAccount(user);return transaction(user,true,async client=>{const row=(await client.query("SELECT operation,resource_id,resource_revision FROM himoto.management_mobile_requests WHERE user_id=$1 AND request_id=$2 AND operation ~ '^shift[.](create|(update|audit|media):[1-9][0-9]*)$'",[user.id,key])).rows[0];if(!row?.resource_id)throw new MobileError("Chưa có xác nhận báo cáo ca. Giữ mã để đối chiếu.",404,"NOT_FOUND");return {key,operation:String(row.operation),receipt:{id:Number(row.resource_id),revision:String(row.resource_revision)},current:await current(client,Number(row.resource_id),admin)};});}
