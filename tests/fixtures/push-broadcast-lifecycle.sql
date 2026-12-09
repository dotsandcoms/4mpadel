\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'fourm_push_lifecycle_test' OR inet_server_addr() IS NOT NULL
    OR to_regclass('public.push_outbox') IS NOT NULL THEN
    RAISE EXCEPTION 'Use a fresh local push replay database over a Unix socket.';
  END IF;
END $$;

CREATE ROLE anon;
CREATE ROLE service_role BYPASSRLS;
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
\ir ../../mobile/supabase/migrations/20260928100000_scoped_push_testing.sql
\ir ../../supabase/migrations/20261021101301_admin_push_broadcasts.sql
\ir ../../mobile/supabase/migrations/20261110091239_push_broadcast_home_and_paginated_history.sql
\ir ../../supabase/migrations/20261120065830_align_admin_push_broadcast_authority.sql
\ir ../../mobile/supabase/migrations/20261201140301_align_push_delivery_recipient_matching.sql
\ir ../../mobile/supabase/migrations/20261201140312_serialise_push_delivery_rollups.sql
\ir ../../supabase/migrations/20261202051430_open_broadcast_event_sections.sql

-- Existing accounts and entries arrived before this send. Keep setup from generating an unrelated outbox.
ALTER TABLE public.players DISABLE TRIGGER notify_player_created;
ALTER TABLE public.event_registrations DISABLE TRIGGER notify_registration_change;
ALTER TABLE public.event_registrations DISABLE TRIGGER notify_single_row_partner;
INSERT INTO public.calendar(id,event_name,event_status,sanction_status,is_visible)
VALUES (101,'Fictional 4M Gold','active','approved',true),(102,'Unrelated event','active','approved',true);
INSERT INTO public.players(id,name,email,notification_prefs)
VALUES (201,'Ready Player','ready@example.test','{}'),(202,'Muted Player','muted@example.test','{"admin_broadcast":false}'),
  (203,'Inbox Only','inbox@example.test','{}'),(204,'Other Event Player','outside@example.test','{}');
INSERT INTO public.event_registrations(event_id,email,partner_email,partner_name,status,payment_status)
VALUES (101,'READY@example.test','inbox@example.test','Inbox Only','registered','paid'),
  (101,'muted@example.test',NULL,NULL,'registered','paid'),(102,'outside@example.test',NULL,NULL,'registered','paid');
INSERT INTO public.player_push_tokens(email,token,platform,token_kind)
VALUES (' READY@EXAMPLE.TEST ','ExponentPushToken[ready-ios]','ios','expo'),
  ('ready@example.test','ExponentPushToken[ready-android]','android','expo'),
  ('ready@example.test','direct-apns-token','ios','apns'),
  ('muted@example.test','ExponentPushToken[muted]','ios','expo'),
  ('outside@example.test','ExponentPushToken[outside]','ios','expo');
