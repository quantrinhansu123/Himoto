import 'server-only';
import type { PoolClient } from 'pg';
import { VEHICLE_ORDER_SQL } from './contract-classification';

/** Only the newest attempt per transaction matters; an initial manual snapshot remains after a successful send. */
export async function readPendingContractTelegram(db: Pick<PoolClient, 'query'>, storeId: number | null, page = 1) {
  const result = await db.query(`WITH latest_notice AS MATERIALIZED (
      SELECT DISTINCT ON (n.order_id,COALESCE(n.root_event_key,n.event_key))
        n.order_id,COALESCE(n.root_event_key,n.event_key) AS event_key,n.event_type,
        n.payload#>>'{renewal,version}' AS renewal_version,
        CASE WHEN n.retraction->>'state'='done' THEN 'retracted' WHEN n.retraction->>'state'='failed' THEN 'retraction_failed'
          WHEN n.retraction IS NOT NULL THEN 'retracting' ELSE n.status END AS status,n.error_code,n.created_at,
        -- Workers record ISO UTC timestamps. Ignore malformed legacy JSON
        -- instead of casting it and failing the whole pending list.
        CASE WHEN n.status IN ('pending','sending') THEN
          CASE WHEN n.delivery_review->-1->>'at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
            THEN n.delivery_review->-1->>'at'
            ELSE to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END END AS progress_at,
        CASE WHEN n.delivery_review->-1->>'outcome'='delivery_retry_scheduled'
          AND n.delivery_review->-1->>'retry_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
          THEN n.delivery_review->-1->>'retry_at' END AS retry_at
      FROM himoto.management_contract_notifications n
      ORDER BY n.order_id,COALESCE(n.root_event_key,n.event_key),n.created_at DESC,n.id DESC
    ), pending AS (
      SELECT ln.order_id,ln.event_key,ln.event_type,ln.status,ln.error_code,ln.created_at,
        COALESCE(NULLIF(o.contract_number,''),o.draft_reference,'#'||o.id::text) AS code,
        COALESCE(NULLIF(o.customer_name,''),c.name,'') AS customer_name,o.store_id,s.store_name
      FROM latest_notice ln
      JOIN himoto.orders o ON o.id=ln.order_id
      LEFT JOIN himoto.customers c ON c.id=o.customer_id LEFT JOIN himoto.stores s ON s.id=o.store_id
      WHERE (ln.status IN ('manual','awaiting_config','failed','unknown','retracted','retraction_failed')
          OR (ln.status IN ('pending','sending') AND ln.progress_at < to_char((now()-interval '2 minutes') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            AND (ln.retry_at IS NULL OR ln.retry_at<=to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))))
        AND o.deleted_at IS NULL AND o.order_status NOT IN ('draft','cancelled') AND ${VEHICLE_ORDER_SQL}
        AND ($1::bigint IS NULL OR o.store_id=$1)
        AND (ln.event_type<>'renewal' OR NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(CASE
            WHEN jsonb_typeof(o.draft_payload::jsonb#>'{management_composer,archived_renewal_versions}')='array'
            THEN o.draft_payload::jsonb#>'{management_composer,archived_renewal_versions}' ELSE '[]'::jsonb END) archived
          WHERE archived->>'version'=ln.renewal_version OR ln.event_key='renewal:'||o.id||':'||(archived->>'version')
        ))
    )
    SELECT (SELECT count(*)::int FROM pending) AS total,
      COALESCE((SELECT jsonb_agg(page_rows) FROM (
        SELECT * FROM pending ORDER BY created_at DESC,order_id DESC,event_key LIMIT 30 OFFSET $2
      ) page_rows),'[]'::jsonb) AS rows`,
    [storeId,(page-1)*30]);
  return { total: result.rows[0]?.total || 0, page, rows: (result.rows[0]?.rows || []).map((row:Record<string,unknown>) => {
    return { ...row, order_id:Number(row.order_id),store_id:Number(row.store_id),created_at:new Date(String(row.created_at)).toISOString() };
  }) };
}
