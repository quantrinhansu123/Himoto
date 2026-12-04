-- Additive rich notification inbox, push preferences, expanded delivery kinds, and mobile error telemetry.
-- Owner connection only. Idempotent and safe to re-run; no operational records are modified.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

-- 1. Device notification preferences (lockscreen privacy & per-category mute list).
ALTER TABLE himoto.management_mobile_push_devices
  ADD COLUMN IF NOT EXISTS preferences jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE connamespace = 'himoto'::regnamespace
      AND conname = 'management_mobile_push_devices_preferences_check'
  ) THEN
    ALTER TABLE himoto.management_mobile_push_devices
      ADD CONSTRAINT management_mobile_push_devices_preferences_check
      CHECK (jsonb_typeof(preferences) = 'object');
  END IF;
END $$;

-- 2. Expand push delivery kind column & CHECK constraint to support all notification kinds (including gps_alert & shifts).
ALTER TABLE himoto.management_mobile_push_deliveries
  ALTER COLUMN kind TYPE varchar(32);

ALTER TABLE himoto.management_mobile_push_deliveries
  DROP CONSTRAINT IF EXISTS management_mobile_push_deliveries_kind_check;

ALTER TABLE himoto.management_mobile_push_deliveries
  ADD CONSTRAINT management_mobile_push_deliveries_kind_check
  CHECK (kind IN (
    'transfer',
    'due',
    'overdue',
    'approval',
    'approval_result',
    'gps_alert',
    'shift_schedule',
    'shift_reminder',
    'deposit_refund',
    'activity',
    'test'
  ));

-- 3. Per-user rich notification inbox (timeline feed, read/unread state, deep-link metadata).
CREATE TABLE IF NOT EXISTS himoto.management_mobile_notifications (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES himoto.users(id) ON DELETE CASCADE,
  kind varchar(32) NOT NULL CHECK (kind IN (
    'transfer',
    'due',
    'overdue',
    'approval',
    'approval_result',
    'gps_alert',
    'shift_schedule',
    'shift_reminder',
    'deposit_refund',
    'activity',
    'test'
  )),
  category varchar(24) NOT NULL CHECK (category IN ('shift', 'contract', 'transfer', 'deposit_refund', 'gps')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 240),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  dedupe_key text CHECK (dedupe_key IS NULL OR length(dedupe_key) BETWEEN 1 AND 240),
  target_screen varchar(48),
  target_params jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(target_params) = 'object'),
  priority varchar(12) NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'high')),
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS management_mobile_notifications_user_feed
  ON himoto.management_mobile_notifications (user_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS management_mobile_notifications_user_unread
  ON himoto.management_mobile_notifications (user_id)
  WHERE read_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS management_mobile_notifications_user_dedupe
  ON himoto.management_mobile_notifications (user_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;

ALTER TABLE himoto.management_mobile_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON himoto.management_mobile_notifications FROM PUBLIC, anon, authenticated, himoto_scoped;
REVOKE ALL ON SEQUENCE himoto.management_mobile_notifications_id_seq FROM PUBLIC, anon, authenticated, himoto_scoped;

-- 4. Client crash & error telemetry table (Admin read-only viewer).
CREATE TABLE IF NOT EXISTS himoto.management_mobile_client_errors (
  id bigserial PRIMARY KEY,
  user_id bigint REFERENCES himoto.users(id) ON DELETE SET NULL,
  store_id bigint,
  platform varchar(16) NOT NULL CHECK (platform IN ('android', 'ios', 'web')),
  app_version varchar(32) NOT NULL CHECK (length(app_version) BETWEEN 1 AND 32),
  os_version varchar(64),
  device_model varchar(128),
  screen varchar(160),
  source varchar(32) NOT NULL CHECK (source IN ('error_boundary', 'unhandled_js', 'unhandled_rejection', 'api_error')),
  message text NOT NULL CHECK (length(message) BETWEEN 1 AND 1000),
  stack text CHECK (stack IS NULL OR length(stack) <= 4000),
  context jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(context) = 'object'),
  fingerprint char(64) NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS management_mobile_client_errors_recent
  ON himoto.management_mobile_client_errors (created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS management_mobile_client_errors_fingerprint
  ON himoto.management_mobile_client_errors (fingerprint, created_at DESC);

ALTER TABLE himoto.management_mobile_client_errors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON himoto.management_mobile_client_errors FROM PUBLIC, anon, authenticated, himoto_scoped;
REVOKE ALL ON SEQUENCE himoto.management_mobile_client_errors_id_seq FROM PUBLIC, anon, authenticated, himoto_scoped;

COMMIT;
