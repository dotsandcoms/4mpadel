\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'fourm_push_lifecycle_test' OR inet_server_addr() IS NOT NULL
    OR to_regclass('public.push_outbox') IS NOT NULL THEN
    RAISE EXCEPTION 'Use a fresh local push replay database over a Unix socket.';
  END IF;
END $$;

DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
\ir ../../mobile/tests/push-fixture.sql
\ir ../../mobile/tests/tournament-push-fixture.sql

CREATE SCHEMA private;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,deleted_at timestamptz,banned_until timestamptz,is_anonymous boolean);
CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,not_after timestamptz);
CREATE TABLE public.admin_sidebar_permissions(email text,role text,allowed_tabs text[]);
CREATE TABLE public.organisation_members(user_email text);
CREATE TABLE public.club_members(user_email text);
CREATE TABLE public.federation_members(user_email text);
CREATE TABLE public.organisations(created_by bigint,status text);
CREATE TABLE public.tournament_participants(event_id bigint,email text);

-- Model the production platform's identity and session dependencies for fictional actors.
CREATE FUNCTION public.is_super_admin(address text) RETURNS boolean LANGUAGE sql STABLE
AS $$ SELECT address='admin@example.test' $$;
CREATE FUNCTION private.permission_actor_active() RETURNS boolean LANGUAGE sql STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u JOIN auth.sessions s ON s.user_id=u.id
    WHERE u.id=auth.uid() AND u.email=auth.jwt()->>'email' AND s.id=(auth.jwt()->>'session_id')::uuid
      AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<=now())
      AND u.is_anonymous IS NOT TRUE AND (s.not_after IS NULL OR s.not_after>now())
  )
$$;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id,email) VALUES ('00000000-0000-4000-8000-000000000001','admin@example.test');
INSERT INTO auth.sessions(id,user_id) VALUES ('90000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001');

\ir ../../supabase/migrations/20260814_player_push_notifications.sql
\ir ../../mobile/supabase/migrations/20260925100000_push_delivery.sql
\ir ../../mobile/supabase/migrations/20260925120000_tournament_notifications.sql
\ir ../../mobile/supabase/migrations/20260928120000_dynamic_event_update_copy.sql
\ir ../../mobile/supabase/migrations/20260928140000_followed_registration_closed.sql
\ir ../../mobile/supabase/migrations/20260928100000_scoped_push_testing.sql
\ir ../../supabase/migrations/20261021101301_admin_push_broadcasts.sql
\ir ../../mobile/supabase/migrations/20261110091239_push_broadcast_home_and_paginated_history.sql
\ir ../../supabase/migrations/20261120065830_align_admin_push_broadcast_authority.sql
\ir ../../mobile/supabase/migrations/20261201140301_align_push_delivery_recipient_matching.sql
\ir ../../mobile/supabase/migrations/20261201140312_serialise_push_delivery_rollups.sql
ALTER TABLE public.calendar ADD COLUMN is_manual boolean, ADD COLUMN is_league boolean,
  ADD COLUMN is_quick_event boolean, ADD COLUMN is_weekly boolean,
  ADD COLUMN organisation_id uuid, ADD COLUMN registration_access text;
ALTER TABLE public.players ADD COLUMN approved boolean DEFAULT true, ADD COLUMN account_type text DEFAULT 'player';
CREATE VIEW public.players_public AS SELECT id,name,approved,account_type FROM public.players WHERE approved;
\ir ../../supabase/migrations/20261201160000_native_team_league.sql
\ir ../../supabase/migrations/20261201160517_include_native_team_league_push_audience.sql

\ir ../../supabase/migrations/20261202051430_open_broadcast_event_sections.sql

-- Existing accounts and entries arrived before this send. Keep setup from generating an unrelated outbox.
ALTER TABLE public.players DISABLE TRIGGER notify_player_created;
ALTER TABLE public.event_registrations DISABLE TRIGGER notify_registration_change;
ALTER TABLE public.event_registrations DISABLE TRIGGER notify_single_row_partner;
INSERT INTO public.calendar(id,event_name,event_status,sanction_status,is_visible,is_manual,is_league,registration_access)
VALUES (101,'Fictional 4M Gold League','active','approved',true,true,true,'public'),
  (102,'Unrelated event','active','approved',true,true,false,'public');
INSERT INTO public.players(id,name,email,notification_prefs)
VALUES (201,'Ready Player','ready@example.test','{}'),(202,'Muted Player','muted@example.test','{"admin_broadcast":false}'),
  (203,'Inbox Only','inbox@example.test','{}'),(204,'Other Event Player','outside@example.test','{}');
INSERT INTO public.event_registrations(event_id,email,partner_email,partner_name,status,payment_status)
VALUES (101,'inbox@example.test',NULL,NULL,'registered','paid'),
  (101,'muted@example.test',NULL,NULL,'registered','paid'),(102,'outside@example.test',NULL,NULL,'registered','paid');
