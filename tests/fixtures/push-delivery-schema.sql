-- Synthetic prerequisites for the shared push and mobile delivery migrations.
CREATE SCHEMA auth;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb
$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;

CREATE TABLE public.players(id bigint PRIMARY KEY, name text, email text);
CREATE TABLE public.calendar(id bigint PRIMARY KEY, event_name text, start_date timestamptz, is_visible boolean DEFAULT true, sanction_status text, event_status text);
CREATE TABLE public.event_registrations(id uuid DEFAULT gen_random_uuid(), event_id bigint, division_id uuid, email text, partner_email text, partner_name text, payment_status text, status text DEFAULT 'registered');
CREATE TABLE public.tournament_divisions(id uuid PRIMARY KEY);
CREATE TABLE public.draws(id uuid PRIMARY KEY);

\ir ../../supabase/migrations/20260814_player_push_notifications.sql
\ir ../../mobile/supabase/migrations/20260925100000_push_delivery.sql
