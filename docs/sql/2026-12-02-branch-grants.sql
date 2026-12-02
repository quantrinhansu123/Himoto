BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE himoto.management_account_access ADD COLUMN IF NOT EXISTS store_grants jsonb NOT NULL DEFAULT '{}'::jsonb;
COMMIT;
