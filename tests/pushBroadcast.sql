-- Run only in a disposable local PostgreSQL instance:
-- psql -X -h /tmp -p 55449 -d fourm_push_broadcast_test -f tests/pushBroadcast.sql
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'fourm_push_broadcast_test' OR to_regclass('public.push_outbox') IS NOT NULL
    OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspname IN ('auth', 'private')) THEN
    RAISE EXCEPTION 'Use an empty disposable fourm_push_broadcast_test database.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $$;
COMMIT;
\ir fixtures/push-delivery-schema.sql

BEGIN;
CREATE SCHEMA private;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,deleted_at timestamptz,banned_until timestamptz,is_anonymous boolean);
CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,not_after timestamptz);
-- Mirror the installed session helper used by the wider legacy policy migration.
CREATE FUNCTION private.permission_actor_active() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u JOIN auth.sessions s ON s.user_id=u.id
    WHERE u.id=auth.uid() AND u.deleted_at IS NULL
      AND (u.banned_until IS NULL OR u.banned_until<now())
      AND NOT coalesce(u.is_anonymous,false)
      AND lower(u.email)=lower(auth.jwt()->>'email')
      AND s.id::text=auth.jwt()->>'session_id'
      AND (s.not_after IS NULL OR s.not_after>now())
  )