-- The only recipient with an eligible device appears solely on the league roster.
INSERT INTO private.native_team_leagues(event_id,revision,state,teams)
VALUES (101,12,'published','[{"players":[{"id":"201","name":"Ready Player"},{"id":"202","name":"Muted Player"}]}]');
INSERT INTO public.player_push_tokens(email,token,platform,token_kind)
VALUES (' READY@EXAMPLE.TEST ','ExponentPushToken[ready-ios]','ios','expo'),
  ('ready@example.test','ExponentPushToken[ready-android]','android','expo'),
  ('ready@example.test','direct-apns-token','ios','apns'),
  ('muted@example.test','ExponentPushToken[muted]','ios','expo'),
  ('outside@example.test','ExponentPushToken[outside]','ios','expo');

-- Exercise the tournament scheduler in isolation from the broadcast replay.
BEGIN;
ALTER TABLE public.draw_matches ADD COLUMN result_summary smallint[], ADD COLUMN result_type text,
  ADD COLUMN loser_entry_id uuid, ADD COLUMN updated_at timestamptz DEFAULT clock_timestamp(),
  ADD COLUMN winner_to_match_id uuid, ADD COLUMN loser_to_match_id uuid,
  ADD COLUMN winner_to_slot integer, ADD COLUMN loser_to_slot integer, ADD COLUMN stage text;
ALTER TABLE public.draw_match_sets ADD COLUMN is_match_tiebreak boolean,
  ADD COLUMN entry_one_tiebreak smallint, ADD COLUMN entry_two_tiebreak smallint, ADD COLUMN duration_minutes smallint;
CREATE TABLE public.draw_match_audit(match_id uuid,action text,before_state jsonb,after_state jsonb,actor_email text);
-- The correction is made by the local database operator. This fixture grants no manager access.
CREATE FUNCTION public.can_manage_native_draw(bigint) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
\ir ../../supabase/migrations/20261019104418_native_partial_set_validation.sql

INSERT INTO public.calendar(id,event_name,start_date,end_date,is_manual)
VALUES (103,'Fictional score corrections',current_date,current_date,true);
INSERT INTO public.tournament_divisions(id,event_id,name) VALUES ('90000000-0000-4000-8000-000000000203',103,'Men Open');
INSERT INTO public.players(id,email,name,notification_prefs) VALUES
  (301,'pair-a1@example.test','Pair A1','{}'),(302,'pair-a2@example.test','Pair A2','{}'),
  (303,'pair-b1@example.test','Pair B1','{}'),(304,'pair-b2@example.test','Pair B2','{"result_corrected":false}');
INSERT INTO public.event_registrations(event_id,division_id,email,partner_email,status,payment_status) VALUES
  (103,'90000000-0000-4000-8000-000000000203','pair-a1@example.test','pair-a2@example.test','registered','paid'),
  (103,'90000000-0000-4000-8000-000000000203','pair-b1@example.test','pair-b2@example.test','registered','paid');
INSERT INTO public.event_notification_follows(event_id,email) VALUES (103,'spectator@example.test');
INSERT INTO public.draws(id,event_id,division_id,status,scoring_rules)
VALUES ('90000000-0000-4000-8000-000000000303',103,'90000000-0000-4000-8000-000000000203','published','{"sets_to_win":2}');
INSERT INTO public.draw_entries(id,draw_id,player_one_id,player_two_id,team_name) VALUES
  ('90000000-0000-4000-8000-000000000401','90000000-0000-4000-8000-000000000303',301,302,'Pair A'),
  ('90000000-0000-4000-8000-000000000402','90000000-0000-4000-8000-000000000303',303,304,'Pair B');
INSERT INTO public.draw_matches(id,draw_id,entry_one_id,entry_two_id,status,stage,result_summary,winner_entry_id) VALUES
  ('90000000-0000-4000-8000-000000000501','90000000-0000-4000-8000-000000000303',
   '90000000-0000-4000-8000-000000000401','90000000-0000-4000-8000-000000000402','scheduled','knockout',null,null),
  ('90000000-0000-4000-8000-000000000502','90000000-0000-4000-8000-000000000303',
   '90000000-0000-4000-8000-000000000401','90000000-0000-4000-8000-000000000402','completed','knockout','{2,0}',
   '90000000-0000-4000-8000-000000000401');
INSERT INTO public.draw_match_sets(match_id,set_number,entry_one_games,entry_two_games) VALUES
  ('90000000-0000-4000-8000-000000000502',1,6,3),('90000000-0000-4000-8000-000000000502',2,6,4);
SELECT public.refresh_tournament_notifications();
UPDATE public.draw_matches SET status='completed',result_type='played',result_summary='{2,0}',
  winner_entry_id=entry_one_id,loser_entry_id=entry_two_id WHERE id='90000000-0000-4000-8000-000000000501';
