BEGIN;
SET LOCAL lock_timeout = '5s';
-- Existing records and clients without request IDs remain valid.
ALTER TABLE himoto.staff_attendance_explanations
  ADD COLUMN IF NOT EXISTS client_request_id uuid,
  ADD COLUMN IF NOT EXISTS client_request_hash text;
CREATE UNIQUE INDEX IF NOT EXISTS attendance_explanations_request_once
  ON himoto.staff_attendance_explanations (requested_by, client_request_id)
  WHERE client_request_id IS NOT NULL;
COMMIT;
