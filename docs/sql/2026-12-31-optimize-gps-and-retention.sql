-- 2026-12-31 Optimize GPS & Integration pg_cron cadences + 30-day rolling GPS telemetry retention
-- Preserves <10m live continuity (stopped_since / GPS_SYNC_STALE_MS) and immediate 5s Telegram delivery.

CREATE OR REPLACE FUNCTION himoto.run_gps_schedule(lane text)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'himoto', 'net', 'vault'
AS $function$
DECLARE
  job himoto.management_gps_job_schedule%ROWTYPE;
  response net._http_response%ROWTYPE;
  settings himoto.management_integration_schedule%ROWTYPE;
  result jsonb;token text;request_id bigint;failure text;
  proof_time text;proof_nonce text;proof_signature text;endpoint text;
  vn_hour integer;
  live_gap interval;
  history_gap interval;
  has_webhooks boolean := false;
BEGIN
  IF lane NOT IN('gps-live','gps-history') THEN RETURN NULL; END IF;
  SELECT * INTO settings FROM himoto.management_integration_schedule WHERE singleton=true;
  IF NOT FOUND OR NOT settings.enabled THEN RETURN NULL; END IF;
  SELECT * INTO job FROM himoto.management_gps_job_schedule WHERE management_gps_job_schedule.job=lane FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR NOT job.enabled THEN RETURN NULL; END IF;
  IF job.last_request_id IS NOT NULL AND job.last_response_id IS DISTINCT FROM job.last_request_id THEN
    SELECT * INTO response FROM net._http_response WHERE id=job.last_request_id;
    IF NOT FOUND THEN
      IF job.last_dispatched_at>clock_timestamp()-interval '70 seconds' THEN RETURN NULL; END IF;
      failure:='HTTP_TIMEOUT';
    ELSE
      BEGIN result:=response.content::jsonb; EXCEPTION WHEN others THEN result:=NULL; END;
      IF response.timed_out OR response.error_msg IS NOT NULL THEN failure:='HTTP_FAILED';
      ELSIF response.status_code IS DISTINCT FROM 200 OR result->>'status' IS DISTINCT FROM 'success' THEN failure:='HTTP_REJECTED';
      ELSIF lane='gps-live' AND COALESCE((result->'gps'->>'attempted')::integer,0)>0
        AND COALESCE((result->'gps'->>'succeeded')::integer,0)=0 THEN failure:='GPS_SYNC_FAILED';
      END IF;
    END IF;
    UPDATE himoto.management_gps_job_schedule SET last_response_id=job.last_request_id,last_response_at=clock_timestamp(),
      last_http_status=response.status_code,last_error_code=failure,
      next_attempt_at=CASE WHEN failure IS NOT NULL THEN clock_timestamp()+interval '30 seconds' END,
      enabled=CASE WHEN response.status_code IN(401,403) THEN false ELSE enabled END
      WHERE management_gps_job_schedule.job=lane RETURNING * INTO job;
    IF NOT job.enabled OR failure IS NOT NULL THEN RETURN NULL; END IF;
  END IF;
  IF job.next_attempt_at>clock_timestamp() OR job.last_dispatched_at>clock_timestamp()-interval '4 seconds' THEN RETURN NULL; END IF;

  vn_hour := EXTRACT(HOUR FROM (clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh'))::integer;
  -- Daytime 06:00-22:59 VN: 60s live / 3m history; Overnight 23:00-05:59 VN: 5m live (<10m stale limit) / 15m history.
  live_gap := CASE WHEN vn_hour >= 6 AND vn_hour < 23 THEN interval '60 seconds' ELSE interval '5 minutes' END;
  history_gap := CASE WHEN vn_hour >= 6 AND vn_hour < 23 THEN interval '3 minutes' ELSE interval '15 minutes' END;

  IF lane='gps-live' THEN
    IF job.last_dispatched_at IS NOT NULL AND job.last_dispatched_at > clock_timestamp() - LEAST(live_gap, interval '55 seconds') THEN
      RETURN NULL;
    END IF;
    IF NOT EXISTS(SELECT 1 FROM himoto.management_gps_accounts a
      WHERE a.enabled AND (a.last_attempt_at IS NULL OR a.last_attempt_at < clock_timestamp() - live_gap)
        AND (a.sync_lease_until IS NULL OR a.sync_lease_until < clock_timestamp())
        AND (a.next_attempt_at IS NULL OR a.next_attempt_at <= clock_timestamp())) THEN
      RETURN NULL;
    END IF;
  END IF;

  IF lane='gps-history' THEN
    IF NOT EXISTS(SELECT 1 FROM himoto.management_gps_event_channels c
      JOIN himoto.management_gps_accounts a ON a.id=c.account_id AND a.enabled
      WHERE c.motion_enabled OR c.alarms_enabled OR c.webhook_enabled) THEN
      RETURN NULL;
    END IF;
    SELECT EXISTS(
      SELECT 1 FROM himoto.management_gps_webhook_receipts w
      WHERE w.status IN('pending','awaiting_device') AND w.next_attempt_at <= clock_timestamp()
      LIMIT 1
    ) INTO has_webhooks;
    IF NOT has_webhooks THEN
      IF job.last_dispatched_at IS NOT NULL AND job.last_dispatched_at > clock_timestamp() - history_gap THEN
        RETURN NULL;
      END IF;
      IF NOT EXISTS(SELECT 1 FROM himoto.management_gps_history_cursors c
        JOIN himoto.management_gps_accounts a ON a.id=c.account_id AND a.enabled
        JOIN himoto.management_gps_event_channels s ON s.account_id=a.id
        WHERE c.next_attempt_at <= clock_timestamp()
          AND a.session_expires_at > clock_timestamp() + interval '10 seconds'
          AND a.last_success_at > clock_timestamp() - interval '15 minutes'
          AND (a.sync_lease_until IS NULL OR a.sync_lease_until <= clock_timestamp())
          AND (a.last_attempt_at IS NULL OR a.last_attempt_at <= clock_timestamp() - interval '15 seconds')
          AND (s.history_pause_until IS NULL OR s.history_pause_until <= clock_timestamp())
          AND (s.history_next_request_at IS NULL OR s.history_next_request_at <= clock_timestamp())
          AND (c.stream='motion' AND s.motion_enabled OR c.stream='alarms' AND s.alarms_enabled)
        LIMIT 1) THEN
        RETURN NULL;
      END IF;
    END IF;
  END IF;

  SELECT decrypted_secret INTO token FROM vault.decrypted_secrets WHERE id=settings.secret_id;
  IF token IS NULL OR token!~'^[a-f0-9]{64}$' THEN
    UPDATE himoto.management_gps_job_schedule SET enabled=false,last_error_code='SECRET_MISSING' WHERE management_gps_job_schedule.job=lane;
    RETURN NULL;
  END IF;
  endpoint:='/api/cron/'||lane;
  proof_time:=floor(extract(epoch FROM clock_timestamp()))::bigint::text;
  proof_nonce:=gen_random_uuid()::text;
  proof_signature:=encode(extensions.hmac('himoto-scheduler-v1:POST:'||endpoint||':'||proof_time||':'||proof_nonce,token,'sha256'),'hex');
  request_id:=net.http_post(url:='https://himoto.vercel.app'||endpoint,
    headers:=jsonb_build_object('Content-Type','application/json','Authorization','Himoto-Scheduler '||proof_time||':'||proof_nonce||':'||proof_signature),
    body:='{"source":"supabase-cron"}'::jsonb,timeout_milliseconds:=55000);
  UPDATE himoto.management_gps_job_schedule SET last_request_id=request_id,last_dispatched_at=clock_timestamp() WHERE management_gps_job_schedule.job=lane;
  RETURN request_id;
END;
$function$;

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
    idle_gap := CASE WHEN vn_hour < 5 THEN interval '5 minutes' ELSE interval '3 minutes' END;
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

-- Safe bounded 30-day rolling GPS telemetry retention (called hourly inside cleanup job, max 25k rows/run to keep locks & WAL tiny).
CREATE OR REPLACE FUNCTION himoto.cleanup_gps_retention(retention_days integer DEFAULT 30, batch_limit integer DEFAULT 25000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'himoto'
AS $function$
DECLARE
  deleted_events integer := 0;
  deleted_positions integer := 0;
  cutoff timestamptz := now() - make_interval(days => GREATEST(retention_days, 14));
BEGIN
  WITH doomed AS (
    SELECT ctid FROM himoto.management_gps_status_events
    WHERE observed_at < cutoff
    LIMIT GREATEST(batch_limit, 1000)
  )
  DELETE FROM himoto.management_gps_status_events e
  USING doomed d
  WHERE e.ctid = d.ctid;
  GET DIAGNOSTICS deleted_events = ROW_COUNT;

  WITH doomed AS (
    SELECT ctid FROM himoto.gps_positions
    WHERE received_at < (cutoff AT TIME ZONE 'UTC')
    LIMIT GREATEST(batch_limit, 1000)
  )
  DELETE FROM himoto.gps_positions p
  USING doomed d
  WHERE p.ctid = d.ctid;
  GET DIAGNOSTICS deleted_positions = ROW_COUNT;

  RETURN jsonb_build_object('deleted_events', deleted_events, 'deleted_positions', deleted_positions, 'cutoff', cutoff);
END;
$function$;

-- Reduce pg_cron tick noise: live every 30s, history every 1m ('* * * * *'); wire GPS retention into hourly cleanup.
SELECT cron.alter_job(10, schedule => '30 seconds');
SELECT cron.alter_job(11, schedule => '* * * * *');
SELECT cron.alter_job(2, command => $$DELETE FROM cron.job_run_details WHERE jobid IN(SELECT jobid FROM cron.job WHERE jobname IN('himoto-integrations-5s','himoto-integration-log-cleanup','himoto-gps-live-5s','himoto-gps-history-5s')) AND end_time<now()-interval '1 day'; SELECT himoto.cleanup_gps_retention(30, 25000);$$);
