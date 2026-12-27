-- Run as one statement outside a transaction. Matches persistGpsMotionHistory.
-- Keep id as the tie-breaker when two observations have the same provider timestamp.
-- Rollback if needed: DROP INDEX CONCURRENTLY IF EXISTS himoto.gps_motion_device_recorded_idx;
CREATE INDEX CONCURRENTLY IF NOT EXISTS gps_motion_device_recorded_idx
ON himoto.management_gps_status_events (gps_device_id, provider_recorded_at DESC, id DESC)
WHERE event_kind = 'motion' AND provider_recorded_at IS NOT NULL;
