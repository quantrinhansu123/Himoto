BEGIN;
ALTER TABLE himoto.management_report_deliveries
  DROP CONSTRAINT IF EXISTS management_report_deliveries_route_check;
ALTER TABLE himoto.management_report_deliveries
  ADD CONSTRAINT management_report_deliveries_route_check
  CHECK (route IN ('store', 'ownership_new', 'ownership_renewal'));
COMMIT;
