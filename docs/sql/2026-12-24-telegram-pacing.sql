BEGIN;
SET LOCAL lock_timeout='3s';

ALTER TABLE himoto.management_report_deliveries
  ADD COLUMN IF NOT EXISTS delivery_review jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS telegram_retry_at timestamptz;

-- All topics and both workers share a group limit. No tokens, text or files.
CREATE TABLE IF NOT EXISTS himoto.management_telegram_chat_pacing (
  chat_id text PRIMARY KEY,
  expires timestamptz[] NOT NULL DEFAULT '{}',
  blocked_until timestamptz,
  CHECK (cardinality(expires) <= 20)
);
ALTER TABLE himoto.management_telegram_chat_pacing ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON himoto.management_telegram_chat_pacing FROM PUBLIC, anon, authenticated, himoto_scoped;

-- Reserve before a POST. A failed or ambiguous request ages out naturally.
-- The row lock is released before any media work or network I/O.
CREATE OR REPLACE FUNCTION himoto.reserve_telegram_messages(group_id text, items integer, cooldown integer)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  slots timestamptz[];
  blocked timestamptz;
  stamp timestamptz;
  excess integer;
BEGIN
  IF group_id IS NULL OR items IS NULL OR items NOT BETWEEN 0 AND 10 OR cooldown IS NULL OR cooldown < 0 THEN
    RAISE EXCEPTION 'Invalid Telegram reservation';
  END IF;
  INSERT INTO himoto.management_telegram_chat_pacing(chat_id) VALUES(group_id) ON CONFLICT DO NOTHING;
  SELECT expires,blocked_until INTO STRICT slots,blocked
    FROM himoto.management_telegram_chat_pacing WHERE chat_id=group_id FOR UPDATE;
  stamp := clock_timestamp();
  slots := ARRAY(SELECT t FROM unnest(slots) AS t WHERE t>stamp ORDER BY t);
  IF cooldown>0 THEN
    blocked := greatest(blocked, stamp + make_interval(secs=>cooldown));
    UPDATE himoto.management_telegram_chat_pacing SET blocked_until=blocked WHERE chat_id=group_id;
  END IF;
  excess := cardinality(slots)+items-20;
  IF excess>0 THEN blocked := greatest(blocked,slots[excess]); END IF;
  IF blocked>stamp THEN RETURN ceil(extract(epoch FROM blocked-stamp))::integer; END IF;
  IF items>0 THEN
    UPDATE himoto.management_telegram_chat_pacing
      SET expires=slots || array_fill(stamp+interval '60 seconds',ARRAY[items]), blocked_until=NULL
      WHERE chat_id=group_id;
  END IF;
  RETURN 0;
END $$;
REVOKE ALL ON FUNCTION himoto.reserve_telegram_messages(text,integer,integer) FROM PUBLIC, anon, authenticated, himoto_scoped;
COMMIT;
