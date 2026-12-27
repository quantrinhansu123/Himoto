import 'server-only';
import type {ManagementRow} from '@/lib/management/types';
import type {PoolClient} from 'pg';
import {projectManagementTable,type ManagementTableInput} from '@/lib/management/management-table';
import {applyInstallmentBilling} from '@/lib/management/contract-billing';
import {withContractMonitoring} from '@/lib/management/contract-overdue';
import {dateTimeInput} from '@/lib/management/contract-document';
import {PAYMENT_CLOSURE_TOTAL_SQL,BAD_DEBT_CLOSED_AT_SQL,BAD_DEBT_CUTOFF_SQL} from './contract-bad-debt';
import {EFFECTIVE_RENTAL_TYPE_SQL,VEHICLE_ORDER_SQL} from './contract-classification';
import {depositReceiptSql,rentalPaidSql} from './contract-deposits';

/** Counts and balances need dates and numeric fields, not every vehicle,
 * customer document or form field from 26,000 historical contracts. */
export function contractStatisticsSql(scopeClause:string,company:boolean){
 const needsPaid=`(o.order_status IN('renting','overdue','wait_payment','reserved','bad_debt') OR o.draft_payload #> '{management_composer,installment_plan}' IS NOT NULL OR (${BAD_DEBT_CLOSED_AT_SQL}) IS NOT NULL)`;
 return `SELECT o.id,COALESCE(NULLIF(o.contract_number,''),o.draft_reference,'#'||o.id::text) AS code,
   CASE WHEN o.order_status='renting' AND COALESCE(o.return_at,dates.end_date)<now() THEN 'overdue' ELSE o.order_status END AS status,
   o.customer_id,c.status AS customer_status,o.store_id,s.kind AS store_kind,
   ${EFFECTIVE_RENTAL_TYPE_SQL} AS rental_type,
   o.draft_payload #>> '{management_composer,draft,contract_type_id}' AS contract_type_id,
   COALESCE(o.rent_at,dates.start_date) AS start_date,COALESCE(o.return_at,dates.end_date) AS end_date,
   o.contract_signed_on AS signed_on,
   CASE WHEN o.order_status='draft'
     AND o.draft_payload #>> '{management_composer,draft,total_amount}' ~ '^[0-9]{1,13}$'
     THEN o.draft_payload #>> '{management_composer,draft,total_amount}' ELSE o.total END AS total_amount,
   CASE WHEN ${needsPaid} THEN ${rentalPaidSql()} ELSE NULL END AS paid_amount,
   o.draft_payload #> '{management_composer,installment_plan}' AS installment_plan,
   o.draft_payload #>> '{legacy_migration,sourceStoreId}' AS legacy_source_store_id,
   ${BAD_DEBT_CUTOFF_SQL} AS bad_debt_at, ${PAYMENT_CLOSURE_TOTAL_SQL} AS payment_closure_total,${BAD_DEBT_CLOSED_AT_SQL} AS bad_debt_closed_at,
   ${company?'company.payment_count':'0::int'} AS company_payment_count
   FROM himoto.orders o LEFT JOIN himoto.customers c ON c.id=o.customer_id LEFT JOIN himoto.stores s ON s.id=o.store_id
   LEFT JOIN LATERAL (
     SELECT min(d.rent_at) AS start_date,max(d.return_at) AS end_date FROM himoto.order_vehicle_details d
     WHERE d.order_id=o.id AND d.deleted_at IS NULL AND (o.rent_at IS NULL OR o.return_at IS NULL)
   ) dates ON true
   LEFT JOIN LATERAL (
     SELECT COALESCE(sum(t.value),0) AS paid FROM himoto.transactions t
     WHERE t.order_id=o.id AND t.status='approved' AND t.type IN('in','addon') AND ${depositReceiptSql()} AND ${needsPaid}
   ) dep ON true
   ${company?`LEFT JOIN LATERAL (SELECT count(*)::int AS payment_count FROM himoto.transactions t WHERE t.order_id=o.id
     AND t.status='approved' AND t.type IN('in','addon') AND t.bank_owner_type='company') company ON true`:''}
   WHERE o.deleted_at IS NULL AND ${VEHICLE_ORDER_SQL}${scopeClause}`;
}

/**
 * The dashboard and notification badges use only contract status and due dates.
 * Keep their existing distinction: notifications also consider each open vehicle.
 * The store predicate is server-generated. A chosen store is always a bind parameter.
 */
