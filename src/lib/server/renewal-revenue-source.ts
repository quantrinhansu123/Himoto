import 'server-only';
import type { PoolClient } from 'pg';
import { staffCustomerSourceLabel } from '@/lib/management/staff-positions';
import { STORE_RENEWAL_SOURCE, type RenewalRevenueSource } from '@/lib/management/contract-renewals';

type Database = Pick<PoolClient, 'query'>;
type Attribution = { TLS?: { staff_id?: number; name?:string }; NVKD?: { staff_id?: number; name?:string } };
type SourceOrder = { store_id: number; customer_source?: string; draft_payload?: { management_composer?: {
  profile?: { customer_source?: string; staff_id?: string; tls_staff_id?: string; sales_staff_id?: string };
  draft?: { customer_source?: string; staff_id?: string; tls_staff_id?: string; sales_staff_id?: string };
  profile_attribution?: Attribution;
  sales_attribution?: Attribution;
} } };
const normalize = (value: string) => value.normalize('NFC').trim().replace(/\s+/g,' ').toLocaleLowerCase('vi');

export async function renewalRevenueSources(db: Database, order: SourceOrder, includeOptions = false) {
  const { profile, draft, profile_attribution, sales_attribution } = order.draft_payload?.management_composer ?? {};
  const source = [order.customer_source,profile?.customer_source,draft?.customer_source].filter(value=>typeof value==='string').map(value=>normalize(value!)).find(Boolean) ?? '';
  const tls = ['tls','telesale','telesales'].includes(source);
  const attribution = (profile_attribution ?? sales_attribution)?.[tls?'TLS':'NVKD'];
  const tlsId = Number(profile?.tls_staff_id || draft?.tls_staff_id || (tls ? attribution?.staff_id : 0)) || 0;
  const verifiedId = Number(attribution?.staff_id) || 0;
  const recordedIds = [profile?.staff_id, draft?.staff_id, profile?.sales_staff_id, draft?.sales_staff_id, tlsId, verifiedId]
    .map(Number).filter(id => Number.isSafeInteger(id) && id > 0);
  if (!includeOptions && ((!source&&!verifiedId) || source === 'cửa hàng')) return { selected:STORE_RENEWAL_SOURCE, options:[STORE_RENEWAL_SOURCE] };
  const { rows } = await db.query(`SELECT id,full_name,staff_code,position FROM himoto.staff_profiles
    WHERE (store_id=$1 OR id=ANY($2::bigint[])) AND status::text IN ('active','1') AND NULLIF(btrim(full_name),'') IS NOT NULL
    ORDER BY full_name,id`, [order.store_id,recordedIds]);
  const staff = rows.map(row=>({ id:Number(row.id), name:String(row.full_name), code:String(row.staff_code||''), label:staffCustomerSourceLabel(row.full_name,row.position) }));
  const matching = tls ? staff.filter(person=>person.id===tlsId)
    : staff.filter(person=>normalize(person.name)===source || normalize(person.label)===source ||
      person.id===verifiedId&&(!source||typeof attribution?.name==='string'&&normalize(attribution.name)===source));
  const preferred = matching.filter(person=>recordedIds.includes(person.id));
  const selected: RenewalRevenueSource = matching.length===1 ? matching[0] : preferred.length===1 ? preferred[0] : STORE_RENEWAL_SOURCE;
  return { selected:{id:selected.id,name:selected.name}, options:[STORE_RENEWAL_SOURCE,...staff] };
}