$$;
CREATE TABLE public.admin_sidebar_permissions(email text, role text, allowed_tabs text[]);
CREATE FUNCTION public.is_super_admin(text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT $1 = 'admin@example.test' $$;
CREATE TABLE public.organisation_members(user_email text);
CREATE TABLE public.club_members(user_email text);
CREATE TABLE public.federation_members(user_email text);
CREATE TABLE public.organisations(created_by bigint,status text);
CREATE TABLE public.tournament_participants(event_id bigint, email text);
-- The migration has its own transaction.
COMMIT;
\ir ../mobile/supabase/migrations/20260928100000_scoped_push_testing.sql
\ir ../supabase/migrations/20261021101301_admin_push_broadcasts.sql
\ir ../mobile/supabase/migrations/20261110091239_push_broadcast_home_and_paginated_history.sql
\ir ../supabase/migrations/20261120065830_align_admin_push_broadcast_authority.sql
\ir ../mobile/supabase/migrations/20261201140301_align_push_delivery_recipient_matching.sql
ALTER TABLE public.calendar ADD COLUMN is_manual boolean, ADD COLUMN is_league boolean,
  ADD COLUMN is_quick_event boolean, ADD COLUMN is_weekly boolean, ADD COLUMN end_date date,
  ADD COLUMN organisation_id uuid, ADD COLUMN registration_access text;
ALTER TABLE public.players ADD COLUMN approved boolean DEFAULT true, ADD COLUMN account_type text DEFAULT 'player';
CREATE VIEW public.players_public AS SELECT id,name,approved,account_type FROM public.players WHERE approved;
\ir ../supabase/migrations/20261201160000_native_team_league.sql
\ir ../supabase/migrations/20261201160517_include_native_team_league_push_audience.sql
\ir ../supabase/migrations/20261202051430_open_broadcast_event_sections.sql
CREATE FUNCTION public.get_public_native_team_league_with_pools(p_event bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT public.get_public_native_team_league(p_event)
$$;
CREATE TABLE private.native_club_leagues(event_id bigint PRIMARY KEY,rounds jsonb);
ALTER TABLE public.calendar ADD COLUMN sapa_status text;
-- The native Club League lifecycle fixture independently verifies its public
-- projection. This fixture only supplies release-scoped rows to the resolver.
CREATE FUNCTION public.get_public_native_club_league(p_event bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('source','native','eventId',n.event_id::text,'rounds',jsonb_agg(r.data))
  FROM private.native_club_leagues n JOIN public.calendar c ON c.id=n.event_id
  CROSS JOIN LATERAL jsonb_array_elements(n.rounds) r(data)
  WHERE n.event_id=p_event AND c.is_visible AND c.sanction_status='approved' AND c.registration_access='public'
    AND r.data->>'state' IN ('published','completed')
  GROUP BY n.event_id
$$;
\ir ../supabase/migrations/20261203010000_native_club_league_broadcast_and_review.sql

BEGIN;
CREATE FUNCTION pg_temp.expect(condition boolean, message text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF condition IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',message; END IF; END $$;
CREATE FUNCTION pg_temp.rejects(statement text, expected text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 BEGIN EXECUTE statement;
 EXCEPTION WHEN OTHERS THEN
  IF strpos(SQLERRM,expected) = 0 THEN RAISE EXCEPTION 'Expected %, got %',expected,SQLERRM; END IF;
  RETURN;
 END;
 RAISE EXCEPTION 'Expected rejection: %',statement;
END $$;

CREATE FUNCTION pg_temp.sign_in(p_email text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',jsonb_build_object('sub',u.id,'email',p_email,'session_id',s.id)::text,true)
  FROM auth.users u JOIN auth.sessions s ON s.user_id=u.id WHERE lower(u.email)=lower(p_email)
$$;

CREATE FUNCTION pg_temp.reject_all_broadcast_actions(reason text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.rejects('SELECT public.admin_push_broadcast_events()',reason);
  PERFORM pg_temp.rejects('SELECT public.admin_push_broadcast_players(''Alice'')',reason);
  PERFORM pg_temp.rejects('SELECT public.preview_push_broadcast()',reason);
  PERFORM pg_temp.rejects('SELECT public.list_push_broadcasts()',reason);
  PERFORM pg_temp.rejects('SELECT public.list_push_broadcasts_page(1)',reason);
  PERFORM pg_temp.rejects('SELECT public.send_push_broadcast(null,null,null,null,null)',reason);
END $$;

-- Only broadcast enqueues contribute to this fixture's history assertions.
ALTER TABLE public.players DISABLE TRIGGER notify_player_created;
ALTER TABLE public.event_registrations DISABLE TRIGGER notify_registration_change;
ALTER TABLE public.event_registrations DISABLE TRIGGER notify_single_row_partner;
INSERT INTO public.calendar VALUES (101,'Spring open','2026-11-01',true,'approved'),(102,'Summer open','2026-12-01',true,'approved'),(103,'Private draft',null,false,null);
INSERT INTO public.players(id,name,email,notification_prefs) VALUES
 (1,'Alice',' Alice@example.test ','{}'), (2,'Bob','bob@example.test','{}'),
 (3,'Charlie','charlie@example.test','{"admin_broadcast":false}'), (4,'Dana','dana@example.test','{}'),
 (5,'Erin','erin@example.test','{"push_enabled":false}'), (6,'Solo','solo@example.test','{}'),
 (7,'Withdrawn','withdrawn@example.test','{}'), (8,'Synced','synced@example.test','{}');
INSERT INTO public.player_push_tokens(email,token,platform)
 SELECT CASE WHEN id=2 THEN ' BOB@EXAMPLE.TEST ' ELSE trim(lower(email)) END,
  'ExponentPushToken[' || id || ']', 'ios' FROM public.players WHERE id <> 4;
INSERT INTO public.player_push_tokens(email,token,platform,token_kind) VALUES
 ('alice@example.test','ExponentPushToken[second]','android','expo'),
 ('bob@example.test','Direct APNs token','ios','apns');
INSERT INTO public.event_registrations(event_id,email,partner_email,partner_name,payment_status,status) VALUES
 (101,' ALICE@EXAMPLE.TEST ','bob@example.test','Bob','paid','registered'),
 (101,'charlie@example.test',null,null,'pending','registered'),
 (101,'dana@example.test',null,null,'paid','registered'),
 (101,'erin@example.test',null,null,'pending','registered'),
 (101,'withdrawn@example.test',null,null,'paid','withdrawn'),
 (102,'alice@example.test','bob@example.test','Bob','paid','registered'),
 (102,'solo@example.test',null,null,'pending','registered');
INSERT INTO public.tournament_participants VALUES (101,'ALICE@example.test'),(101,'withdrawn@example.test'),(101,'synced@example.test'),(101,null);
INSERT INTO auth.users(id,email) VALUES
  ('00000000-0000-0000-0000-000000000001','other@example.test'),
  ('00000000-0000-0000-0000-000000000002','custom@example.test'),
  ('00000000-0000-0000-0000-000000000003','admin@example.test');
INSERT INTO auth.sessions(id,user_id) SELECT gen_random_uuid(),id FROM auth.users;
INSERT INTO public.admin_sidebar_permissions VALUES ('CUSTOM@example.test','custom',ARRAY['email-broadcast']),('other@example.test','custom',ARRAY['players']);

SELECT pg_temp.expect(NOT has_function_privilege('anon','public.send_push_broadcast(uuid,text,text,text,text,bigint[],bigint[],text,text,text[])','EXECUTE'),'anon cannot send');
SELECT pg_temp.expect(has_function_privilege('authenticated','public.list_push_broadcasts_page(integer)','EXECUTE'),'existing authenticated history grant preserved');
SELECT pg_temp.expect(NOT has_function_privilege('authenticated','private.require_broadcast_admin()','EXECUTE'),'authority helper stays private');
SELECT pg_temp.expect(NOT has_function_privilege('authenticated','private.push_broadcast_audience(bigint[],bigint[],text,text,text[])','EXECUTE'),'internal resolver is private');
SELECT pg_temp.expect(NOT has_table_privilege('authenticated','public.push_broadcasts','SELECT'),'campaign table is private');
SELECT pg_temp.reject_all_broadcast_actions('Sign in');
SELECT pg_temp.sign_in('other@example.test');
SELECT pg_temp.reject_all_broadcast_actions('Broadcast permission required');
SELECT pg_temp.sign_in('custom@example.test');
INSERT INTO public.organisation_members VALUES (' Custom@example.test ');
SELECT pg_temp.reject_all_broadcast_actions('Broadcast permission required');
DELETE FROM public.organisation_members;
INSERT INTO public.club_members VALUES ('CUSTOM@example.test');
SELECT pg_temp.reject_all_broadcast_actions('Broadcast permission required');
DELETE FROM public.club_members;
INSERT INTO public.federation_members VALUES ('custom@example.test');
SELECT pg_temp.reject_all_broadcast_actions('Broadcast permission required');
DELETE FROM public.federation_members;
INSERT INTO public.players(id,name,email) VALUES (9,'Legacy organiser','CUSTOM@example.test');
INSERT INTO public.organisations VALUES (9,'approved');
SELECT pg_temp.reject_all_broadcast_actions('Broadcast permission required');
DELETE FROM public.organisations;
INSERT INTO public.players(id,name,email) VALUES (10,'Ambiguous profile','custom@example.test');
SELECT pg_temp.reject_all_broadcast_actions('Broadcast permission required');
DELETE FROM public.players WHERE id IN (9,10);
INSERT INTO public.admin_sidebar_permissions VALUES ('custom@example.test','custom',ARRAY['email-broadcast']);
SELECT pg_temp.reject_all_broadcast_actions('Broadcast permission required');
DELETE FROM public.admin_sidebar_permissions WHERE email='custom@example.test';
UPDATE auth.users SET deleted_at=now() WHERE email='custom@example.test';
SELECT pg_temp.reject_all_broadcast_actions('Sign in');
UPDATE auth.users SET deleted_at=NULL,banned_until=now()+interval '1 day' WHERE email='custom@example.test';
SELECT pg_temp.reject_all_broadcast_actions('Sign in');
UPDATE auth.users SET banned_until=NULL WHERE email='custom@example.test';
UPDATE auth.sessions SET not_after=now() WHERE user_id=auth.uid();
SELECT pg_temp.reject_all_broadcast_actions('Sign in');
UPDATE auth.sessions SET not_after=NULL WHERE user_id=auth.uid();
SELECT pg_temp.expect((SELECT count(*)=0 FROM public.push_outbox),'denied authority leaves the queue empty');
SELECT pg_temp.sign_in('admin@example.test');
INSERT INTO public.club_members VALUES ('admin@example.test');
SELECT pg_temp.expect((SELECT count(*)=3 FROM public.admin_push_broadcast_events()),'active platform admin retains access with a club membership');
DELETE FROM public.club_members;
SELECT pg_temp.sign_in('custom@example.test');
SELECT pg_temp.expect((SELECT count(*)=3 FROM public.admin_push_broadcast_events()),'broadcast-scoped admins can list events');
SELECT pg_temp.expect((SELECT count(*)=1 FROM public.admin_push_broadcast_players('ALICE')),'case-insensitive search');
SELECT pg_temp.expect((SELECT count(*)=0 FROM public.admin_push_broadcast_players('%')),'search does not treat wildcards as match-all');
SELECT pg_temp.expect((SELECT count(*)=0 FROM public.admin_push_broadcast_players('a')),'short search returns no players');

DO $$ DECLARE audience jsonb; result jsonb; campaign constant uuid := '10000000-0000-0000-0000-000000000001'; BEGIN
 audience := public.preview_push_broadcast(ARRAY[101,102],ARRAY[1,6]);
 PERFORM pg_temp.expect((audience->>'total')::int = 7,'deduplication across players, events and synced lists');
 PERFORM pg_temp.expect((audience->>'ready')::int = 4,'devices count people, not tokens');
 PERFORM pg_temp.expect((audience->>'disabled')::int = 2 AND (audience->>'no_device')::int = 1,'preference and device availability');
 PERFORM pg_temp.expect(NOT (audience->'recipients') @> '[{"email":"withdrawn@example.test"}]','synced list cannot re-add a withdrawal');
 PERFORM pg_temp.expect((audience->'recipients') @> '[{"email":"bob@example.test"}]','single-row partner included');
 PERFORM pg_temp.expect((public.preview_push_broadcast(ARRAY[101,102],ARRAY[1,6],'all','all',ARRAY[' ALICE@EXAMPLE.TEST '])->>'total')::int = 6,'exclusions normalise emails');
 PERFORM pg_temp.expect((public.preview_push_broadcast(ARRAY[101],ARRAY[]::bigint[],'paid','has_partner')->>'total')::int = 2,'paid partner filter includes both players and excludes synced');
 PERFORM pg_temp.expect((public.preview_push_broadcast(ARRAY[101],ARRAY[6],'paid','has_partner')->>'total')::int = 3,'individuals bypass event filters');
 PERFORM pg_temp.expect((public.preview_push_broadcast(ARRAY[101],ARRAY[]::bigint[],'pending','solo')->>'total')::int = 2,'pending solo filter');
 PERFORM pg_temp.rejects('SELECT public.preview_push_broadcast(p_payment=>''unknown'')','Invalid audience filter');
 PERFORM pg_temp.rejects('SELECT public.send_push_broadcast('''||campaign||''',''Hello'',''Message'',''https://example.test'',null)','supported app destination');
 PERFORM pg_temp.rejects('SELECT public.send_push_broadcast('''||campaign||''',''Hello'',''Message'',''/events/103'',null)','published event');
 PERFORM pg_temp.rejects('SELECT public.send_push_broadcast('''||campaign||''',''Hello'',''Message'',''/calendar'',null)','at least one recipient');
 PERFORM pg_temp.rejects('SELECT public.send_push_broadcast('''||campaign||''',''Hello'',''Message'',''/calendar'',null,p_player_ids=>ARRAY[3]::bigint[])','No selected recipients');
 PERFORM pg_temp.rejects('SELECT public.send_push_broadcast('''||campaign||''',repeat(''a'',81),''Message'',''/calendar'',null)','up to 80');
 PERFORM pg_temp.rejects('SELECT public.send_push_broadcast('''||campaign||''',''Hello'',''Message'',''/calendar'',''old'',ARRAY[101,102]::bigint[],ARRAY[1,6]::bigint[])','Audience changed');
 PERFORM pg_temp.expect((SELECT count(*)=0 FROM public.push_outbox),'rejected sends have no side effects');
 result := public.send_push_broadcast(campaign,'Hello','Message','/events/101',audience->>'fingerprint',ARRAY[101,102],ARRAY[1,6]);
 PERFORM pg_temp.expect((result->>'queued')::int = 4,'send queues only reachable players');
 PERFORM pg_temp.expect((SELECT count(*)=7 FROM public.push_outbox),'inbox receives all selected recipients');
 PERFORM pg_temp.expect((SELECT count(*)=4 FROM public.push_outbox WHERE status='pending'),'ready recipients are pending');
 PERFORM pg_temp.expect((SELECT count(*)=3 FROM public.push_outbox WHERE status='skipped'),'unreachable and opted-out recipients skipped');
 PERFORM pg_temp.expect((SELECT count(*)=1 FROM public.push_broadcasts),'campaign audit created');
 -- A safe retry succeeds even after availability has changed.
 DELETE FROM public.player_push_tokens WHERE email='alice@example.test';
 result := public.send_push_broadcast(campaign,'Hello','Message','/events/101',audience->>'fingerprint',ARRAY[101,102],ARRAY[1,6]);
 PERFORM pg_temp.expect((result->>'reused')::boolean AND (SELECT count(*)=7 FROM public.push_outbox),'idempotent retry creates no extra messages');
 PERFORM pg_temp.rejects('SELECT public.send_push_broadcast('''||campaign||''',''Changed'',''Message'',''/calendar'',null)','already used');
 PERFORM pg_temp.expect((public.list_push_broadcasts()->0->>'pending')::int = 4,'history reflects live outbox status');
END $$;
SELECT pg_temp.expect(
  NOT has_function_privilege('anon','public.claim_push_deliveries(text[])','EXECUTE')
  AND NOT has_function_privilege('authenticated','public.claim_push_deliveries(text[])','EXECUTE')
  AND NOT has_function_privilege('anon','public.claim_push_deliveries()','EXECUTE')
  AND NOT has_function_privilege('authenticated','public.claim_push_deliveries()','EXECUTE')
  AND has_function_privilege('service_role','public.claim_push_deliveries(text[])','EXECUTE')
  AND has_function_privilege('service_role','public.claim_push_deliveries()','EXECUTE'),
  'both claims remain service-role only'
);
SELECT pg_temp.expect(
  (SELECT count(*)=1 AND count(*) FILTER (
    WHERE d.status='processing' AND d.attempts=1 AND d.lease_id IS NOT NULL
      AND t.token='ExponentPushToken[2]'
  )=1 FROM public.claim_push_deliveries(ARRAY['bob@example.test']) d
  JOIN public.player_push_tokens t ON t.id=d.token_id),
  'a ready historical device is claimed with a lease and non-Expo tokens are excluded'
);
SELECT pg_temp.expect(
  (SELECT count(*)=0 FROM public.claim_push_deliveries(ARRAY['bob@example.test'])),
  'an active lease prevents duplicate delivery'
);
SELECT pg_temp.expect(
  (SELECT count(*)=1 FROM public.push_outbox WHERE expanded_at IS NOT NULL),
  'a scoped claim leaves other recipients untouched'
);
SELECT pg_temp.expect(
  (SELECT count(*)=2 FROM public.claim_push_deliveries()),
  'the existing unscoped claim still delivers other available jobs'
);

INSERT INTO public.calendar(id,event_name,is_visible,sanction_status,is_manual,is_league,registration_access) VALUES
  (104,'Native league',true,'approved',true,true,'public'),
  (105,'Restricted league',true,'approved',true,true,'code'),
  (106,'Unpublished league',true,'approved',true,true,'public'),
  (107,'Completed league',true,'approved',true,true,'public');
INSERT INTO private.native_team_leagues(event_id,revision,state,teams) VALUES
  (104,12,'published','[{"players":[{"id":"1"},{"id":"2"},{"id":"3"},{"id":"6"},{"id":"7"}]}]'),
  (105,12,'published','[{"players":[{"id":"4"}]}]'),
  (106,3,'draft','[{"players":[{"id":"4"}]}]'),
  (107,18,'completed','[{"players":[{"id":"2"}]}]');
UPDATE public.players SET approved=false WHERE id=7;
DO $$ DECLARE
  league_ids constant bigint[] := ARRAY[104,105,106,107];
  campaign constant uuid := '10000000-0000-0000-0000-000000000002';
  audience jsonb;
  result jsonb;
BEGIN
  audience := public.preview_push_broadcast(p_event_ids=>league_ids,p_player_ids=>ARRAY[2]::bigint[]);
  PERFORM pg_temp.expect((audience->>'total')::int=4 AND (audience->>'ready')::int=2
    AND (audience->>'disabled')::int=1 AND (audience->>'no_device')::int=1,
    'only approved roster members of published native leagues are included, once each');
  PERFORM pg_temp.expect(NOT (audience->'recipients') @> '[{"email":"dana@example.test"}]'
    AND NOT (audience->'recipients') @> '[{"email":"withdrawn@example.test"}]',
    'restricted, unpublished and unapproved roster data is not added');
  PERFORM pg_temp.expect((public.preview_push_broadcast(p_event_ids=>league_ids,p_payment=>'paid')->>'total')::int=0
    AND (public.preview_push_broadcast(p_event_ids=>league_ids,p_partner=>'has_partner')->>'total')::int=0,
    'registration-only filters keep league rosters out');
  UPDATE public.calendar SET is_visible=false WHERE id=104;
  PERFORM pg_temp.rejects(
    'SELECT public.send_push_broadcast('''||campaign||''',''League'',''Fixture reminder'',''/calendar'','''
      ||(audience->>'fingerprint')||''',ARRAY[104,105,106,107]::bigint[],ARRAY[2]::bigint[])','Audience changed'
  );
  UPDATE public.calendar SET is_visible=true WHERE id=104;
  PERFORM pg_temp.rejects(
    'SELECT public.send_push_broadcast('''||campaign||''',''League'',''Fixture reminder'',''/events/104?tab=Draws&tab=Results'',null)',
    'Choose a supported app destination'
  );
  PERFORM pg_temp.rejects(
    'SELECT public.send_push_broadcast('''||campaign||''',''League'',''Fixture reminder'',''/events/103?tab=Results'',null)',
    'Choose a published event destination'
  );
  result := public.send_push_broadcast(campaign,'League','Fixture reminder','/events/104?tab=Draws',audience->>'fingerprint',league_ids,ARRAY[2]::bigint[]);
  PERFORM pg_temp.expect((result->>'queued')::int=2
    AND (SELECT count(*)=4 FROM public.push_outbox WHERE title='League' AND path='/events/104?tab=Draws'),
    'league broadcast queues ready devices and writes all four exact fixture destinations');
END $$;
INSERT INTO public.calendar(id,event_name,is_visible,sanction_status,is_manual,is_league,registration_access) VALUES
  (108,'Club League',true,'approved',true,true,'public'),
  (109,'Private Club League',true,'approved',true,true,'code'),
  (110,'Draft Club League',true,'approved',true,true,'public');
INSERT INTO private.native_club_leagues VALUES
  (108,'[{"state":"completed","pools":[{"entries":[{"players":[{"id":"2"},{"id":"3"}]}],"fixtures":[{"status":"played"}]}]},
    {"state":"published","pools":[{"entries":[{"players":[{"id":"2"},{"id":"7"}]}],"fixtures":[{"status":"unplayed"}]}]},
    {"state":"draft","pools":[{"entries":[{"players":[{"id":"4"}]}]}]}]'),
  (109,'[{"state":"published","pools":[{"entries":[{"players":[{"id":"8"}]}]}]}]'),
  (110,'[{"state":"draft","pools":[{"entries":[{"players":[{"id":"8"}]}]}]}]');
DO $$ DECLARE
  campaign constant uuid := '10000000-0000-0000-0000-000000000003';
  ids constant bigint[] := ARRAY[108,109,110];
  audience jsonb; result jsonb; evidence jsonb; calendar_event public.calendar;
BEGIN
  audience:=public.preview_push_broadcast(p_event_ids=>ids);
  PERFORM pg_temp.expect((audience->>'total')::int=2 AND (audience->>'ready')::int=1
    AND (audience->>'disabled')::int=1 AND audience->'recipients' @> '[{"email":"bob@example.test"},{"email":"charlie@example.test"}]',
    'only approved Club League entries in released rounds are eligible, with their saved notification settings');
  PERFORM pg_temp.expect((public.preview_push_broadcast(p_event_ids=>ids,p_partner=>'has_partner')->>'total')::int=0,
    'registration-only partner filters do not infer a Club League payment or partnership registration');
  result:=public.send_push_broadcast(campaign,'Club League','Round results released','/events/108?tab=Results',audience->>'fingerprint',ids);
  PERFORM pg_temp.expect((result->>'queued')::int=1
    AND (SELECT count(*)=2 FROM public.push_outbox WHERE title='Club League' AND path='/events/108?tab=Results'),
    'Club League broadcast uses the reviewed exact results destination and queues only ready recipients');
  SELECT * INTO calendar_event FROM public.calendar WHERE id=108;
  evidence:=private.admin_migration_event_evidence(calendar_event,'team_league',null,false);
  PERFORM pg_temp.expect(evidence @> '{"state":"native","eventType":"club_league","evidence":{"draw":"published","roster":"published","results":"published","schedule":"pending","points":"not_applicable"}}'::jsonb,
    'migration review distinguishes native Club League evidence');
  SELECT * INTO calendar_event FROM public.calendar WHERE id=110;
  evidence:=private.admin_migration_event_evidence(calendar_event,'team_league',null,false);
  PERFORM pg_temp.expect(evidence @> '{"state":"setup","eventType":"club_league","evidence":{"roster":"pending"}}'::jsonb,
    'a private native draft reports Club League setup without public roster evidence');
END $$;
-- The native Club League registration fixture verifies which writes can create
-- an invitation. This test uses the installed queue and delivery preferences.
CREATE TABLE private.native_club_signup_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event_id bigint,round_number integer,partner_id bigint,status text
);
ALTER TABLE public.push_outbox ADD COLUMN IF NOT EXISTS obsolete boolean NOT NULL DEFAULT false;
\ir ../supabase/migrations/20261203081000_native_club_league_invitation_push.sql
INSERT INTO private.native_club_signup_requests(event_id,round_number,partner_id,status) VALUES
  (108,2,2,'invited'),(108,2,5,'invited'),(108,2,7,'invited'),(108,2,4,'pending');
SELECT pg_temp.expect(
  (SELECT count(*)=2 AND count(*) FILTER (WHERE email='bob@example.test' AND status='pending')=1
    AND count(*) FILTER (WHERE email='erin@example.test' AND status='skipped')=1
    AND bool_and(path='/events/108?tab=Overview' AND data @> '{"eventId":"108","round":2}'::jsonb)
   FROM public.push_outbox WHERE type='partner_invite'),
  'an exact Club League invitation is queued once for its approved partner and respects push preferences'
);
WITH claimed AS MATERIALIZED (
  SELECT * FROM public.claim_push_deliveries(ARRAY['bob@example.test','erin@example.test'])
)
SELECT pg_temp.expect(
  (SELECT count(*)=1 AND bool_and(o.email='bob@example.test' AND c.status='processing' AND t.token='ExponentPushToken[2]')
   FROM claimed c JOIN public.push_outbox o ON o.id=c.outbox_id
   JOIN public.player_push_tokens t ON t.id=c.token_id WHERE o.type='partner_invite'),
  'the dispatch worker claims the invitation for the opted-in partner device'
);
SELECT public.enqueue_push('bob@example.test','partner_invite','Tournament invitation','Generic invite','/events/101','{}');
UPDATE private.native_club_signup_requests SET status='pending' WHERE partner_id=2;
SELECT pg_temp.expect((SELECT
  count(*) FILTER (WHERE title='Club League partner invitation' AND obsolete)=1
    AND count(*) FILTER (WHERE title='Tournament invitation' AND NOT obsolete)=1
  FROM public.push_outbox WHERE type='partner_invite'),
  'resolving an invitation supersedes only its exact queued notice, independent of ordinary partner pushes');
SELECT 'Push broadcast integration checks passed' AS result;
ROLLBACK;