export function contractMonitoringSql(storePredicate:string, includeVehicles:boolean) {
  return `WITH monitored AS MATERIALIZED (
    SELECT o.id, o.store_id, s.kind AS store_kind, s.store_name,
      ${includeVehicles?"COALESCE(NULLIF(o.contract_number,''),o.draft_reference,'#'||o.id::text) AS code,":''}
      o.order_status, o.total AS total_amount, o.pid,
      COALESCE(o.return_at,(SELECT max(d.return_at) FROM himoto.order_vehicle_details d
        WHERE d.order_id=o.id AND d.deleted_at IS NULL)) AS end_date,
      o.draft_payload #> '{management_composer,installment_plan}' AS installment_plan,
      ${EFFECTIVE_RENTAL_TYPE_SQL} AS rental_type,
      ${BAD_DEBT_CUTOFF_SQL} AS bad_debt_at
    FROM himoto.orders o LEFT JOIN himoto.stores s ON s.id=o.store_id
    WHERE o.deleted_at IS NULL AND o.order_status IN ('renting','overdue','wait_payment','bad_debt')
      ${storePredicate} AND ${VEHICLE_ORDER_SQL}
  )
  SELECT o.id, o.store_id, o.store_kind, o.store_name, o.end_date, o.rental_type, o.bad_debt_at,
    ${includeVehicles?`o.code,(SELECT COALESCE(json_agg(json_build_object('return_at',d.return_at) ORDER BY d.id),'[]'::json)
      FROM himoto.order_vehicle_details d WHERE d.order_id=o.id AND d.deleted_at IS NULL AND d.completed_at IS NULL) AS overdue_items,`:''}
    CASE WHEN o.order_status='renting' AND o.end_date<now() THEN 'overdue' ELSE o.order_status END AS status,
    o.installment_plan, o.total_amount,
    CASE WHEN o.installment_plan IS NOT NULL THEN ${rentalPaidSql()} END AS paid_amount
  FROM monitored o
  LEFT JOIN LATERAL (
    SELECT COALESCE(sum(t.value),0) AS paid FROM himoto.transactions t
    WHERE o.installment_plan IS NOT NULL AND t.order_id=o.id AND t.status='approved'
      AND t.type IN ('in','addon') AND ${depositReceiptSql()}
  ) dep ON true`;
}

/** Keep unknown money as undefined, exactly as the ordinary row mapper does.
 * Installment accrual and bad-debt cutoffs still use the shared billing logic. */
export function mapContractStatistics(raw:Record<string,unknown>):ManagementRow{
 const text=(v:unknown)=>v==null?'':v instanceof Date?v.toISOString():String(v);
 const number=(v:unknown)=>v==null||v===''||!Number.isFinite(Number(v))?undefined:Number(v);
 const id=number(raw.id);if(id===undefined)throw Error('Thống kê hợp đồng thiếu ID.');
 const type=text(raw.rental_type),code=text(raw.code);
 return {id,code,name:code,status:text(raw.status),customer_id:number(raw.customer_id),
   customer_status:raw.customer_status==null?undefined:['2','blacklist','bad_debt'].includes(text(raw.customer_status))?'blacklist':text(raw.customer_status),
   store_id:number(raw.store_id),store_kind:text(raw.store_kind),...(raw.store_name===undefined?{}:{store_name:text(raw.store_name)}),rental_type:type,contract_type_id:text(raw.contract_type_id)||type,
   ownership_term_months:type==='ownership'?'custom':'',start_date:dateTimeInput(raw.start_date)||text(raw.start_date),end_date:dateTimeInput(raw.end_date)||text(raw.end_date),
   signed_on:text(raw.signed_on),total_amount:number(raw.total_amount),paid_amount:number(raw.paid_amount),company_payment_count:number(raw.company_payment_count),
   payment_closure_total:number(raw.payment_closure_total),billing_plan_json:raw.installment_plan?JSON.stringify(raw.installment_plan):'',bad_debt_at:text(raw.bad_debt_at),bad_debt_closed_at:text(raw.bad_debt_closed_at),legacy_source_store_id:text(raw.legacy_source_store_id),
   overdue_items_json:Array.isArray(raw.overdue_items)?JSON.stringify(raw.overdue_items):undefined};
}

/** Historical closed rentals have no accrual or receivable. Aggregate those in
 * PostgreSQL and send only open/complex contracts through shared billing code.
 * Unknown/legacy money formats keep the ordinary JS path, never become zero. */
