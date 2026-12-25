import 'server-only';
import type {PoolClient} from 'pg';
import {parseCustomerRelatives} from '@/lib/management/customer-relatives';
import {hasPermission} from '@/lib/management/permissions';
import {dataAccess} from './access-context';

type DB=Pick<PoolClient,'query'>;
const normalized=(field:string)=>`NULLIF(upper(regexp_replace(${field},'[[:space:]]','','g')),'')`;
// A phone number or a name alone cannot establish an identity across contracts.
export const matchingCustomer=`o.customer_id=c.id AND o.deleted_at IS NULL AND o.order_status<>'cancelled'
  AND ${normalized('o.customer_idnumber')}=${normalized('c.id_card')}`;
const hasRelatives=(field:string)=>`EXISTS(SELECT 1 FROM jsonb_array_elements(
  CASE WHEN jsonb_typeof(${field})='array' THEN ${field} ELSE '[]'::jsonb END) r
  WHERE btrim(COALESCE(r->>'name',''))<>'' OR btrim(COALESCE(r->>'phone',''))<>'')`;

// This second read must use the caller's scoped connection, even when the initial
// exact phone/identity lookup was allowed across branches.
export async function fillSavedRelatives(db:DB,rows:Record<string,unknown>[]) {
  const ids=rows.filter(r=>!Array.isArray(r.relatives)||!r.relatives.some(v=>v?.name||v?.phone)).map(r=>Number(r.id));
  if(!ids.length)return;
  const saved=await db.query(`SELECT DISTINCT ON(c.id) c.id,s.relatives
    FROM himoto.customers c JOIN himoto.orders o ON ${matchingCustomer}
    CROSS JOIN LATERAL (VALUES
      (1,(o.draft_payload#>'{management_composer,profile,relatives}')::jsonb),
      (2,(o.draft_payload#>'{management_composer,draft,relatives}')::jsonb)
    ) s(priority,relatives)
    WHERE c.id=ANY($1::bigint[]) AND ${hasRelatives('s.relatives')}
      AND (c.updated_at IS NULL OR c.updated_at<=o.updated_at)
    ORDER BY c.id,o.updated_at DESC NULLS LAST,o.id DESC,s.priority`,[ids]);
  const matches=new Map(saved.rows.map(row=>[Number(row.id),row.relatives]));
  for(const row of rows){
    const relatives=matches.get(Number(row.id));
    if(relatives)row.relatives=relatives;
  }
}

// Supplement missing contacts only. A blank draft or a stale contract must
// never remove or replace contacts maintained directly on the customer.
export async function rememberRelatives(db:DB,orderId:number,relatives:unknown){
  const actor=dataAccess.getStore();
  if(!actor||!hasPermission(actor,'customers.write'))return;
  let contacts;
  try{contacts=parseCustomerRelatives(relatives);}catch{return;} // incomplete draft
  if(!contacts.length)return;
  await db.query(`UPDATE himoto.customers c SET relatives=$2::jsonb,updated_at=now()
    FROM himoto.orders o WHERE o.id=$1 AND ${matchingCustomer}
    AND ($3::boolean OR c.store_id=$4) AND NOT ${hasRelatives('c.relatives')}`,
    [orderId,JSON.stringify(contacts),actor.scope_all||actor.access_role==='admin',actor.store_id]);
}

// Uploaded contract documents remain attached to that contract. Fill empty
// customer slots with the same private storage references, never public URLs.
export async function rememberDocument(db:DB,orderId:number,slot:string) {
  if(!/^(customer-id-front|customer-id-back|customer-driver-license|driver-license)(-extra-[1-9]\d{0,14})?$/.test(slot))return;
  const actor=dataAccess.getStore();
  if(!actor||!hasPermission(actor,'customers.write'))return;
  const key=slot.replace(/^customer-/,'').replace(/^(id-front|id-back|driver-license)/,s=>s.replace('-','_'));
  await db.query(`INSERT INTO himoto.management_record_photos(entity_type,entity_id,slot,mime_type,data,updated_by,cloudinary_public_id,cloudinary_cloud_name,cloudinary_version,object_bucket,object_key,object_etag,storage_sha256,storage_bytes)
    SELECT 'customers',c.id,$3,p.mime_type,p.data,p.updated_by,p.cloudinary_public_id,p.cloudinary_cloud_name,p.cloudinary_version,p.object_bucket,p.object_key,p.object_etag,p.storage_sha256,p.storage_bytes
    FROM himoto.orders o JOIN himoto.customers c ON ${matchingCustomer}
    JOIN himoto.management_record_photos p ON p.entity_type='contracts' AND p.entity_id=o.id AND p.slot=$2
    WHERE o.id=$1 AND ($4::boolean OR c.store_id=$5) AND p.mime_type LIKE 'image/%'
    ON CONFLICT(entity_type,entity_id,slot) DO NOTHING`,[orderId,slot,key,actor.scope_all||actor.access_role==='admin',actor.store_id]);
}
