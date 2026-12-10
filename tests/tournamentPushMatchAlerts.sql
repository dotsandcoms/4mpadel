\set ON_ERROR_STOP on

DO $$
BEGIN
  IF current_database() <> 'fourm_tournament_push_match_alerts_test'
    OR to_regclass('public.players') IS NOT NULL
    OR to_regclass('public.push_outbox') IS NOT NULL THEN
    RAISE EXCEPTION 'Use a fresh fourm_tournament_push_match_alerts_test database';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon;
  END IF;
END;
$$;

\ir ../mobile/tests/push-fixture.sql
\ir ../mobile/tests/tournament-push-fixture.sql

-- Columns used by the production Following migrations and their triggers.
ALTER TABLE calendar ADD COLUMN registration_access text, ADD COLUMN image_url text, ADD COLUMN city text;
ALTER TABLE players ADD COLUMN approved boolean DEFAULT true, ADD COLUMN bio text,
  ADD COLUMN image_url text, ADD COLUMN additional_images text[], ADD COLUMN rank_label text,
  ADD COLUMN points integer;
ALTER TABLE event_registrations ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN is_test boolean;
ALTER TABLE draw_entries ADD COLUMN player_one_name text, ADD COLUMN player_two_name text;
ALTER TABLE draw_matches ADD COLUMN actual_finish timestamptz, ADD COLUMN updated_at timestamptz DEFAULT now(),
  ADD COLUMN result_summary smallint[];
ALTER TABLE tournament_schedules ADD COLUMN status text, ADD COLUMN published_revision integer;

\ir ../supabase/migrations/20260814_player_push_notifications.sql
\ir ../mobile/supabase/migrations/20260925100000_push_delivery.sql
\ir ../mobile/supabase/migrations/20260925120000_tournament_notifications.sql
\ir ../mobile/supabase/migrations/20260928100000_scoped_push_testing.sql
\ir ../mobile/supabase/migrations/20260928120000_dynamic_event_update_copy.sql
\ir ../mobile/supabase/migrations/20260928140000_followed_registration_closed.sql
\ir ../mobile/supabase/migrations/20261007130000_following_activity.sql
\ir ../mobile/supabase/migrations/20261008065214_following_important_tournament_updates.sql
\ir ../mobile/supabase/migrations/20261210065539_track_summary_only_match_notification_revisions.sql
\ir ../mobile/supabase/migrations/20261210070433_notify_players_when_match_booking_is_removed.sql
\ir ../mobile/supabase/migrations/20261210090217_deliver_urgent_match_alerts.sql

BEGIN;

