import 'server-only';
import {isSystemRevenue} from './access-context';
import type {PoolClient} from 'pg';
import {summarizeRentalRevenue} from '@/lib/management/rental-revenue';
import {VEHICLE_ORDER_SQL} from './contract-classification';
import {DEPOSIT_OFFSET_PAYMENT_METHOD,depositReceiptSql} from './contract-deposits';
import {renewalReceiptSql} from './contract-receipts';
import {nonDemoStoreIdSql} from './demo-store';
export class RentalRevenueError extends Error {}
const validDate=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(`${value}T00:00:00Z`).toISOString().slice(0,10)===value;
// Allocate known initial non-rental fees over the entire receipt history BEFORE
// date filtering. Renewal snapshots identify receipts; unpaid snapshots add no revenue.
// Resolve attribution and initial fees once per relevant contract, rather than
// repeating its JSON/permission joins for every historical receipt.
export const RENTAL_REVENUE_CTE=`WITH target_customers AS MATERIALIZED (
  SELECT DISTINCT customer_id FROM himoto.orders WHERE id=ANY($4::bigint[]) AND customer_id IS NOT NULL
), ranked_orders AS MATERIALIZED (
  SELECT id,row_number() OVER(PARTITION BY customer_id ORDER BY COALESCE(rent_at,created_at),id) AS rental_number
  FROM himoto.orders WHERE customer_id IN (SELECT customer_id FROM target_customers)
    AND order_status NOT IN ('draft','pending','deposit_contract','cancelled','cancel_pending_settlement')
), scoped_orders AS MATERIALIZED (
  SELECT o.id,
    COALESCE(o.draft_payload #>> '{management_composer,profile,sales_staff_id}',o.draft_payload #>> '{management_composer,draft,sales_staff_id}') AS staff_id,
    COALESCE(o.draft_payload #>> '{management_composer,profile_attribution,NVKD,name}',o.draft_payload #>> '{management_composer,sales_attribution,NVKD,name}',s.full_name) AS staff_name,
    COALESCE(f.amount,0) AS initial_fees,
    COALESCE(s.position,'NVKD') ~* '(NVKD|TPKD|PKD|kinh doanh)' AS is_pkd,
    ranked.rental_number=1 AS first_rental
  FROM himoto.orders o
  LEFT JOIN ranked_orders ranked ON ranked.id=o.id
  LEFT JOIN himoto.staff_profiles s ON s.id::text=COALESCE(o.draft_payload #>> '{management_composer,profile,sales_staff_id}',o.draft_payload #>> '{management_composer,draft,sales_staff_id}')
  LEFT JOIN LATERAL (SELECT SUM(CASE WHEN charge->>'amount' ~ '^[0-9]{1,13}$' THEN (charge->>'amount')::numeric ELSE 0 END) AS amount
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(o.draft_payload::jsonb #> '{management_composer,draft,extra_charges}')='array'
      THEN o.draft_payload::jsonb #> '{management_composer,draft,extra_charges}' ELSE '[]'::jsonb END) charge) f ON true
  WHERE o.id=ANY($4::bigint[]) AND ${VEHICLE_ORDER_SQL}
), classified AS (
  SELECT t.id,t.order_id,t.store_id,t.created_at,t.value,t.type,t.name,t.payment_method,t.bank_owner_type,t.bank_id,t.cash_id,t.user_id,t.order_item_id,
    COALESCE(t."desc",t.note,'') AS note,
    CASE WHEN t.type='out' THEN CASE WHEN t.name='order:outside_expense' THEN 'outside_expense' WHEN t.name='order:rental_refund' THEN 'early'
      WHEN t.name='order:deposit_refund' OR t.name='order:deposit_offset' OR t.name LIKE 'order:complete:%' THEN 'excluded' ELSE 'unclassified' END
    WHEN ${depositReceiptSql()} THEN 'excluded'
    WHEN t.name IN('order:return_repair','order:extra','order:outside','order:vat','order:tax') THEN 'company_fee'
    WHEN t.name='order:return_late' THEN 'late'
    WHEN ${renewalReceiptSql()} THEN 'renewal'
    WHEN t.name LIKE 'order:rental_fees%' OR t.name='order:payment' THEN 'rental'
    ELSE 'unclassified' END AS category,
    CASE WHEN t.type<>'out' AND t.name='order:return_late' AND t.payment_method=${DEPOSIT_OFFSET_PAYMENT_METHOD}
      AND t.user_id>0 THEN t.user_id END AS late_fee_collector_id,
    o.staff_id,o.staff_name,o.initial_fees,o.is_pkd,o.first_rental
  FROM himoto.transactions t JOIN scoped_orders o ON o.id=t.order_id
  WHERE t.status='approved' AND t.type IN('in','addon','out')
    AND t.order_id=ANY($4::bigint[])
    AND t.created_at < (($2::date+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
), allocated AS (
  SELECT *,SUM(CASE WHEN category='rental' THEN value ELSE 0 END)
    OVER(PARTITION BY order_id ORDER BY created_at,id ROWS UNBOUNDED PRECEDING) AS regular_total FROM classified
)
`;
export const lateFeeCollectorJoin=(receipt: 'a' | 'l' | 'p')=>`LEFT JOIN LATERAL (
  SELECT COALESCE(sp.id::text,'user:'||collector.user_id) AS staff_id,
    COALESCE(NULLIF(btrim(sp.full_name),''),NULLIF(btrim(u.name),''),'Nhân viên #'||collector.user_id) AS staff_name
  FROM (VALUES (${receipt}.late_fee_collector_id)) collector(user_id)
  LEFT JOIN himoto.staff_profiles sp ON sp.user_id=collector.user_id
  LEFT JOIN himoto.users u ON u.id=collector.user_id
  WHERE collector.user_id IS NOT NULL
  ORDER BY (sp.store_id=${receipt}.store_id) DESC NULLS LAST,(sp.status='active') DESC NULLS LAST,sp.id LIMIT 1
) late_collector ON true`;
const rentalRevenueSql=(storeVisibility:string)=>`${RENTAL_REVENUE_CTE}SELECT to_char(a.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD') AS day,category,
  CASE WHEN category='renewal' THEN CASE renewal_payment.renewal_payload #>> '{revenue_source,id}'
    WHEN '0' THEN 'store' ELSE COALESCE(renewal_payment.renewal_payload #>> '{revenue_source,id}',renewing_staff.id::text,'user:'||renewing_user.id) END
    WHEN category='late' THEN late_collector.staff_id
    WHEN is_pkd AND (category NOT IN ('rental','early') OR NOT COALESCE(first_rental,false)) THEN NULL ELSE a.staff_id END AS staff_id,
  CASE WHEN category='renewal' THEN COALESCE(renewal_payment.renewal_payload #>> '{revenue_source,name}',renewing_staff.full_name,renewing_user.name)
    WHEN category='late' THEN late_collector.staff_name
    WHEN is_pkd AND (category NOT IN ('rental','early') OR NOT COALESCE(first_rental,false)) THEN NULL ELSE a.staff_name END AS staff_name,
  CASE WHEN category='rental' THEN GREATEST(regular_total-initial_fees,0)-GREATEST(regular_total-value-initial_fees,0) ELSE value END AS amount
FROM allocated a
LEFT JOIN himoto.management_contract_payments renewal_payment ON a.category='renewal' AND renewal_payment.order_id=a.order_id
  AND renewal_payment.transaction_id=a.id AND renewal_payment.renewal_payload IS NOT NULL
LEFT JOIN himoto.users renewing_user ON renewing_user.id=CASE
  WHEN renewal_payment.renewal_payload->>'actor_id' ~ '^[1-9][0-9]{0,14}$' THEN (renewal_payment.renewal_payload->>'actor_id')::bigint
  WHEN a.name='order:renewal' AND NOT renewal_payment.renewal_payload ? 'version' THEN renewal_payment.actor_id END
LEFT JOIN LATERAL (SELECT sp.id,sp.full_name FROM himoto.staff_profiles sp WHERE sp.user_id=renewing_user.id
  ORDER BY (sp.store_id=a.store_id) DESC NULLS LAST,(sp.status='active') DESC NULLS LAST,sp.id LIMIT 1) renewing_staff ON true
${lateFeeCollectorJoin('a')}
WHERE a.created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh') AND category<>'excluded'
  AND ($3::bigint IS NULL OR a.store_id=$3) AND ${storeVisibility}
UNION ALL
SELECT to_char(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD'),'company_fee',NULL,NULL,
  LEAST(regular_total,initial_fees)-LEAST(regular_total-value,initial_fees)
FROM allocated a WHERE category='rental' AND created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
  AND ($3::bigint IS NULL OR a.store_id=$3) AND ${storeVisibility}`;
