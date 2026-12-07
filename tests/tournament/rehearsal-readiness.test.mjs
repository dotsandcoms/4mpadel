import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import test from 'node:test';

const socket = process.env.FOURM_REHEARSAL_CHECK_SOCKET;
const database = 'fourm_rehearsal_readiness_test';
const sql = relativePath => readFileSync(new URL(relativePath, import.meta.url), 'utf8');

test('rehearsal report detects missing and drifted catalog contracts', { skip: !socket && 'Set FOURM_REHEARSAL_CHECK_SOCKET for a disposable PostgreSQL instance' }, () => {
    assert.ok(isAbsolute(socket), 'Use a local PostgreSQL socket directory');
    const port = process.env.FOURM_REHEARSAL_CHECK_PORT || '55439';
    const source = [
        `DO $$ BEGIN
            IF current_database() <> '${database}' OR current_user <> 'postgres' OR inet_server_addr() IS NOT NULL
              OR EXISTS (SELECT FROM pg_namespace WHERE nspname IN ('auth', 'private'))
              OR EXISTS (SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace)
              OR EXISTS (SELECT FROM pg_proc WHERE pronamespace = 'public'::regnamespace) THEN
                RAISE EXCEPTION 'Use the empty disposable ${database} database over a local socket';
            END IF;
        END $$;`,
        'BEGIN;',
        'SET LOCAL client_min_messages = warning;',
        `CREATE TEMP VIEW rehearsal_readiness AS ${sql('../../scripts/check-tournament-rehearsal.sql')}`,
        `CREATE FUNCTION pg_temp.expect_issue(p_interface text, p_status text) RETURNS void LANGUAGE plpgsql AS $$
        BEGIN
            IF NOT EXISTS (
                SELECT FROM pg_temp.rehearsal_readiness r, jsonb_array_elements(r.issues) AS issue
                WHERE issue->>'interface' = p_interface AND issue->>'status' = p_status
            ) THEN RAISE EXCEPTION 'Expected catalog issue % for %', p_status, p_interface; END IF;
        END;
        $$;
        DO $$ BEGIN
            ASSERT (SELECT count(*) = 5 AND bool_and(NOT phase_ready AND NOT rehearsal_ready) FROM pg_temp.rehearsal_readiness);
        END $$;
        SELECT pg_temp.expect_issue('public.calendar', 'missing');
        DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
        DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
        DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
        CREATE SCHEMA auth;
        CREATE SCHEMA private;
        CREATE TABLE auth.users(deleted_at timestamptz, banned_until timestamptz, is_anonymous boolean);
        CREATE TABLE auth.sessions(not_after timestamptz);
        CREATE TABLE public.calendar(id bigint PRIMARY KEY, organization_id uuid, event_status text, is_visible boolean,
            registration_access text, sanction_status text, cancelled_at timestamptz);
        CREATE TABLE public.organisations(id bigint);
        CREATE TABLE public.organisation_members(id bigint);
        CREATE TABLE public.tournament_access(id bigint);
        CREATE TABLE public.admin_sidebar_permissions(id bigint);
        CREATE TABLE public.license_seasons(year integer);
        CREATE TABLE public.annual_licenses(valid_from date, revoked_at timestamptz);
        CREATE TABLE public.temporary_licenses(revoked_at timestamptz);
        -- These signatures stand in for installed account and licence routines. The check only reads their ACLs.
        CREATE FUNCTION public.account_is_active() RETURNS boolean LANGUAGE sql AS 'SELECT true';
        CREATE FUNCTION private.permission_actor_active() RETURNS boolean LANGUAGE sql AS 'SELECT true';
        CREATE FUNCTION private.admin_module(text) RETURNS boolean LANGUAGE sql AS 'SELECT true';
        CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql AS 'SELECT true';
        CREATE FUNCTION public.is_super_admin(text) RETURNS boolean LANGUAGE sql AS 'SELECT true';
        CREATE FUNCTION public.is_4m_admin() RETURNS boolean LANGUAGE sql AS 'SELECT true';
        CREATE FUNCTION public.is_org_admin(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT true';
        CREATE FUNCTION public.has_full_license(bigint,integer) RETURNS boolean LANGUAGE sql AS 'SELECT true';
        CREATE FUNCTION public.player_license_eligibility(bigint,bigint) RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb';
        REVOKE ALL ON FUNCTION public.account_is_active(), private.permission_actor_active(), private.admin_module(text) FROM PUBLIC, anon;
        GRANT EXECUTE ON FUNCTION public.account_is_active(), private.permission_actor_active(), private.admin_module(text) TO authenticated;
        CREATE TABLE public.tournament_divisions(id uuid PRIMARY KEY, event_id bigint, name text, is_active boolean);
        CREATE TABLE public.event_registrations(id uuid PRIMARY KEY, event_id bigint, division_id uuid, division text, status text);
        CREATE TABLE public.players(id bigint PRIMARY KEY);
        CREATE TABLE public.payment_refunds(id uuid PRIMARY KEY, reason text);
        CREATE TABLE public.event_play_days(event_id bigint, play_date date, is_removed boolean);
        CREATE UNIQUE INDEX fixture_partial_days ON public.event_play_days(play_date, event_id) WHERE NOT is_removed;
        DO $$ BEGIN
            ASSERT (SELECT phase_ready AND NOT rehearsal_ready FROM pg_temp.rehearsal_readiness WHERE phase = 'Account and licensing');
        END $$;
        SELECT pg_temp.expect_issue('public.event_play_days (event_id,play_date)', 'missing_usable_unique_index');
        SELECT pg_temp.expect_issue('public.tournament_divisions.cancelled_at', 'missing_column');
        SELECT pg_temp.expect_issue('public.event_registrations.reject_cancelled_division_entry', 'missing_or_inactive_trigger');
        SAVEPOINT account_drift;
        ALTER TABLE public.annual_licenses ALTER COLUMN valid_from TYPE text;
        GRANT EXECUTE ON FUNCTION private.permission_actor_active() TO anon;
        SELECT pg_temp.expect_issue('public.annual_licenses.valid_from', 'unexpected_column_type');
        SELECT pg_temp.expect_issue('private.permission_actor_active()', 'unexpected_execute_grant');
        ROLLBACK TO SAVEPOINT account_drift;
        CREATE UNIQUE INDEX fixture_usable_days ON public.event_play_days(play_date, event_id) INCLUDE (is_removed);`,
        sql('../../supabase/migrations/20260914160000_division_cancellation.sql'),
        sql('../../supabase/migrations/20260819_native_draw_data_model.sql'),
        `CREATE TABLE public.native_draw_announcements(id uuid PRIMARY KEY, event_id bigint, division_id uuid, draw_id uuid, is_active boolean);
        ALTER TABLE public.native_draw_announcements ENABLE ROW LEVEL SECURITY;
        CREATE POLICY "Public read native draw announcements" ON public.native_draw_announcements FOR SELECT USING (is_active);
        GRANT SELECT ON public.draws, public.native_draw_announcements TO anon, authenticated;
        SELECT pg_temp.expect_issue('public.draws / Public read published native draws', 'missing_public_visibility_guard');
        SELECT pg_temp.expect_issue('public.native_draw_announcements / Public read native draw announcements', 'missing_public_visibility_guard');`,
        sql('../../supabase/migrations/20261207060000_guard_public_native_draw_visibility.sql'),
        `DO $$ BEGIN
            ASSERT NOT EXISTS (
              SELECT FROM pg_temp.rehearsal_readiness r, jsonb_array_elements(r.issues) AS issue
              WHERE issue->>'interface' IN (
                'public.event_play_days (event_id,play_date)', 'public.tournament_divisions.cancelled_at',
                'public.event_registrations.reject_cancelled_division_entry', 'public.draws', 'public.native_draw_announcements',
                'public.draws / Public read published native draws', 'public.native_draw_announcements / Public read native draw announcements'
              )
            );
        END $$;
        ALTER TABLE public.event_registrations DISABLE TRIGGER reject_cancelled_division_entry;
        REVOKE SELECT ON public.draws FROM anon;
        SELECT pg_temp.expect_issue('public.event_registrations.reject_cancelled_division_entry', 'missing_or_inactive_trigger');
        SELECT pg_temp.expect_issue('public.draws', 'unexpected_public_read_access');
        ROLLBACK;`,
    ].join('\n');
    const result = spawnSync('psql', ['-Xq', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-p', port, '-U', 'postgres', '-d', database],
        { input: source, encoding: 'utf8', timeout: 20_000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
});
