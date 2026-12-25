import 'server-only';
import {isSystemRevenue} from './access-context';
import type { PoolClient } from 'pg';
import { CASHBOOK_BREAKDOWN_KEYS, type CashbookBreakdown } from '@/lib/management/cashbook';
import { rentalOverviewRow, type VehicleRevenueRow, type VehicleRevenueDetail } from '@/lib/management/rental-reports';
import { CASHBOOK_LIST_SQL } from './cashbook-list';
import { VEHICLE_ORDER_SQL } from './contract-classification';
import { depositReceiptSql } from './contract-deposits';
import { renewalReceiptSql } from './contract-receipts';
import { excludeDemoStores, nonDemoStoreIdSql } from './demo-store';

type Database = Pick<PoolClient, 'query'>;
export class RentalReportError extends Error {}
const invalid = () => new RentalReportError('Bộ lọc báo cáo không hợp lệ.');
function integer(value: string, min: number, max: number) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) throw invalid();
  return Number(value);
}
export function rentalReportScope(params: URLSearchParams) {
  const from = params.get('from') || '', to = params.get('to') || '';
  for (const value of [from, to]) {
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw invalid();
  }
  if (from > to) throw invalid();
  const store = params.has('store_id') ? integer(params.get('store_id') || '', 1, Number.MAX_SAFE_INTEGER) : null;
  return { from, to, store };
}
const amount = (value: unknown) => {
  if (value == null || !Number.isSafeInteger(Number(value))) throw new RentalReportError('Số tiền báo cáo không hợp lệ. Cần đối chiếu dữ liệu.');
  return Number(value);
};
// Legacy rows preserve handler_price or total_money + money_out_date exactly.
// Native finalize writes the whole contract on its first line: distribute its
// rental-only base equally (the composer has one shared rate), then add each
// line's renewals/return adjustments. No business record is rewritten.
export const VEHICLE_REVENUE_LINES_CTE = `WITH period_lines AS MATERIALIZED (
  SELECT d.* FROM himoto.order_vehicle_details d WHERE d.deleted_at IS NULL
    AND d.rent_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
    AND d.rent_at < (($2::date+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
), lines AS (
  SELECT d.id,d.vehicle_id,d.order_id,o.store_id AS operating_store_id,d.rent_at,d.return_at,COALESCE(o.contract_number,o.draft_reference,'#'||o.id::text) AS code,
    CASE WHEN n.native AND o.total_rental_fees IS NOT NULL THEN
      trunc(o.total_rental_fees::numeric/c.quantity) + CASE WHEN c.position < mod(o.total_rental_fees::numeric,c.quantity) THEN 1 ELSE 0 END
      WHEN COALESCE(d.handler_price,0)<>0 THEN d.handler_price ELSE COALESCE(d.total_money,0) END AS rental,
    CASE WHEN n.native THEN COALESCE(d.total_renewal_amount,0) ELSE 0 END AS renewal,
    COALESCE(a.adjustment,0) + CASE WHEN n.native OR COALESCE(d.handler_price,0)<>0 THEN 0 ELSE LEAST(COALESCE(d.money_out_date,0),0) END AS adjustment
  FROM period_lines d JOIN himoto.orders o ON o.id=d.order_id
  CROSS JOIN LATERAL (SELECT o.draft_payload::jsonb->'legacy_migration' IS NULL
    AND jsonb_typeof(o.draft_payload::jsonb #> '{management_composer,draft}')='object' AS native) n
  LEFT JOIN LATERAL (SELECT count(*) AS quantity,count(*) FILTER(WHERE sibling.id<d.id) AS position
    FROM himoto.order_vehicle_details sibling WHERE sibling.order_id=d.order_id AND sibling.deleted_at IS NULL) c ON n.native
  LEFT JOIN LATERAL (SELECT sum(CASE WHEN change->>'early_discount' ~ '^[0-9]{1,13}$' THEN -(change->>'early_discount')::numeric
      WHEN change->>'fee' ~ '^-?[0-9]{1,13}$' THEN LEAST((change->>'fee')::numeric,0) ELSE 0 END) AS adjustment
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(o.draft_payload::jsonb #> '{management_composer,return_adjustments}')='array'
      THEN o.draft_payload::jsonb #> '{management_composer,return_adjustments}' ELSE '[]'::jsonb END) change
    WHERE change->>'item_id'=d.id::text) a ON true
  WHERE d.deleted_at IS NULL AND o.deleted_at IS NULL AND ${VEHICLE_ORDER_SQL}
    AND o.order_status NOT IN ('draft','cancelled','cancel_pending_settlement','pending','deposit_contract')
    AND d.rent_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
    AND d.rent_at < (($2::date+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
)`;
// A scoped nested-loop plan can otherwise recompute the complete aggregate for
// every visible vehicle. Its result is shared by the page and summary.
export const VEHICLE_REVENUE_CTE = `${VEHICLE_REVENUE_LINES_CTE}, totals AS MATERIALIZED (
  SELECT vehicle_id,count(*)::int AS rentals,sum(rental) AS rental,sum(renewal) AS renewal,sum(adjustment) AS adjustment,sum(rental+renewal+adjustment) AS revenue
  FROM lines GROUP BY vehicle_id
), matched AS (
  SELECT v.id,v.name,v.license,COALESCE(s.store_name,'Chưa có cơ sở') AS store_name,v.type,v.year,
    COALESCE(t.rentals,0)::int AS rentals,COALESCE(t.rental,0) AS rental,COALESCE(t.renewal,0) AS renewal,COALESCE(t.adjustment,0) AS adjustment,COALESCE(t.revenue,0) AS revenue
  FROM himoto.vehicles v LEFT JOIN totals t ON t.vehicle_id=v.id LEFT JOIN himoto.stores s ON s.id=COALESCE(v.current_store_id,v.store_id)
  WHERE ($3::bigint IS NULL OR COALESCE(v.current_store_id,v.store_id)=$3)
    AND ($4='' OR strpos(lower(concat_ws(' ',v.name,v.license,v.id::text)),$4)>0)
)`;
function vehicleRow(row: Record<string, unknown>): VehicleRevenueRow {
  return { id: amount(row.id), name: String(row.name || ''), license: String(row.license || ''), store_name: String(row.store_name || ''),
    type: String(row.type || ''), year: row.year == null ? null : amount(row.year), rentals: amount(row.rentals),
    rental: amount(row.rental), renewal: amount(row.renewal), adjustment: amount(row.adjustment), revenue: amount(row.revenue) };
}
export async function vehicleRevenue(db: Database, params: URLSearchParams) {
  const { from, to, store } = rentalReportScope(params), search = (params.get('search') || '').trim().toLowerCase();
  if (search.length > 255) throw invalid();
  const page = integer(params.get('page') || '1', 1, 1_000_000), size = integer(params.get('size') || '10', 1, 50);
  const sort = params.get('sort') || 'revenue', direction = params.get('direction') || 'desc', mode = params.get('mode') || 'page';
  if (!['revenue', 'rentals', 'license'].includes(sort) || !['asc', 'desc'].includes(direction) || !['page', 'all'].includes(mode)) throw invalid();
  const values = [from, to, store, search];
  const demoFilter = excludeDemoStores(store) ? ` AND ${nonDemoStoreIdSql('COALESCE(v.current_store_id,v.store_id)', store)}` : '';
  const vehicleCte = demoFilter ? VEHICLE_REVENUE_CTE.replace('WHERE ($3::bigint IS NULL OR COALESCE(v.current_store_id,v.store_id)=$3)', `WHERE ($3::bigint IS NULL OR COALESCE(v.current_store_id,v.store_id)=$3)${demoFilter}`) : VEHICLE_REVENUE_CTE;
  if (params.has('vehicle_id')) {
    const id = integer(params.get('vehicle_id') || '', 1, Number.MAX_SAFE_INTEGER);
    const result = await db.query(`${vehicleCte} SELECT l.* FROM lines l JOIN matched m ON m.id=l.vehicle_id WHERE m.id=$5 ORDER BY l.rent_at DESC,l.id DESC`, [...values, id]);
    return result.rows.map((row): VehicleRevenueDetail => ({ id: amount(row.id), order_id: amount(row.order_id), code: String(row.code),
      rent_at: row.rent_at ? new Date(row.rent_at).toISOString() : null, return_at: row.return_at ? new Date(row.return_at).toISOString() : null,
      rental: amount(row.rental), renewal: amount(row.renewal), adjustment: amount(row.adjustment), revenue: amount(row.rental) + amount(row.renewal) + amount(row.adjustment) }));
  }
  const result = await db.query(`${vehicleCte}, summary AS (
    SELECT count(*)::int AS total,COALESCE(sum(rentals),0) AS rentals,COALESCE(sum(rental),0) AS rental,COALESCE(sum(renewal),0) AS renewal,
      COALESCE(sum(adjustment),0) AS adjustment,COALESCE(sum(revenue),0) AS revenue FROM matched
  ), page AS (SELECT * FROM matched ORDER BY ${sort} ${direction},id DESC
    ${mode === 'page' ? 'LIMIT $5 OFFSET (SELECT (LEAST($6,GREATEST(1,ceil(total::numeric/$5)))::int-1)*$5 FROM summary)' : ''})
  SELECT summary.*,COALESCE((SELECT json_agg(p) FROM page p),'[]'::json) AS rows FROM summary`, mode === 'page' ? [...values, size, page] : values);
  const data = result.rows[0];
  return { total: amount(data.total), page: mode === 'all' ? 1 : Math.min(page, Math.max(1, Math.ceil(Number(data.total) / size))), size,
    rentals: amount(data.rentals), rental: amount(data.rental), renewal: amount(data.renewal), adjustment: amount(data.adjustment), revenue: amount(data.revenue), rows: data.rows.map(vehicleRow) };
}

