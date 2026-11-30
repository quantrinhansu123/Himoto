BEGIN;

CREATE OR REPLACE FUNCTION himoto.contract_telegram_cross_store(target_order bigint, target_store numeric)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN target_order::text = current_setting('himoto.telegram_order_id', true)
    THEN EXISTS (
      SELECT 1
      FROM himoto.management_account_access a
      JOIN himoto.users u ON u.id = a.user_id
      JOIN himoto.stores home ON home.id = a.store_id
      JOIN himoto.orders o ON o.id = target_order AND o.store_id = target_store
      JOIN himoto.stores branch ON branch.id = o.store_id
      WHERE a.user_id = himoto.access_actor()
        AND a.enabled AND a.scope_all_operations
        AND a.access_role = 'ownership_manager' AND NOT a.scope_all
        AND a.store_id::text = current_setting('himoto.store_id', true)
        AND home.kind = 'lease_to_own'
        AND u.status = 'active' AND u.deleted_at IS NULL
        AND o.deleted_at IS NULL
        AND COALESCE(o.draft_payload #>> '{legacy_migration,sourceStoreId}', '') <> '30'
        AND (branch.kind = 'lease_to_own' OR
          COALESCE(NULLIF(o.order_type, ''), o.draft_payload #>> '{management_composer,rental_type}') IN ('ownership', 'ownership_cd'))
    ) ELSE false END;
$$;

REVOKE ALL ON FUNCTION himoto.contract_telegram_cross_store(bigint, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION himoto.contract_telegram_cross_store(bigint, numeric) TO himoto_scoped;

ALTER POLICY contract_notification_scope ON himoto.management_contract_notifications
  USING (himoto.access_store(store_id) OR himoto.contract_telegram_cross_store(order_id, store_id))
  WITH CHECK (himoto.access_store(store_id) OR himoto.contract_telegram_cross_store(order_id, store_id));

COMMIT;
