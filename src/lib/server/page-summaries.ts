import 'server-only';
import type { PoolClient } from 'pg';
import { mapApiRow } from '@/lib/management/repository';
import { summarizeBySalesStaff, summarizeByStore, summarizeSalesKpis } from '@/lib/management/source-sales';
import { depositLateral,rentalPaidSql } from './contract-deposits';
import { VEHICLE_ORDER_SQL } from './contract-classification';
import { rentalSalesValueSql } from './rental-sales-value';
import { PAYMENT_CLOSURE_TOTAL_SQL,BAD_DEBT_CLOSED_AT_SQL,BAD_DEBT_CUTOFF_SQL } from './contract-bad-debt';
import { applyInstallmentBilling } from '@/lib/management/contract-billing';
import { withContractMonitoring } from '@/lib/management/contract-overdue';
import { contractMonitoringSql, mapContractStatistics } from './contract-table-stats';
import { excludeDemoStores, nonDemoStoreAliasSql, nonDemoStoreIdSql } from './demo-store';

export class PageSummaryError extends Error {}
export async function readOperationsSummary(client:Pick<PoolClient,'query'>, explicitStore?: string | null, includeStoreName=false) {
  // Use the list's numeric projection and installment rules. Header deadlines
  // alone omit bad debt and miscount paid or not-yet-due ownership schedules.
  const demoFilter = excludeDemoStores(explicitStore) ? ` AND ${nonDemoStoreAliasSql('s', explicitStore)}` : '';
  const store = explicitStore && explicitStore!=='all' ? explicitStore : null;
  const sql=contractMonitoringSql(demoFilter+(store?' AND o.store_id=$1::bigint':''),false);
  const now=Date.now(),result=await client.query(sql,store?[store]:[]);
  const stores=new Map<number|null,{store_id:number|null;store_name?:string;active:number;overdue:number}>();
  for(const raw of result.rows){
    const row=withContractMonitoring(applyInstallmentBilling(mapContractStatistics(raw),now),now),id=row.store_id==null?null:Number(row.store_id);
    const entry=stores.get(id)??{store_id:id,...(includeStoreName?{store_name:raw.store_name}:{}),active:0,overdue:0};
    if(['renting','overdue','wait_payment'].includes(row.status))entry.active++;
    if(row.status==='overdue'||row.status==='bad_debt'||row.collection_overdue===1)entry.overdue++;
    stores.set(id,entry);
  }
  return {stores:[...stores.values()]};
}
export async function readSalesSummary(client:Pick<PoolClient,'query'>,params:URLSearchParams) {
  const from=params.get('from')||'',to=params.get('to')||'',store=params.get('store')||'all';
  const realDate=(date:string)=>/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date;
  if(!realDate(from)||!realDate(to)||from>to||store!=='all'&&(!/^[1-9]\d*$/.test(store)||!Number.isSafeInteger(Number(store))))throw new PageSummaryError('Kiểm tra khoảng ngày và cơ sở.');
  // Resolve dates and scope first. A summary does not need every customer's
  // documents, vehicle payload, company receipts or representative joins.
  // Drafts never count toward doanh số — even when staff typed a rental total.
  const result=await client.query(`WITH scoped AS MATERIALIZED (
    SELECT o.*,COALESCE(o.rent_at,dates.start_date) AS started_at,COALESCE(o.return_at,dates.end_date) AS ended_at
    FROM himoto.orders o LEFT JOIN LATERAL (
      SELECT min(d.rent_at) AS start_date,max(d.return_at) AS end_date FROM himoto.order_vehicle_details d
      WHERE d.order_id=o.id AND d.deleted_at IS NULL
    ) dates ON o.rent_at IS NULL OR o.return_at IS NULL
    WHERE o.deleted_at IS NULL AND ${VEHICLE_ORDER_SQL}
      AND o.order_status NOT IN ('draft','pending','deposit_contract','cancelled','cancel_pending_settlement')
      AND (COALESCE(o.rent_at,dates.start_date) AT TIME ZONE 'Asia/Ho_Chi_Minh')::date BETWEEN $1::date AND $2::date
      AND (o.rent_at IS NULL OR (o.rent_at>=($1::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
        AND o.rent_at<(($2::date+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')))
      AND ($3::bigint IS NULL OR o.store_id=$3)
      AND ${nonDemoStoreIdSql('o.store_id', store)}
  ) SELECT o.id,o.customer_id,COALESCE(c.name,o.customer_name) AS customer_name,o.store_id,s.store_name,
    CASE WHEN o.order_status='renting' AND o.ended_at<now() THEN 'overdue' ELSE o.order_status END AS status,
    o.started_at AS start_date,
    o.total AS total_amount,
    ${PAYMENT_CLOSURE_TOTAL_SQL} AS payment_closure_total,${BAD_DEBT_CLOSED_AT_SQL} AS bad_debt_closed_at,${BAD_DEBT_CUTOFF_SQL} AS bad_debt_at,
    CASE WHEN (${BAD_DEBT_CLOSED_AT_SQL}) IS NOT NULL THEN jsonb_build_object('management_composer',jsonb_build_object(
      'installment_plan',o.draft_payload #> '{management_composer,installment_plan}')) ELSE '{}'::jsonb END AS draft_payload,
    ${rentalSalesValueSql()} AS rental_sales_amount,
    ${rentalPaidSql()} AS paid_amount,
    CASE WHEN o.first_deposit_amount IS NULL AND o.additional_deposit_amount IS NULL THEN NULL
      ELSE COALESCE(o.first_deposit_amount,0)+COALESCE(o.additional_deposit_amount,0) END AS deposit_amount,
    COALESCE(o.draft_payload #>> '{management_composer,profile,sales_staff_id}',o.draft_payload #>> '{management_composer,draft,sales_staff_id}') AS sales_staff_id,
    COALESCE(o.draft_payload #>> '{management_composer,profile_attribution,NVKD,name}',o.draft_payload #>> '{management_composer,sales_attribution,NVKD,name}') AS sales_staff_name
    FROM scoped o LEFT JOIN himoto.customers c ON c.id=o.customer_id LEFT JOIN himoto.stores s ON s.id=o.store_id
    ${depositLateral()}`,[from,to,store==='all'?null:Number(store)]);
  const staff=await client.query('SELECT id,full_name AS name FROM himoto.staff_profiles');
  const rows=result.rows.map(row=>mapApiRow('contracts',row)).map(row=>row.bad_debt_closed_at?applyInstallmentBilling(row):row);
  return {sources:summarizeBySalesStaff(rows,from,to,store,staff.rows),stores:summarizeByStore(rows,from,to,store),kpis:summarizeSalesKpis(rows,from,to,store)};
}
