-- Allow the assigned ownership manager to issue receipts as part of finalizing a draft.
CREATE OR REPLACE FUNCTION himoto.ownership_manager_draft_receipt(
  target_order bigint, target_store bigint, actor bigint, target_type text,
  target_name text, target_status text, target_object_type text, target_object_id bigint
)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog, himoto
AS $$
  SELECT himoto.is_scoped_ownership_manager(NULLIF(current_setting('himoto.store_id', true), '')::bigint)
    AND actor = himoto.access_actor()
    AND target_type = 'in'
    AND target_name IN ('order:deposit', 'order:rental_fees')
    AND target_status = 'approved'
    AND target_object_type = 'order'
    AND target_object_id = target_order
    AND EXISTS (
      SELECT 1 FROM himoto.orders o
      WHERE o.id = target_order AND o.store_id = target_store
        AND o.deleted_at IS NULL AND o.order_status = 'draft'
    );
$$;
REVOKE ALL ON FUNCTION himoto.ownership_manager_draft_receipt(bigint,bigint,bigint,text,text,text,text,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION himoto.ownership_manager_draft_receipt(bigint,bigint,bigint,text,text,text,text,bigint) TO himoto_scoped;

ALTER POLICY management_scoped_insert ON himoto.transactions WITH CHECK (
  himoto.access_order_store(store_id)
  OR himoto.ownership_manager_draft_receipt(order_id,store_id,user_id,type::text,name,status::text,object_type::text,object_id)
);
ALTER POLICY ownership_manager_local_insert ON himoto.transactions WITH CHECK (
  NOT himoto.is_scoped_ownership_manager(NULLIF(current_setting('himoto.store_id', true), '')::bigint)
  OR himoto.access_store(store_id)
  OR himoto.ownership_manager_draft_receipt(order_id,store_id,user_id,type::text,name,status::text,object_type::text,object_id)
);
ALTER POLICY management_scoped_read ON himoto.transactions USING (
  himoto.access_store(store_id)
  OR store_id = ANY ((SELECT himoto.ownership_customer_source_store_ids())::bigint[])
  OR himoto.ownership_manager_draft_receipt(order_id,store_id,user_id,type::text,name,status::text,object_type::text,object_id)
);