export async function fastContractStatistics(db:Pick<PoolClient,'query'>,input:ManagementTableInput,scope:string,now:number){
 if(!['','vat'].includes(input.scope)||input.query.search.trim()||input.query.startDate||input.query.endDate||input.query.overdueDays||input.query.overdueBucket||Object.values(input.query.filters).some(Boolean)||['overdue','bad_debt'].includes(input.query.status))return;
 const needsDetail=`(o.order_status IN('draft','renting','overdue','wait_payment','reserved','bad_debt')
   OR o.draft_payload #> '{management_composer,installment_plan}' IS NOT NULL OR (${BAD_DEBT_CLOSED_AT_SQL}) IS NOT NULL
   OR NOT(o.total IS NULL OR o.total='' OR o.total ~ '^[0-9]{1,13}$'))`;
 // Classify history in one pass before resolving dates, deposits and billing JSON.
 // A closed rental contributes counts/money only; those joins used to run for every row.
 // Both reads share the caller's repeatable-read transaction and ordinary RLS.
 const result=(await db.query(`WITH classified AS MATERIALIZED (
     SELECT o.id,o.customer_id,o.order_status AS status,o.total AS total_amount,(${needsDetail}) AS needs_detail
     FROM himoto.orders o
     WHERE o.deleted_at IS NULL AND ${VEHICLE_ORDER_SQL}${scope}),
   closed AS (SELECT customer_id,status,total_amount FROM classified WHERE NOT needs_detail),
   blacklisted AS MATERIALIZED (SELECT id FROM himoto.customers WHERE status=2),
   selected AS (SELECT * FROM closed WHERE $1::text='' OR status=$1)
   SELECT COALESCE((SELECT jsonb_agg(id) FROM classified WHERE needs_detail),'[]'::jsonb) AS detailed_ids,
     (SELECT count(*)::int FROM closed) AS closed_total,(SELECT count(*)::int FROM selected) AS closed_selected,
     COALESCE((SELECT jsonb_agg(jsonb_build_array(status,n) ORDER BY status) FROM (SELECT status,count(*)::int AS n FROM closed GROUP BY status) c),'[]'::jsonb) AS closed_counts,
     COALESCE((SELECT jsonb_agg(DISTINCT customer_id) FROM selected WHERE customer_id IN (SELECT id FROM blacklisted)),'[]'::jsonb) AS blacklist,
     (SELECT count(*)::int FROM selected WHERE status NOT IN('draft','cancelled','bad_debt') AND (total_amount IS NULL OR total_amount='')) AS unknown_totals,
     (SELECT COALESCE(sum(NULLIF(total_amount,'')::numeric),0) FROM selected WHERE status NOT IN('draft','cancelled','bad_debt')) AS closed_amount`,[input.query.status])).rows[0];
 if(!result||!Array.isArray(result.detailed_ids)||!Array.isArray(result.closed_counts)||!Array.isArray(result.blacklist))throw Error('Không đọc được thống kê hợp đồng.');
 const amount=Number(result.closed_amount);
 if(!Number.isSafeInteger(amount))return; // Preserve the original addition semantics for unusually large totals.
 // Keep the original JSON representation (not pg's Date/numeric conversions)
 // so signed dates and all detail fields remain byte-for-byte compatible.
 const raw=result.detailed_ids.length?(await db.query(`SELECT to_jsonb(detail) AS record FROM (
   ${contractStatisticsSql(scope,input.scope==='vat')} AND o.id=ANY($1::bigint[])) detail`,[result.detailed_ids])).rows.map(row=>row.record):[];
 const detailed=raw.map(mapContractStatistics).map((row:ManagementRow)=>withContractMonitoring(applyInstallmentBilling(row,now),now));
 const stats=projectManagementTable(detailed,{...input,...(input.storeBasis==='warehouse'?{store:'all'}:{}),page:1,size:1},true,now);
 const counts=new Map(stats.statusCounts);
 for(const [status,count] of result.closed_counts as [string,number][])counts.set(status,(counts.get(status)||0)+count);
 const blacklist=new Set<number>(result.blacklist.map(Number));
 for(const row of stats.rows)if(row.customer_status==='blacklist')blacklist.add(Number(row.customer_id));
 return {...stats,scopeCount:stats.scopeCount+result.closed_total,total:stats.total+result.closed_selected,tabCount:stats.tabCount+result.closed_total,
   statusCounts:[...counts].sort(([a],[b])=>a.localeCompare(b)),statuses:[...new Set([...stats.statuses,...result.closed_counts.map(([status]:[string,number])=>status)])].sort(),
   summary:stats.summary&&{...stats.summary,contractCount:stats.summary.contractCount+result.closed_selected,blacklistCount:blacklist.size,
     totalAmount:stats.summary.totalAmount===null||result.unknown_totals>0?null:stats.summary.totalAmount+amount}};
}
