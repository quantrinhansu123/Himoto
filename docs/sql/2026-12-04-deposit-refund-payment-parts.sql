BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE himoto.management_deposit_refund_requests ADD COLUMN IF NOT EXISTS payment_parts jsonb;
COMMIT;