SELECT public.refresh_tournament_notifications();
UPDATE public.tournament_notification_jobs SET fire_at=now() WHERE event_id=103 AND type='result_confirmed';
SELECT public.refresh_tournament_notifications();
UPDATE public.push_outbox SET status='sent' WHERE type='result_confirmed' AND email='pair-a1@example.test';
CREATE TEMP TABLE prior_match_notifications AS
SELECT o.id,o.email,o.status,o.data FROM public.push_outbox o WHERE o.type='result_confirmed' AND o.data->>'event_id'='103';
CREATE TEMP TABLE prior_detailed_match_fingerprint AS
SELECT public.notification_match_state('90000000-0000-4000-8000-000000000502') state;

\ir ../../mobile/supabase/migrations/20261210065539_track_summary_only_match_notification_revisions.sql

SELECT public.refresh_tournament_notifications();
DO $$ BEGIN
  ASSERT (SELECT count(*)=4 FROM prior_match_notifications);
  ASSERT (SELECT public.notification_match_state('90000000-0000-4000-8000-000000000502')=state FROM prior_detailed_match_fingerprint);
  ASSERT NOT EXISTS(SELECT 1 FROM public.tournament_notification_jobs WHERE event_id=103 AND type='result_corrected');
  ASSERT (SELECT count(*)=4 FROM public.push_outbox WHERE type='result_confirmed' AND data->>'event_id'='103');
  ASSERT (SELECT o.data=p.data FROM prior_match_notifications p JOIN public.push_outbox o USING(id) WHERE p.status='sent');
  ASSERT (SELECT bool_and(NOT(public.push_delivery_context(id)?'skip')) FROM prior_match_notifications WHERE status='pending');
END $$;

SELECT public.native_record_draw_result(m.id,m.updated_at,
  '{"kind":"played","sets":[],"summary":[2,1],"reason":"Fictional set total transcription correction"}')
FROM public.draw_matches m WHERE m.id='90000000-0000-4000-8000-000000000501';
DO $$ BEGIN
  ASSERT (SELECT result_summary='{2,1}'::smallint[] AND winner_entry_id=entry_one_id FROM public.draw_matches
    WHERE id='90000000-0000-4000-8000-000000000501');
  ASSERT (SELECT bool_and(public.push_delivery_context(id)?'skip') FROM prior_match_notifications WHERE status='pending'),
    'A queued confirmation remained deliverable after the same-winner set total changed';
END $$;
SELECT public.refresh_tournament_notifications();
DO $$ BEGIN
  ASSERT (SELECT array_agg(email ORDER BY email)=ARRAY['pair-a1@example.test','pair-a2@example.test','pair-b1@example.test','pair-b2@example.test']
    FROM public.tournament_notification_jobs WHERE event_id=103 AND type='result_corrected');
  ASSERT (SELECT bool_and(o.obsolete) FROM prior_match_notifications p JOIN public.push_outbox o USING(id) WHERE p.status='pending');
  ASSERT (SELECT NOT o.obsolete AND o.data=p.data FROM prior_match_notifications p JOIN public.push_outbox o USING(id) WHERE p.status='sent');
END $$;
UPDATE public.tournament_notification_jobs SET fire_at=now() WHERE event_id=103 AND type='result_corrected';
SELECT public.refresh_tournament_notifications();
SELECT public.refresh_tournament_notifications();
DO $$ BEGIN
  ASSERT (SELECT count(*)=4 AND count(*) FILTER (WHERE status='pending')=3 AND count(*) FILTER (WHERE status='skipped')=1
    FROM public.push_outbox WHERE type='result_corrected' AND data->>'event_id'='103' AND NOT obsolete);
  ASSERT (SELECT bool_and(NOT(public.push_delivery_context(id)?'skip')) FROM public.push_outbox
    WHERE type='result_corrected' AND data->>'event_id'='103' AND status='pending');
END $$;

\ir ../../mobile/supabase/migrations/20261210070433_notify_players_when_match_booking_is_removed.sql

INSERT INTO public.draws(id,event_id,division_id,status)
VALUES ('90000000-0000-4000-8000-000000000304',103,'90000000-0000-4000-8000-000000000203','draft');
INSERT INTO public.draw_matches(id,draw_id,entry_one_id,entry_two_id,status,scheduled_start) VALUES
 ('90000000-0000-4000-8000-000000000503','90000000-0000-4000-8000-000000000303',
  '90000000-0000-4000-8000-000000000401','90000000-0000-4000-8000-000000000402','scheduled',now()+interval '20 minutes'),
 ('90000000-0000-4000-8000-000000000504','90000000-0000-4000-8000-000000000304',null,null,'pending',now()+interval '20 minutes');
