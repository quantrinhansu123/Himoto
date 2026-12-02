BEGIN;
UPDATE himoto.management_account_access
SET permissions = permissions || '["revenue.read"]'::jsonb
WHERE access_role = 'branch_manager'
  AND enabled
  AND (scope_all OR store_id IS NOT NULL)
  AND NOT (permissions ? 'revenue.read');
COMMIT;
