BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS himoto.staff_shift_registration_week_states (
  week_start date PRIMARY KEY CHECK (extract(isodow FROM week_start)=1),
  mode text NOT NULL CHECK (mode IN ('auto','open','locked')),
  actor_id bigint REFERENCES himoto.users(id),
  reason text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS himoto.staff_shift_registration_week_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  week_start date NOT NULL,
  mode text NOT NULL,
  actor_id bigint REFERENCES himoto.users(id),
  reason text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
-- Preserve existing locks and freeze every historical week, even empty ones.
INSERT INTO himoto.staff_shift_registration_week_states(week_start,mode,actor_id,reason)
SELECT week_start,'locked',locked_by,'Migrated existing lock'
FROM himoto.staff_shift_registration_week_locks ON CONFLICT DO NOTHING;
INSERT INTO himoto.staff_shift_registration_week_states(week_start,mode,reason)
SELECT d::date,'locked','Historical week frozen at migration'
FROM generate_series(DATE '1999-12-27', date_trunc('week',now() AT TIME ZONE 'Asia/Ho_Chi_Minh')-interval '7 days',interval '7 days') d
ON CONFLICT DO NOTHING;
INSERT INTO himoto.staff_shift_registration_week_audit(week_start,mode,actor_id,reason)
SELECT s.week_start,s.mode,s.actor_id,s.reason FROM himoto.staff_shift_registration_week_states s
WHERE NOT EXISTS (SELECT 1 FROM himoto.staff_shift_registration_week_audit a WHERE a.week_start=s.week_start);
CREATE TABLE IF NOT EXISTS himoto.staff_shift_registration_grants (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  staff_id bigint NOT NULL REFERENCES himoto.staff_profiles(id),
  store_id bigint NOT NULL REFERENCES himoto.stores(id),
  week_start date NOT NULL CHECK (extract(isodow FROM week_start)=1),
  work_date date CHECK (work_date >= week_start AND work_date < week_start+7),
  confirmed_by text NOT NULL CHECK (length(trim(confirmed_by)) BETWEEN 1 AND 200),
  channel text NOT NULL CHECK (length(trim(channel)) BETWEEN 1 AND 200),
  note text NOT NULL CHECK (length(trim(note)) BETWEEN 1 AND 2000),
  granted_by bigint NOT NULL REFERENCES himoto.users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
  used_at timestamptz,
  used_by bigint REFERENCES himoto.users(id),
  used_work_date date,
  used_revision bigint,
  revoked_at timestamptz,
  revoked_by bigint REFERENCES himoto.users(id),
  CHECK (expires_at > granted_at),
  CHECK (NOT (used_at IS NOT NULL AND revoked_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS shift_registration_grants_available
ON himoto.staff_shift_registration_grants(staff_id,store_id,week_start,work_date,expires_at)
WHERE used_at IS NULL AND revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS shift_registration_grants_range
ON himoto.staff_shift_registration_grants(week_start,store_id);
ALTER TABLE himoto.staff_shift_registration_week_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE himoto.staff_shift_registration_week_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE himoto.staff_shift_registration_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON himoto.staff_shift_registration_week_states,himoto.staff_shift_registration_week_audit,himoto.staff_shift_registration_grants FROM PUBLIC,anon,authenticated,himoto_scoped;
GRANT SELECT ON himoto.staff_shift_registration_week_states TO himoto_scoped;
GRANT SELECT,UPDATE ON himoto.staff_shift_registration_grants TO himoto_scoped;
DROP POLICY IF EXISTS registration_state_read ON himoto.staff_shift_registration_week_states;
CREATE POLICY registration_state_read ON himoto.staff_shift_registration_week_states FOR SELECT TO himoto_scoped USING (current_setting('himoto.operation',true)='duty_roster');
DROP POLICY IF EXISTS registration_grant_scope ON himoto.staff_shift_registration_grants;
CREATE POLICY registration_grant_scope ON himoto.staff_shift_registration_grants TO himoto_scoped
USING (current_setting('himoto.operation',true)='duty_roster' AND himoto.access_store(store_id))
WITH CHECK (current_setting('himoto.operation',true)='duty_roster' AND himoto.access_store(store_id));
COMMIT;