export const RENTAL_REVENUE_SQL=rentalRevenueSql('TRUE');
/** Revenue follows approved receipts, including contracts that started before the report period. */
export async function rentalRevenue(
  db:Pick<PoolClient,'query'>,
  from:string,
  to:string,
  store?:number,
){
  if(!validDate(from)||!validDate(to)||from>to||store!==undefined&&(!Number.isSafeInteger(store)||store<=0))throw new RentalRevenueError('Kiểm tra khoảng ngày và cơ sở của báo cáo.');
  const relevant=await db.query(`SELECT DISTINCT order_id FROM himoto.transactions
        WHERE status='approved' AND type IN('in','addon','out') AND order_id IS NOT NULL
          AND created_at>=($1::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
          AND created_at<(($2::date+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
          AND ($3::bigint IS NULL OR store_id=$3)
          AND ${nonDemoStoreIdSql('store_id', store)}`,[from,to,store??null]);
  if(!relevant.rows.length)return summarizeRentalRevenue([]);
  const result=await db.query(rentalRevenueSql(nonDemoStoreIdSql('a.store_id',store)),[from,to,store??null,relevant.rows.map(row=>String(row.order_id))]);
  return summarizeRentalRevenue(isSystemRevenue(store) ? result.rows : result.rows.filter(row=>row.category!=='outside_expense'));
}