const RENTAL_OVERVIEW_CTE = `WITH scoped_orders AS MATERIALIZED (
  SELECT o.id, COALESCE(f.amount,0) AS initial_fees
  FROM himoto.orders o
  LEFT JOIN LATERAL (SELECT SUM(CASE WHEN charge->>'amount' ~ '^[0-9]{1,13}$' THEN (charge->>'amount')::numeric ELSE 0 END) AS amount
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(o.draft_payload::jsonb #> '{management_composer,draft,extra_charges}')='array'
      THEN o.draft_payload::jsonb #> '{management_composer,draft,extra_charges}' ELSE '[]'::jsonb END) charge) f ON true
  WHERE o.id=ANY($4::bigint[]) AND ${VEHICLE_ORDER_SQL}
), classified AS (
  SELECT t.id,t.order_id,t.created_at,t.value,
    CASE WHEN t.type='out' THEN CASE WHEN t.name='order:rental_refund' THEN 'early'
      WHEN t.name='order:deposit_refund' OR t.name='order:deposit_offset' OR t.name LIKE 'order:complete:%' THEN 'excluded' ELSE 'unclassified' END
    WHEN ${depositReceiptSql()} THEN 'excluded'
    WHEN t.name IN('order:return_repair','order:extra','order:outside','order:vat','order:tax') THEN 'company_fee'
    WHEN t.name='order:return_late' THEN 'late'
    WHEN ${renewalReceiptSql()} THEN 'renewal'
    WHEN t.name LIKE 'order:rental_fees%' OR t.name='order:payment' THEN 'rental'
    ELSE 'unclassified' END AS category,
    o.initial_fees
  FROM himoto.transactions t JOIN scoped_orders o ON o.id=t.order_id
  WHERE t.status='approved' AND t.type IN('in','addon','out')
    AND t.order_id=ANY($4::bigint[])
    AND t.created_at < (($2::date+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
), allocated AS (
  SELECT id,category,value,initial_fees,SUM(CASE WHEN category='rental' THEN value ELSE 0 END)
    OVER(PARTITION BY order_id ORDER BY created_at,id ROWS UNBOUNDED PRECEDING) AS regular_total FROM classified
)`;

