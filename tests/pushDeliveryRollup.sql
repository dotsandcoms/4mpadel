-- Run only in an empty disposable fourm_push_rollup_test database.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'fourm_push_rollup_test' OR to_regclass('public.push_outbox') IS NOT NULL
    OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='auth') THEN
    RAISE EXCEPTION 'Use an empty disposable fourm_push_rollup_test database.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $$;

\ir fixtures/push-delivery-schema.sql
\ir ../mobile/supabase/migrations/20261201140312_serialise_push_delivery_rollups.sql

CREATE EXTENSION dblink;
SELECT dblink_connect('other_receipt', format(
  'dbname=%L user=%L port=%L host=%L',
  current_database(),current_user,current_setting('port'),
  trim(split_part(current_setting('unix_socket_directories'),',',1))
));
SELECT dblink_exec('other_receipt','SET statement_timeout = ''10s''');
SELECT set_config('fixture.other_receipt_pid', pid::text, false)
FROM dblink('other_receipt', 'SELECT pg_backend_pid()') AS connection(pid integer);

BEGIN;
INSERT INTO public.push_outbox(id,email,type,title,body)
VALUES ('20000000-0000-4000-8000-000000000001','devices@example.test','event_registration','Fixture','Synthetic body');
INSERT INTO public.player_push_tokens(id,email,token,platform) VALUES
  ('10000000-0000-4000-8000-000000000001','devices@example.test','first-token','ios'),
  ('10000000-0000-4000-8000-000000000002','devices@example.test','second-token','android'),
  ('10000000-0000-4000-8000-000000000003','devices@example.test','third-token','android');
INSERT INTO public.push_deliveries(outbox_id,token_id,status,ticket_id)
SELECT '20000000-0000-4000-8000-000000000001',id,'accepted',token FROM public.player_push_tokens
WHERE token IN ('first-token','second-token');
COMMIT;

BEGIN;
UPDATE public.push_deliveries SET status='sent'
WHERE token_id='10000000-0000-4000-8000-000000000001';

-- A device FK insert remains possible while the first rollup transaction is open.
SELECT dblink_exec('other_receipt', $$
  INSERT INTO public.push_deliveries(outbox_id,token_id,status)
  VALUES ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000003','skipped')
$$);

SELECT dblink_send_query('other_receipt', $$
  UPDATE public.push_deliveries SET status='failed'
  WHERE token_id='10000000-0000-4000-8000-000000000002'
$$);

-- Hold the first write until the second reaches its lock. Under the original
-- trigger the second transaction instead finishes while the first is still open.
DO $$ DECLARE
  second_pid integer := current_setting('fixture.other_receipt_pid')::integer;
  deadline timestamptz := clock_timestamp() + interval '5 seconds';
BEGIN
  LOOP
    EXIT WHEN dblink_is_busy('other_receipt')=0 OR EXISTS (
      SELECT 1 FROM pg_locks WHERE pid=second_pid AND NOT granted
    );
    IF clock_timestamp()>=deadline THEN RAISE EXCEPTION 'Concurrent receipt never reached its rollup'; END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
END $$;
COMMIT;

SELECT * FROM dblink_get_result('other_receipt') AS receipt(result text);
SELECT dblink_disconnect('other_receipt');

DO $$ BEGIN
  IF (SELECT count(*) FROM public.push_deliveries WHERE status IN ('sent','failed','skipped'))<>3 THEN
    RAISE EXCEPTION 'Expected three terminal device outcomes';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.push_outbox WHERE status='sent' AND sent_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Concurrent device receipts did not mark the notification sent';
  END IF;
END $$;

SELECT 'Concurrent push delivery rollup checks passed' AS result;
