import 'server-only';
import { ownerDatabase } from './himoto-database';

// Provision call-queue tables on the owner connection; RLS + REVOKE ALL FROM PUBLIC
// guarantees no scoped role can read or mutate call queues directly without passing
// through authenticated permission-checked server handlers.
const CALL_QUEUE_SCHEMA = `
CREATE TABLE IF NOT EXISTS himoto.management_call_campaigns (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL DEFAULT 'winback',
  name text NOT NULL,
  store_id bigint,
  filter_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS himoto.management_call_assignments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  campaign_id bigint NOT NULL REFERENCES himoto.management_call_campaigns(id) ON DELETE CASCADE,
  customer_id bigint NOT NULL,
  order_id bigint,
  store_id bigint,
  assigned_staff_id bigint NOT NULL,
  queue_status text NOT NULL DEFAULT 'pending',
  last_outcome text NOT NULL DEFAULT '',
  last_note text NOT NULL DEFAULT '',
  next_call_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0,
  last_dialed_at timestamptz,
  last_called_at timestamptz,
  customer_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS himoto.management_call_due_locks (
  order_id bigint PRIMARY KEY,
  store_id bigint,
  assigned_staff_id bigint,
  locked_by bigint,
  locked_until timestamptz,
  next_call_at timestamptz,
  last_outcome text NOT NULL DEFAULT '',
  last_note text NOT NULL DEFAULT '',
  last_called_by bigint,
  last_called_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS himoto.management_call_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  target_kind text NOT NULL,
  assignment_id bigint REFERENCES himoto.management_call_assignments(id) ON DELETE SET NULL,
  customer_id bigint,
  order_id bigint,
  store_id bigint,
  staff_id bigint NOT NULL,
  call_mode text NOT NULL DEFAULT 'sim',
  provider_call_id text,
  dialed_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  ended_at timestamptz,
  duration_sec integer,
  disposition text NOT NULL DEFAULT 'dialed_sim',
  outcome_status text NOT NULL DEFAULT '',
  promised_date date,
  next_call_at timestamptz,
  staff_note text NOT NULL DEFAULT '',
  device_info text NOT NULL DEFAULT '',
  recording_s3_key text,
  ai_status text NOT NULL DEFAULT 'skipped',
  ai_transcript text,
  ai_summary text,
  ai_suggested_json jsonb,
  risk_flag boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS call_assignments_active_customer_uidx
  ON himoto.management_call_assignments(customer_id)
  WHERE queue_status IN ('pending', 'callback', 'no_answer');

CREATE INDEX IF NOT EXISTS call_assignments_staff_status_idx
  ON himoto.management_call_assignments(assigned_staff_id, queue_status, next_call_at NULLS LAST, id);

CREATE INDEX IF NOT EXISTS call_assignments_campaign_idx
  ON himoto.management_call_assignments(campaign_id, queue_status);

CREATE INDEX IF NOT EXISTS call_due_locks_assigned_idx
  ON himoto.management_call_due_locks(assigned_staff_id, next_call_at);

CREATE INDEX IF NOT EXISTS call_logs_staff_dialed_idx
  ON himoto.management_call_logs(staff_id, dialed_at DESC);

CREATE INDEX IF NOT EXISTS call_logs_assignment_idx
  ON himoto.management_call_logs(assignment_id, created_at DESC);

CREATE INDEX IF NOT EXISTS call_logs_order_idx
  ON himoto.management_call_logs(order_id, created_at DESC);

ALTER TABLE himoto.management_call_logs ADD COLUMN IF NOT EXISTS recording_consent_at timestamptz;
ALTER TABLE himoto.management_call_logs ADD COLUMN IF NOT EXISTS result_request_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS call_logs_result_request_idx
  ON himoto.management_call_logs(staff_id,result_request_id) WHERE result_request_id IS NOT NULL;

ALTER TABLE himoto.management_call_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE himoto.management_call_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE himoto.management_call_due_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE himoto.management_call_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON himoto.management_call_campaigns,
  himoto.management_call_assignments,
  himoto.management_call_due_locks,
  himoto.management_call_logs FROM PUBLIC;
`;

let ready: Promise<void> | undefined;

export function ensureCallQueueSchema(): Promise<void> {
  if (ready) return ready;
  ready = initialize().catch((error) => {
    ready = undefined;
    throw error;
  });
  return ready;
}

async function initialize() {
  const existing = (
    await ownerDatabase.query(
      `SELECT to_regclass('himoto.management_call_campaigns') AS campaigns,
        to_regclass('himoto.management_call_assignments') AS assignments,
        to_regclass('himoto.management_call_due_locks') AS due_locks,
        to_regclass('himoto.management_call_logs') AS logs,
        to_regclass('himoto.call_logs_result_request_idx') AS result_index,
        EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('himoto.management_call_logs')
          AND attname='recording_consent_at' AND NOT attisdropped) AS can_record`,
    )
  ).rows[0];
  if (existing?.campaigns && existing?.assignments && existing?.due_locks && existing?.logs && existing?.result_index && existing?.can_record) return;
  const client = await ownerDatabase.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout='10s'");
    await client.query('SELECT pg_advisory_xact_lock(73412, 601201)');
    await client.query(CALL_QUEUE_SCHEMA);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
