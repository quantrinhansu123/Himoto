-- 2026-12-31 Final Optimization & Handover SQL
-- 1. Operational indexes for cashbook, revenue, renewal receipts, and contract rent_at filtering
CREATE INDEX CONCURRENTLY IF NOT EXISTS transactions_approved_created_cover_idx
  ON himoto.transactions (created_at DESC, id DESC)
  INCLUDE (store_id, order_id, user_id, type, name, value)
  WHERE status = 'approved' AND type IN ('in','addon','out');

CREATE INDEX CONCURRENTLY IF NOT EXISTS transactions_approved_store_created_idx
  ON himoto.transactions (store_id, created_at DESC, id DESC)
  WHERE status = 'approved' AND type IN ('in','addon','out');

CREATE INDEX CONCURRENTLY IF NOT EXISTS management_contract_payments_renewal_tx_idx
  ON himoto.management_contract_payments (transaction_id)
  WHERE renewal_payload IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS orders_vehicle_rent_store_idx
  ON himoto.orders (rent_at, store_id)
  WHERE deleted_at IS NULL AND COALESCE(draft_payload #>> '{legacy_migration,sourceStoreId}', '') <> '30';

-- 2. Zero-extra-call mobile app & OTA version tracking on existing session rows
ALTER TABLE himoto.management_mobile_sessions
  ADD COLUMN IF NOT EXISTS app_version text,
  ADD COLUMN IF NOT EXISTS runtime_version text,
  ADD COLUMN IF NOT EXISTS ota_update_id text,
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;

-- 3. Drop verified zero-scan bloated GPS indexes (148 MB) and exact duplicate session indexes
DROP INDEX CONCURRENTLY IF EXISTS himoto.management_gps_events_occurred_idx;
DROP INDEX CONCURRENTLY IF EXISTS himoto.gps_positions_gps_device_id_index;
DROP INDEX CONCURRENTLY IF EXISTS himoto.management_mobile_sessions_transition_access_hash;
DROP INDEX CONCURRENTLY IF EXISTS himoto.management_mobile_sessions_transition_refresh_hash;
