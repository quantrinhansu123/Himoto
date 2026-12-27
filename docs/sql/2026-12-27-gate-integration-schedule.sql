-- Gate himoto.run_integration_schedule() so Supabase pg_cron does NOT invoke
-- POST /api/cron/integrations every 5 seconds when all Telegram queues are empty.
--
-- Behaviour:
--   1. Whenever any Telegram contract/transfer/battery notice OR retraction OR
--      shift/report delivery is pending/sending/retracting (and due), dispatch IMMEDIATELY (5s cadence).
--   2. When all Telegram queues are idle, dispatch once every 60 seconds during Vietnam
--      operating hours (05:00-23:59) and once every 5 minutes overnight (00:00-04:59)
--      for shift reminders.
--   Result: >90% reduction in idle Vercel invocations & DB lease writes while keeping
--   <=5s responsiveness whenever real Telegram work is queued.
--
-- Rollback: restore the original function from backup-run_integration_schedule-20261227.sql
-- or docs/sql/2026-10-17-cloud-integration-scheduler.sql.

CREATE OR REPLACE FUNCTION himoto.run_integration_schedule()
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'himoto', 'net', 'vault'
AS $function$
DECLARE
  job himoto.management_integration_schedule%ROWTYPE;
  response net._http_response%ROWTYPE;
  result jsonb;
  token text;
  request_id bigint;
  failure text;
  proof_time text;
  proof_nonce text;
  proof_signature text;
  has_telegram_work boolean := false;
  vn_hour integer;
  idle_gap interval;
BEGIN
  SELECT * INTO job FROM himoto.management_integration_schedule WHERE singleton=true FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR NOT job.enabled THEN RETURN NULL; END IF;
  IF job.last_request_id IS NOT NULL AND job.last_response_id IS DISTINCT FROM job.last_request_id THEN
    SELECT * INTO response FROM net._http_response WHERE id=job.last_request_id;
    IF NOT FOUND THEN
      IF job.last_dispatched_at > clock_timestamp() - interval '70 seconds' THEN RETURN NULL; END IF;
      failure := 'HTTP_TIMEOUT';
    ELSE
      BEGIN result := response.content::jsonb; EXCEPTION WHEN others THEN result := NULL; END;
      IF response.timed_out OR response.error_msg IS NOT NULL THEN failure := 'HTTP_FAILED';
      ELSIF response.status_code IS DISTINCT FROM 200 OR result->>'status' IS DISTINCT FROM 'success' THEN failure := 'HTTP_REJECTED';
      ELSIF COALESCE((result->'gps'->>'attempted')::integer,0) > 0 AND COALESCE((result->'gps'->>'succeeded')::integer,0) = 0 THEN failure := 'GPS_SYNC_FAILED';
      END IF;
    END IF;
    UPDATE himoto.management_integration_schedule
      SET last_response_id=job.last_request_id, last_response_at=clock_timestamp(),
          last_http_status=response.status_code, last_error_code=failure,
          next_attempt_at=CASE WHEN failure IS NOT NULL THEN clock_timestamp()+interval '30 seconds' END,
          enabled=CASE WHEN response.status_code IN (401,403) THEN false ELSE enabled END,
          updated_at=clock_timestamp()
      WHERE singleton=true RETURNING * INTO job;
    IF NOT job.enabled OR failure IS NOT NULL THEN RETURN NULL; END IF;
  END IF;
  IF job.next_attempt_at > clock_timestamp() OR job.last_dispatched_at > clock_timestamp() - interval '4 seconds' THEN RETURN NULL; END IF;

  -- Cheaply check if any Telegram delivery or retraction is due right now (each branch uses a partial/btree index).
  SELECT (
    EXISTS (
      SELECT 1 FROM himoto.management_contract_notifications n
      WHERE n.status IN ('pending','sending','retracting')
      LIMIT 1
    )
    OR EXISTS (
      SELECT 1 FROM himoto.management_contract_notifications n
      WHERE (n.retraction->>'state') IN ('pending','processing')
      LIMIT 1
    )
    OR EXISTS (
      SELECT 1 FROM himoto.management_report_deliveries d
      WHERE d.status IN ('pending','sending')
        AND d.suppressed_at IS NULL
        AND (d.telegram_retry_at IS NULL OR d.telegram_retry_at <= clock_timestamp())
      LIMIT 1
    )
  ) INTO has_telegram_work;

  IF NOT has_telegram_work THEN
    vn_hour := EXTRACT(HOUR FROM (clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh'))::integer;
    idle_gap := CASE WHEN vn_hour < 5 THEN interval '5 minutes' ELSE interval '60 seconds' END;
    IF job.last_dispatched_at IS NOT NULL AND job.last_dispatched_at > clock_timestamp() - idle_gap THEN
      RETURN NULL;
    END IF;
  END IF;

  SELECT decrypted_secret INTO token FROM vault.decrypted_secrets WHERE id=job.secret_id;
  IF token IS NULL OR token !~ '^[a-f0-9]{64}$' THEN
    UPDATE himoto.management_integration_schedule
      SET enabled=false, last_error_code='SECRET_MISSING', updated_at=clock_timestamp()
      WHERE singleton=true;
    RETURN NULL;
  END IF;
  proof_time := floor(extract(epoch FROM clock_timestamp()))::bigint::text;
  proof_nonce := gen_random_uuid()::text;
  proof_signature := encode(extensions.hmac('himoto-scheduler-v1:POST:/api/cron/integrations:'||proof_time||':'||proof_nonce,token,'sha256'),'hex');
  request_id := net.http_post(
    url:='https://himoto.vercel.app/api/cron/integrations',
    headers:=jsonb_build_object('Content-Type','application/json','Authorization','Himoto-Scheduler '||proof_time||':'||proof_nonce||':'||proof_signature),
    body:='{"source":"supabase-cron"}'::jsonb,
    timeout_milliseconds:=55000
  );
  UPDATE himoto.management_integration_schedule
    SET last_request_id=request_id, last_dispatched_at=clock_timestamp(), updated_at=clock_timestamp()
    WHERE singleton=true;
  RETURN request_id;
END;
$function$;
