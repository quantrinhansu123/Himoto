BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE himoto.management_account_access ADD COLUMN IF NOT EXISTS scope_all_revenue boolean NOT NULL DEFAULT false;
COMMIT;
