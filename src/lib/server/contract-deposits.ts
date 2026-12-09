import type { PoolClient } from 'pg';

// orders.pid is every approved receipt of the contract, deposit included. Deposit receipts are
// 'order:deposit' (legacy 'order:deposit:<id>'); refunds are 'order:deposit_refund' (legacy 'order:complete:<id>');
// deposit offsets to pay return fees (personal/cash contracts only) are 'order:deposit_offset'.
export const DEPOSIT_REFUND_NAME = 'order:deposit_refund';
export const DEPOSIT_OFFSET_NAME = 'order:deposit_offset';
export const DEPOSIT_OFFSET_PAYMENT_METHOD = 4;
export const depositReceiptSql = (receipt = 't') => `(${receipt}.name='order:deposit' OR ${receipt}.name LIKE 'order:deposit:%' OR ${receipt}.name='order:additional_deposit')`;

export const depositLateral = (order = 'o') => `LEFT JOIN LATERAL (
    SELECT COALESCE(SUM(t.value) FILTER (WHERE t.type IN ('in','addon') AND ${depositReceiptSql()}),0) AS paid,
      COALESCE(SUM(t.value) FILTER (WHERE t.type='out' AND (t.name='${DEPOSIT_REFUND_NAME}' OR t.name LIKE 'order:complete:%')),0) AS refunded,
      COALESCE(SUM(t.value) FILTER (WHERE t.type='out' AND t.name='${DEPOSIT_OFFSET_NAME}'),0) AS offset_amount
    FROM himoto.transactions t WHERE t.order_id=${order}.id AND t.status='approved'
  ) dep ON true`;

export const depositHeldSql = (alias = 'dep') => `GREATEST(${alias}.paid - ${alias}.refunded - ${alias}.offset_amount, 0)`;

export const rentalPaidSql = (order = 'o') => `CASE WHEN NULLIF(${order}.pid::text,'') IS NULL THEN NULL ELSE GREATEST(${order}.pid::numeric - dep.paid, 0) END`;

// Native lines store a daily price in hiring_fee. Legacy lines store the whole original
// period there; use their explicit unit price, or a whole-day period with no renewals.
// Explicit saved daily rates (from renewal default or ownership terms) take precedence.
const LOCAL_TIME = `'^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$'`;
export const dailyPriceSql = (line = 'd', order = 'o') => {
  const field = (key: string) => `(${order}.draft_payload::jsonb #>> '{management_composer,draft,${key}}')`;
  const ownershipDaily = `(${order}.draft_payload::jsonb #>> '{management_composer,ownership_terms,daily_amount}')`;
  const ownershipLineDaily = `(${order}.draft_payload::jsonb #>> ARRAY['management_composer','ownership_terms','line_daily_amounts',${line}.id::text])`;
  const hasOwnershipDaily = `(${order}.draft_payload::jsonb #> '{management_composer,ownership_terms}' ? 'daily_amount')`;
  const renewalSavedDaily = `(${order}.draft_payload::jsonb #>> ARRAY['management_composer','renewal_daily_rates',${line}.id::text])`;
  const legacyDays = `(extract(epoch FROM (${line}.return_at - ${line}.rent_at)) / 86400)`;
  return `CASE WHEN ${order}.draft_payload::jsonb #> '{management_composer,installment_plan}' IS NOT NULL THEN NULL
    WHEN ${renewalSavedDaily} ~ '^[1-9][0-9]{0,12}$' THEN (${renewalSavedDaily})::numeric
    WHEN ${hasOwnershipDaily} THEN
      CASE WHEN ${ownershipLineDaily} ~ '^[1-9][0-9]{0,12}$' THEN (${ownershipLineDaily})::numeric
        WHEN ${ownershipDaily} ~ '^[1-9][0-9]{0,12}$'
          THEN round((${ownershipDaily})::numeric / GREATEST((SELECT count(*) FROM himoto.order_vehicle_details x WHERE x.order_id=${order}.id AND x.deleted_at IS NULL), 1))
        ELSE NULL END
    WHEN ${line}.type<>'day' THEN NULL
    WHEN ${order}.draft_payload::jsonb -> 'legacy_migration' IS NOT NULL THEN
      CASE WHEN ${line}.substitute_unit_price > 0 THEN ${line}.substitute_unit_price
        WHEN ${line}.hiring_fee > 0 AND COALESCE(${line}.total_renewal_amount,0)=0
          AND ${legacyDays} >= 1 AND abs(${legacyDays} - round(${legacyDays})) <= (1.0 / 1440)
          THEN round(${line}.hiring_fee::numeric / NULLIF(round(${legacyDays}),0))
      END
    WHEN ${line}.substitute_unit_price > 0 THEN ${line}.substitute_unit_price
    WHEN ${line}.hiring_fee > 0 THEN ${line}.hiring_fee
    WHEN ${order}.total_rental_fees > 0 AND ${field('start_date')} ~ ${LOCAL_TIME} AND ${field('end_date')} ~ ${LOCAL_TIME}
      THEN round(${order}.total_rental_fees::numeric / NULLIF(GREATEST(ceil(extract(epoch FROM (${field('end_date')}::timestamp - ${field('start_date')}::timestamp)) / 86400), 1)
        * (SELECT count(*) FROM himoto.order_vehicle_details x WHERE x.order_id=${order}.id AND x.deleted_at IS NULL), 0))
  END`;
};

export async function rentalPaid(client: Pick<PoolClient, 'query'>, orderId: number, pid: unknown): Promise<number | null> {
  if (pid == null || pid === '') return null;
  const result = await client.query(`SELECT COALESCE(SUM(value),0) AS paid FROM himoto.transactions
    WHERE order_id=$1 AND status='approved' AND type IN ('in','addon') AND (name='order:deposit' OR name LIKE 'order:deposit:%' OR name='order:additional_deposit')`, [orderId]);
  return Math.max(Number(pid) - Number(result.rows[0].paid), 0);
}