CREATE FUNCTION pg_temp.assert(ok boolean, message text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS DISTINCT FROM true THEN
    RAISE EXCEPTION '%', message;
  END IF;
END;
$$;

\set division_id '00000000-0000-0000-0000-000000000101'
\set draw_id '00000000-0000-0000-0000-000000000201'
\set entry_one '00000000-0000-0000-0000-000000000301'
\set entry_two '00000000-0000-0000-0000-000000000302'
\set match_id '00000000-0000-0000-0000-000000000401'

INSERT INTO players(id,email,name) VALUES
  (1,'alice@example.test','Alice'), (2,'bob@example.test','Bob'),
  (3,'charlie@example.test','Charlie'), (4,'diana@example.test','Diana'),
  (5,'spectator@example.test','Spectator');
INSERT INTO calendar(id,event_name,start_date,end_date) VALUES
  (101,'Match alerts integration test',current_date,current_date);
INSERT INTO tournament_divisions(id,event_id,name) VALUES (:'division_id',101,'Open');
INSERT INTO event_registrations(event_id,division_id,email,partner_email,full_name,partner_name,payment_status) VALUES
  (101,:'division_id','alice@example.test','bob@example.test','Alice','Bob','paid'),
  (101,:'division_id','charlie@example.test','diana@example.test','Charlie','Diana','paid');
INSERT INTO event_notification_follows(event_id,email) VALUES (101,'spectator@example.test');
INSERT INTO draws(id,event_id,division_id,status) VALUES (:'draw_id',101,:'division_id','published');
INSERT INTO draw_entries(id,draw_id,player_one_id,player_two_id,team_name) VALUES
  (:'entry_one',:'draw_id',1,2,'Alice / Bob'), (:'entry_two',:'draw_id',3,4,'Charlie / Diana');
INSERT INTO draw_matches(id,draw_id,entry_one_id,entry_two_id,status)
VALUES (:'match_id',:'draw_id',:'entry_one',:'entry_two','scheduled');
INSERT INTO tournament_schedules(event_id,status) VALUES (101,'draft');
SELECT refresh_tournament_notifications();

CREATE FUNCTION pg_temp.publish_booking(p_start timestamptz, p_court text, p_revision integer) RETURNS void
LANGUAGE sql AS $$
  UPDATE tournament_schedules s SET status = 'published', published_revision = p_revision,
    published_assignments = jsonb_build_object(m.id::text, jsonb_build_object('scheduled_start',p_start,'court_name',p_court))
  FROM draw_matches m JOIN draws d ON d.id = m.draw_id WHERE s.event_id = d.event_id;
$$;

CREATE TEMP VIEW match_outbox AS
SELECT o.*, push_delivery_context(o.id) AS context
FROM push_outbox o
WHERE o.data->>'match_id' = :'match_id';

CREATE FUNCTION pg_temp.assert_urgent_claim(p_type text, p_match uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  expected_claim boolean;
BEGIN
  INSERT INTO player_push_tokens(email,token,platform)
  SELECT email, 'ExponentPushToken[fixture-'||id||']', 'ios' FROM players;

  -- Older work must fill both the 100-outbox and 20-device batch limits.
  INSERT INTO push_outbox(email,type,title,body,created_at)
  SELECT 'alice@example.test','club_announcement','Routine message '||n,'Routine fixture',now()-interval '10 minutes'
  FROM generate_series(1,110) n;
  WITH expanded AS (
    INSERT INTO push_outbox(email,type,title,body,created_at,expanded_at)
    SELECT 'alice@example.test','club_announcement','Expanded message '||n,'Routine fixture',
      now()-interval '20 minutes',now()-interval '15 minutes'
    FROM generate_series(1,22) n
    RETURNING id,email,title
  )
  INSERT INTO push_deliveries(outbox_id,token_id,status,ticket_id,available_at)
  SELECT o.id,t.id,CASE WHEN o.title = 'Expanded message 1' THEN 'accepted' ELSE 'pending' END,
    CASE WHEN o.title = 'Expanded message 1' THEN 'fixture-ticket' END,
    now()-CASE WHEN o.title = 'Expanded message 1' THEN interval '10 minutes' ELSE interval '5 minutes' END
  FROM expanded o JOIN player_push_tokens t USING (email);

  WITH claimed AS MATERIALIZED (
    SELECT * FROM claim_push_deliveries(ARRAY['alice@example.test','bob@example.test'])
  )
  SELECT count(*) = 20
    AND array_agg(o.email ORDER BY o.email) FILTER (WHERE o.type = p_type AND o.data->>'match_id' = p_match::text)
      = ARRAY['alice@example.test','bob@example.test']
    AND bool_and(t.email = o.email AND o.email IN ('alice@example.test','bob@example.test'))
    AND count(*) FILTER (WHERE d.status = 'accepted' AND d.ticket_id = 'fixture-ticket' AND d.lease_id IS NOT NULL) = 1
  INTO expected_claim
  FROM claimed d JOIN push_outbox o ON o.id = d.outbox_id JOIN player_push_tokens t ON t.id = d.token_id;
  PERFORM pg_temp.assert(expected_claim,
    'Eligible urgent alerts must advance through both saturated batches alongside existing receipts and within recipient scope');

  PERFORM pg_temp.assert((
    SELECT count(*) = 2 AND bool_and(expanded_at IS NULL)
    FROM match_outbox WHERE type = p_type AND data->>'urgent_match_alert' = 'true'
      AND NOT obsolete AND email IN ('charlie@example.test','diana@example.test')
  ), 'The scoped claim must leave other urgent recipients unexpanded');

  WITH claimed AS MATERIALIZED (SELECT * FROM claim_push_deliveries())
  SELECT count(*) = 20 AND array_agg(o.email ORDER BY o.email) FILTER (
    WHERE o.type = p_type AND o.data->>'urgent_match_alert' = 'true' AND o.data->>'match_id' = p_match::text
  ) = ARRAY['charlie@example.test','diana@example.test']
  INTO expected_claim
  FROM claimed d JOIN push_outbox o ON o.id = d.outbox_id;
  PERFORM pg_temp.assert(expected_claim,
    'Unrestricted claims must prioritise the remaining urgent recipients without reclaiming active leases');
END;
$$;

SELECT pg_temp.publish_booking(now()+interval '2 hours','Court 1',1);
SELECT refresh_tournament_notifications();
SELECT pg_temp.assert((
  SELECT count(*) = 4 AND bool_and(fire_at = now()+interval '60 seconds')
    AND bool_and(expires_at = now()+interval '2 hours')
    AND bool_and(data->>'urgent_match_alert' IS DISTINCT FROM 'true')
  FROM tournament_notification_jobs
  WHERE topic = 'match-update:'||:'match_id' AND type = 'schedule_published'
), 'A standard booking must retain its 60-second debounce');
SELECT pg_temp.assert((SELECT count(*) = 0 FROM match_outbox WHERE type = 'schedule_published'),
  'A standard booking must not enter the outbox before its debounce');

SELECT pg_temp.publish_booking(now()+interval '30 seconds','Court 2',2);
SELECT refresh_tournament_notifications();
SELECT pg_temp.assert((
  SELECT array_agg(email ORDER BY email) = ARRAY['alice@example.test','bob@example.test','charlie@example.test','diana@example.test']
    AND bool_and(body LIKE '%Court 2%') AND bool_and(expires_at = now()+interval '5 minutes')
    AND bool_and(data->>'urgent_match_alert' = 'true')
    AND bool_and(path LIKE '%&match='||:'match_id') AND bool_and(NOT (context ? 'skip'))
  FROM match_outbox WHERE type = 'schedule_changed'
), 'A 30-second booking change must enter the deliverable outbox now for the four players only');
SELECT pg_temp.assert((
  SELECT count(*) = 4 AND bool_and(expires_at = now()+interval '30 seconds')
    AND bool_and(NOT (context ? 'skip'))
  FROM match_outbox WHERE type = 'match_reminder' AND NOT obsolete
), 'A normal reminder must still expire at the published match start');

-- Verify worker-side revision binding before the scheduler sees the new court.
SELECT pg_temp.publish_booking(now()+interval '30 seconds','Court 3',3);
SELECT pg_temp.assert((
  SELECT count(*) = 4 AND bool_and(context ? 'skip')
  FROM match_outbox WHERE type = 'schedule_changed' AND body LIKE '%Court 2%'
), 'The worker must reject the superseded booking as soon as the court changes');
SELECT refresh_tournament_notifications();
SELECT pg_temp.assert((
  SELECT count(*) = 4 AND bool_and(body LIKE '%on Court 3.%') AND bool_and(NOT (context ? 'skip'))
  FROM match_outbox WHERE type = 'schedule_changed' AND NOT obsolete
), 'Only the newest published court must remain deliverable');

UPDATE players SET notification_prefs = jsonb_build_object(
  'quiet_hours_enabled',true,
  'quiet_start',extract(hour FROM now() AT TIME ZONE 'Africa/Johannesburg')::integer,
  'quiet_end',(extract(hour FROM now() AT TIME ZONE 'Africa/Johannesburg')::integer+2)%24,
  'timezone','Africa/Johannesburg')
WHERE email = 'alice@example.test';
SELECT pg_temp.assert((
  SELECT count(*) = 4 AND bool_and(CASE WHEN email = 'alice@example.test'
    THEN context->>'skip' = 'Update expires during quiet hours'
    ELSE NOT (context ? 'skip') END)
  FROM match_outbox WHERE type = 'schedule_changed' AND NOT obsolete
), 'Urgent changes must preserve each player’s quiet hours');
UPDATE players SET notification_prefs = '{}' WHERE email = 'alice@example.test';

SAVEPOINT booking_queue_load;
SELECT pg_temp.assert_urgent_claim('schedule_changed', :'match_id');
ROLLBACK TO SAVEPOINT booking_queue_load;

SAVEPOINT near_booking_removal;

-- Leave over 500 ordinary notification jobs waiting before the outbox and device limits.
INSERT INTO tournament_notification_jobs(event_id,email,topic,revision,type,title,body,path,data,fire_at,expires_at)
SELECT 101,'alice@example.test','producer-backlog:'||n,'v1','club_announcement','Routine job','Fixture only',
  '/events/101','{}',now()-interval '10 minutes',now()+interval '1 hour'
FROM generate_series(1,510) n;

-- Match the published fields written together by the Admin removal RPC.
UPDATE draw_matches SET status='pending' WHERE id=:'match_id';
UPDATE tournament_schedules SET published_assignments=published_assignments-:'match_id', published_revision=4 WHERE event_id=101;
SELECT pg_temp.assert((
  SELECT count(*)=4 AND bool_and(context ? 'skip')
  FROM match_outbox WHERE type='match_reminder' AND NOT obsolete
), 'A cleared booking must invalidate its reminders before the next refresh');
SELECT refresh_tournament_notifications();
SELECT pg_temp.assert((
  SELECT array_agg(email ORDER BY email)=ARRAY['alice@example.test','bob@example.test','charlie@example.test','diana@example.test']
    AND bool_and(data->>'urgent_match_alert'='true' AND expires_at=now()+interval '5 minutes')
    AND bool_and(body LIKE '%was removed.%new time and court are to be confirmed.%')
    AND bool_and(path='/events/101?division='||:'division_id'||'&match='||:'match_id' AND NOT (context ? 'skip'))
  FROM match_outbox WHERE type='schedule_changed' AND NOT obsolete
), 'Near-start booking removals must reach the outbox ahead of older jobs and address only current entrants');
SELECT pg_temp.assert((
  SELECT count(*) FILTER (WHERE fired_revision IS NOT NULL)=496
    AND count(*) FILTER (WHERE fired_revision IS NULL)=14
  FROM tournament_notification_jobs WHERE topic LIKE 'producer-backlog:%'
), 'Urgent materialisation must leave room for ordinary notifications in the same batch');

UPDATE players SET notification_prefs='{"schedule_changed":false}' WHERE email='bob@example.test';
SELECT pg_temp.assert((
  SELECT count(*)=1 AND bool_and(context#>>'{preferences,schedule_changed}'='false') FROM match_outbox
  WHERE email='bob@example.test' AND type='schedule_changed' AND NOT obsolete
), 'The delivery worker must receive the current opt-out for an urgent booking removal');
UPDATE players SET notification_prefs='{}' WHERE email='bob@example.test';

SELECT pg_temp.assert_urgent_claim('schedule_changed', :'match_id');

UPDATE draw_matches SET status='scheduled' WHERE id=:'match_id';
SELECT pg_temp.publish_booking(now()+interval '30 seconds','Court 4',5);
SELECT pg_temp.assert((
  SELECT count(*)=4 AND bool_and(context ? 'skip')
  FROM match_outbox WHERE type='schedule_changed' AND body LIKE '%was removed.%'
), 'A rebooked match must make a queued removal message stale before the next refresh');
SELECT refresh_tournament_notifications();
SELECT pg_temp.assert((
  SELECT count(*)=4 AND bool_and(data->>'urgent_match_alert'='true'
    AND body LIKE '%on Court 4.%' AND NOT (context ? 'skip'))
  FROM match_outbox WHERE type='schedule_published' AND NOT obsolete
), 'Rebooking must deliver the exact new court to the same players');
SELECT pg_temp.assert((
  SELECT count(*)=4 AND bool_and(obsolete) FROM match_outbox
  WHERE type='schedule_changed' AND body LIKE '%was removed.%'
), 'Rebooking must obsolete any unsent removal notifications');
ROLLBACK TO SAVEPOINT near_booking_removal;

SAVEPOINT move_away_from_old_start;
SELECT pg_temp.publish_booking(now()+interval '2 hours','Court 4',4);
SELECT refresh_tournament_notifications();
SELECT pg_temp.assert((
  SELECT count(*)=4 AND bool_and(data->>'urgent_match_alert'='true'
    AND body LIKE '%on Court 3 → %on Court 4.%' AND NOT (context ? 'skip'))
  FROM match_outbox WHERE type='schedule_changed' AND NOT obsolete
), 'Moving a match away from a near start must warn the players urgently about the old slot');

-- Once the last published start is far away, a removal settles normally.
UPDATE draw_matches SET status='pending' WHERE id=:'match_id';
UPDATE tournament_schedules SET published_assignments=published_assignments-:'match_id', published_revision=5 WHERE event_id=101;
SELECT refresh_tournament_notifications();
SELECT pg_temp.assert((
  SELECT count(*)=4 AND bool_and(fire_at=now()+interval '60 seconds'
    AND data->>'urgent_match_alert' IS DISTINCT FROM 'true')
  FROM tournament_notification_jobs WHERE topic='match-update:'||:'match_id' AND body LIKE '%was removed.%'
), 'Removing a routine future booking must retain the normal delay');
ROLLBACK TO SAVEPOINT move_away_from_old_start;

SAVEPOINT cancel_near_start;
UPDATE draw_matches SET status='cancelled' WHERE id=:'match_id';
UPDATE tournament_schedules SET published_assignments=published_assignments-:'match_id', published_revision=4 WHERE event_id=101;
SELECT refresh_tournament_notifications();
SELECT pg_temp.assert((
  SELECT count(*)=4 AND bool_and(data->>'urgent_match_alert'='true' AND body LIKE '%has been cancelled.%'
    AND body NOT LIKE '%new time and court%' AND NOT (context ? 'skip'))
  FROM match_outbox WHERE type='schedule_changed' AND NOT obsolete
), 'A real cancellation must be urgent near the previous start and use cancellation wording');
ROLLBACK TO SAVEPOINT cancel_near_start;

UPDATE draw_matches SET status = 'in_progress' WHERE id = :'match_id';
SELECT refresh_tournament_notifications();
SELECT pg_temp.assert((
  SELECT count(*) = 4 AND bool_and(expires_at = now()+interval '5 minutes')
    AND bool_and(body LIKE '%on Court 3.%') AND bool_and(NOT (context ? 'skip'))
  FROM match_outbox WHERE type = 'tournament_live' AND data->>'scheduled' IS DISTINCT FROM 'true'
), 'The actual match start must enter the outbox immediately for the four players');

-- The match state changes before the worker checks a queued start notification.
INSERT INTO draw_match_sets(match_id,set_number,entry_one_games,entry_two_games) VALUES (:'match_id',1,2,1);
SELECT refresh_tournament_notifications();
SELECT refresh_tournament_notifications();
SELECT pg_temp.assert((
  SELECT array_agg(email ORDER BY email) = ARRAY['alice@example.test','bob@example.test','charlie@example.test','diana@example.test']
    AND bool_and(NOT (context ? 'skip'))
  FROM match_outbox WHERE type = 'tournament_live' AND data->>'scheduled' IS DISTINCT FROM 'true'
), 'The first score and repeated refreshes must preserve one valid live alert per player');

SAVEPOINT live_queue_load;
SELECT pg_temp.assert_urgent_claim('tournament_live', :'match_id');
ROLLBACK TO SAVEPOINT live_queue_load;

SAVEPOINT recipient_change;
UPDATE event_registrations SET partner_email = NULL WHERE email = 'alice@example.test';
SELECT pg_temp.assert((
  SELECT count(*) = 4 AND bool_and(CASE WHEN email = 'bob@example.test'
    THEN context ? 'skip' ELSE NOT (context ? 'skip') END)
  FROM match_outbox WHERE type = 'tournament_live' AND data->>'scheduled' IS DISTINCT FROM 'true'
), 'A former match recipient must be blocked while the remaining players stay eligible');
ROLLBACK TO SAVEPOINT recipient_change;

UPDATE draw_matches SET status = 'completed', winner_entry_id = :'entry_one' WHERE id = :'match_id';
SELECT pg_temp.assert((
  SELECT count(*) = 4 AND bool_and(context ? 'skip')
  FROM match_outbox WHERE type = 'tournament_live' AND data->>'scheduled' IS DISTINCT FROM 'true'
), 'The worker must reject a start alert after the match finishes');

-- A completed match may store just its set totals, with no individual games.
DELETE FROM draw_match_sets WHERE match_id=:'match_id';
UPDATE draw_matches SET result_summary='{2,0}' WHERE id=:'match_id';
SELECT refresh_tournament_notifications();
SELECT pg_temp.assert((
  SELECT state->'scores'='[[2,0]]'::jsonb FROM notification_match_snapshots WHERE match_id=:'match_id'
), 'The first scored result must include its saved set totals in the match snapshot');
UPDATE draw_matches SET result_summary='{2,1}' WHERE id=:'match_id';
SELECT refresh_tournament_notifications();
SELECT pg_temp.assert((
  SELECT count(*)=4 AND bool_and(type='result_corrected' AND revision=md5(notification_match_state(:'match_id')::text))
  FROM tournament_notification_jobs WHERE topic='match-update:'||:'match_id'
), 'A changed set total must create a new score revision for the same four players');

ROLLBACK;