INSERT INTO public.tournament_schedules(event_id,published_assignments)
VALUES (103,jsonb_build_object('90000000-0000-4000-8000-000000000503',
  jsonb_build_object('scheduled_start',now()+interval '20 minutes','court_name','Court 1')));
SELECT public.refresh_tournament_notifications();
CREATE TEMP TABLE booking_reminders AS
SELECT id FROM public.push_outbox WHERE type='match_reminder' AND data->>'match_id'='90000000-0000-4000-8000-000000000503';
UPDATE public.draw_matches SET scheduled_start=NULL WHERE id IN (
  '90000000-0000-4000-8000-000000000503','90000000-0000-4000-8000-000000000504');
SELECT public.refresh_tournament_notifications();
DO $$ BEGIN
  ASSERT (SELECT count(*)=4 FROM booking_reminders);
  ASSERT (SELECT bool_and(NOT(public.push_delivery_context(id)?'skip')) FROM booking_reminders);
  ASSERT NOT EXISTS(SELECT 1 FROM public.tournament_notification_jobs WHERE event_id=103 AND type='schedule_changed');
  ASSERT NOT EXISTS(SELECT 1 FROM public.notification_match_snapshots WHERE match_id='90000000-0000-4000-8000-000000000504');
END $$;

-- At publication time notify the active draw roster, including its replacement.
INSERT INTO public.players(id,email,name) VALUES (305,'pair-b3@example.test','Pair B3');
UPDATE public.event_registrations SET partner_email='pair-b3@example.test' WHERE event_id=103 AND email='pair-b1@example.test';
UPDATE public.draw_entries SET player_two_id=305 WHERE id='90000000-0000-4000-8000-000000000402';
UPDATE public.tournament_schedules SET published_assignments='{}' WHERE event_id=103;
DO $$ BEGIN
  ASSERT (SELECT bool_and(public.push_delivery_context(id)?'skip') FROM booking_reminders);
END $$;
SELECT public.refresh_tournament_notifications();
DO $$ BEGIN
  ASSERT (SELECT array_agg(email ORDER BY email)=ARRAY['pair-a1@example.test','pair-a2@example.test','pair-b1@example.test','pair-b3@example.test']
    AND bool_and(body LIKE '%booking%removed.%new time and court are to be confirmed.%' AND path LIKE '%&match=90000000-0000-4000-8000-000000000503')
    FROM public.tournament_notification_jobs WHERE event_id=103 AND type='schedule_changed'),
    'Removing a published booking did not queue the expected alert for its current players';
  ASSERT (SELECT bool_and(o.obsolete) FROM public.push_outbox o JOIN booking_reminders USING(id));
END $$;
UPDATE public.tournament_notification_jobs SET fire_at=now() WHERE event_id=103 AND type='schedule_changed';
SELECT public.refresh_tournament_notifications();
SELECT public.refresh_tournament_notifications();
CREATE TEMP TABLE booking_removed_alerts AS
SELECT id FROM public.push_outbox WHERE type='schedule_changed' AND data->>'match_id'='90000000-0000-4000-8000-000000000503';
DO $$ BEGIN
  ASSERT (SELECT count(*)=4 AND bool_and(NOT(public.push_delivery_context(id)?'skip')) FROM booking_removed_alerts);
END $$;

UPDATE public.tournament_schedules SET published_assignments=jsonb_build_object('90000000-0000-4000-8000-000000000503',
  jsonb_build_object('scheduled_start',now()+interval '25 minutes','court_name','Court 2')) WHERE event_id=103;
DO $$ BEGIN
  ASSERT (SELECT bool_and(public.push_delivery_context(id)?'skip') FROM booking_removed_alerts);
END $$;
SELECT public.refresh_tournament_notifications();
DO $$ BEGIN
  ASSERT (SELECT count(*)=4 AND bool_and(body LIKE '%Court 2%') FROM public.tournament_notification_jobs
    WHERE event_id=103 AND type='schedule_published' AND data->>'match_id'='90000000-0000-4000-8000-000000000503'
      AND revision=md5(public.notification_match_state('90000000-0000-4000-8000-000000000503')::text));
  ASSERT (SELECT bool_and(o.obsolete) FROM public.push_outbox o JOIN booking_removed_alerts USING(id));
END $$;
UPDATE public.draw_matches SET status='cancelled' WHERE id='90000000-0000-4000-8000-000000000503';
UPDATE public.tournament_schedules SET published_assignments='{}' WHERE event_id=103;
SELECT public.refresh_tournament_notifications();
DO $$ BEGIN
  ASSERT (SELECT count(*)=4 AND bool_and(body LIKE '%has been cancelled.%') FROM public.tournament_notification_jobs
    WHERE event_id=103 AND type='schedule_changed' AND data->>'match_id'='90000000-0000-4000-8000-000000000503');
END $$;
ROLLBACK;
