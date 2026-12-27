-- Run each CREATE INDEX CONCURRENTLY statement outside a transaction.
-- Backed by production pg_stat_user_tables / pg_stat_statements audit on 27/12/2026:
--   1. management_contract_payments: 62,149 seq scans (only PK on request_id & unique on transaction_id).
--   2. management_shift_reports: 50,945 seq scans (filter by report_date / updated_at).
--   3. management_contract_notifications: tiny partial index for active Telegram rows across 16,328+ notices.
--   4. management_report_deliveries: 641,603 seq scans; partial index for pending/sending report deliveries.
--
-- Rollback if needed:
--   DROP INDEX CONCURRENTLY IF EXISTS himoto.management_contract_payments_order_idx;
--   DROP INDEX CONCURRENTLY IF EXISTS himoto.management_shift_reports_date_updated_idx;
--   DROP INDEX CONCURRENTLY IF EXISTS himoto.management_contract_notifications_active_idx;
--   DROP INDEX CONCURRENTLY IF EXISTS himoto.management_report_deliveries_active_idx;

CREATE INDEX CONCURRENTLY IF NOT EXISTS management_contract_payments_order_idx
ON himoto.management_contract_payments (order_id, transaction_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS management_shift_reports_date_updated_idx
ON himoto.management_shift_reports (report_date DESC, updated_at DESC, id DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS management_contract_notifications_active_idx
ON himoto.management_contract_notifications (created_at, id)
WHERE status IN ('pending', 'sending', 'retracting');

CREATE INDEX CONCURRENTLY IF NOT EXISTS management_report_deliveries_active_idx
ON himoto.management_report_deliveries (updated_at DESC, delivery_key)
WHERE status IN ('pending', 'sending');