// Same approved vouchers and categories as Cashbook. No per-contract snapshots
// are added to received money; daily/store subtotals reconcile to the overview.
export async function rentalOverview(db: Database, params: URLSearchParams) {
  const { from, to, store } = rentalReportScope(params), view = params.get('view') || 'stores';
  if (!['stores', 'days'].includes(view)) throw invalid();
  const key = view === 'days' ? "to_char(v.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD')" : "CASE WHEN v.is_outside_expense THEN 'company' ELSE COALESCE(v.store_id::text,'unassigned') END";
  const name = view === 'days' ? key : "CASE WHEN bool_or(v.is_outside_expense) THEN 'Chi ngoài toàn hệ thống' ELSE COALESCE(max(v.store_name),'Chưa có cơ sở') END";
  const relevant=await db.query(`SELECT DISTINCT t.order_id FROM himoto.transactions t
    WHERE t.status='approved' AND t.order_id IS NOT NULL
      AND t.created_at>=($1::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
      AND t.created_at<(($2::date+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
      AND ($3::bigint IS NULL OR t.store_id=$3)
      AND ${nonDemoStoreIdSql('t.store_id', store)}`,[from,to,store]);
  const total = Object.fromEntries(CASHBOOK_BREAKDOWN_KEYS.map(field => [field, 0])) as CashbookBreakdown;
  total.outside_expense=0;
  if (!relevant.rows.length) {
    const summary = rentalOverviewRow('total', 'Tổng', total);
    return { rows: [], total: summary };
  }
  const result = await db.query(`${RENTAL_OVERVIEW_CTE}, original_vouchers AS (${CASHBOOK_LIST_SQL}), vouchers AS (
    SELECT v.*,CASE WHEN a.category='rental' THEN LEAST(a.regular_total,a.initial_fees)-LEAST(a.regular_total-a.value,a.initial_fees) ELSE 0 END AS company_share
    FROM original_vouchers v LEFT JOIN allocated a ON a.id=v.id
  ) SELECT ${key} AS key,${name} AS name,
    COALESCE(sum(v.amount) FILTER (WHERE v.is_outside_expense),0) AS outside_expense,
    ${CASHBOOK_BREAKDOWN_KEYS.map(field => field==='rental_income'
      ? `COALESCE(sum(v.amount-v.company_share) FILTER (WHERE v.amount_category='rental_income'),0) AS rental_income`
      : field==='extra_income'
        ? `COALESCE(sum(v.amount) FILTER (WHERE v.amount_category='extra_income'),0)+COALESCE(sum(v.company_share),0) AS extra_income`
        : `COALESCE(sum(v.amount) FILTER (WHERE v.amount_category='${field}'),0) AS ${field}`).join(',')}
    FROM vouchers v WHERE v.type IN ('in','addon','out')
      ${isSystemRevenue(store) ? '' : 'AND v.is_outside_expense IS NOT TRUE'}
      AND v.created_at>=($1::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
      AND v.created_at<(($2::date+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
      AND ($3::bigint IS NULL OR v.store_id=$3)
      AND ${nonDemoStoreIdSql('v.store_id', store)}
      AND EXISTS(SELECT 1 FROM himoto.orders o WHERE o.id=v.order_id AND o.deleted_at IS NULL AND ${VEHICLE_ORDER_SQL})
    GROUP BY ${key} ORDER BY ${view === 'days' ? 'key DESC' : 'name,key'}`, [from, to, store,relevant.rows.map(row=>String(row.order_id))]);
  const rows = result.rows.map(row => {
    const breakdown = Object.fromEntries(CASHBOOK_BREAKDOWN_KEYS.map(field => [field, amount(row[field])])) as CashbookBreakdown;
    breakdown.outside_expense=amount(row.outside_expense);
    total.outside_expense=(total.outside_expense??0)+breakdown.outside_expense;
    for (const field of CASHBOOK_BREAKDOWN_KEYS) total[field] += breakdown[field];
    return rentalOverviewRow(String(row.key), String(row.name), breakdown);
  });
  for (const field of CASHBOOK_BREAKDOWN_KEYS) amount(total[field]);
  const summary = rentalOverviewRow('total', 'Tổng', total);
  for (const value of [summary.revenue, summary.income, summary.expense]) amount(value);
  return { rows, total: summary };
}
