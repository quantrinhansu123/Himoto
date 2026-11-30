ALTER POLICY management_scoped_read ON himoto.orders USING (
  himoto.access_store(store_id)
  OR store_id = ANY ((SELECT himoto.ownership_customer_source_store_ids())::bigint[])
  OR (SELECT himoto.is_scoped_ownership_manager(NULLIF(current_setting('himoto.store_id', true), '')::bigint))
);
ALTER POLICY management_scoped_update ON himoto.orders USING (
  himoto.access_order_store(store_id)
  OR (SELECT himoto.is_scoped_ownership_manager(NULLIF(current_setting('himoto.store_id', true), '')::bigint))
) WITH CHECK (
  himoto.access_order_store(store_id)
  OR (SELECT himoto.is_scoped_ownership_manager(NULLIF(current_setting('himoto.store_id', true), '')::bigint))
);
ALTER POLICY ownership_manager_local_update ON himoto.orders USING (true) WITH CHECK (true);
