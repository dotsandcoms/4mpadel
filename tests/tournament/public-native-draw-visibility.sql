RESET ROLE;
SAVEPOINT public_native_draw_visibility;

-- Match the hosted announcement shape and public/manager policies used by the
-- draw clients. The historical table creation predates the tracked migrations.
CREATE TABLE public.native_draw_announcements (
    id uuid PRIMARY KEY,
    event_id bigint NOT NULL REFERENCES public.calendar(id),
    division_id uuid REFERENCES public.tournament_divisions(id),
    draw_id uuid REFERENCES public.draws(id),
    is_active boolean NOT NULL DEFAULT true,
    CHECK (draw_id IS NULL OR division_id IS NOT NULL)
);
ALTER TABLE public.native_draw_announcements ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Managers manage native draw announcements" ON public.native_draw_announcements FOR ALL
USING (public.can_manage_native_draw(event_id)) WITH CHECK (public.can_manage_native_draw(event_id));
CREATE POLICY "Public read native draw announcements" ON public.native_draw_announcements FOR SELECT
USING (is_active AND EXISTS (
    SELECT 1 FROM public.draws d
    WHERE d.event_id = native_draw_announcements.event_id AND d.status IN ('published', 'in_progress', 'completed')
));
GRANT SELECT ON public.draw_standings, public.draw_match_sets, public.native_draw_announcements TO anon, authenticated;

DO $$
DECLARE table_name text;
BEGIN
    FOREACH table_name IN ARRAY ARRAY['draws', 'draw_groups', 'draw_entries', 'draw_matches', 'draw_match_sets', 'draw_standings', 'native_draw_announcements']
    LOOP
        EXECUTE format('CREATE POLICY account_must_exist ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.account_is_active()))', table_name);
    END LOOP;
END;
$$;

\ir ../../supabase/migrations/20261207060000_guard_public_native_draw_visibility.sql

CREATE FUNCTION pg_temp.native_visibility_id(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
    SELECT ('3facee01-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

CREATE TEMP TABLE native_visibility_cases AS
SELECT * FROM (VALUES
    (1, true, 'active', 'public', 'approved', false, 'published'),
    (2, NULL, NULL, NULL, NULL, false, 'completed'),
    (3, true, 'archived', 'public', 'approved', false, 'completed'),
    (4, true, 'active', 'public', 'approved', false, 'in_progress'),
    (5, NULL, '', '', '', false, 'completed'),
    (6, false, 'active', 'public', 'approved', false, 'published'),
    (7, true, 'cancelled', 'public', 'approved', false, 'completed'),
    (8, true, 'CaNcElEd', 'public', 'approved', false, 'published'),
    (9, true, 'active', 'public', 'approved', true, 'published'),
    (10, true, 'private', 'public', 'approved', false, 'published'),
    (11, true, 'WITHDRAWN', 'public', 'approved', false, 'published'),
    (12, true, 'draft', 'public', 'approved', false, 'published'),
    (13, true, 'pending', 'public', 'approved', false, 'published'),
    (14, true, 'active', 'invite_only', 'approved', false, 'published'),
    (15, true, 'active', 'public', 'pending', false, 'published'),
    (16, true, 'active', 'public', 'approved', false, 'published'),
    (17, true, 'active', 'public', 'approved', false, 'draft'),
    (18, true, 'active', 'public', 'approved', false, 'archived'),
    (19, true, 'active', 'public', 'approved', false, 'published')
) AS cases(n, is_visible, event_status, registration_access, sanction_status, cancelled, draw_status);

INSERT INTO public.calendar (id, event_name, organisation_id, organization_id, is_visible, event_status, registration_access, sanction_status, cancelled_at)
SELECT 99600 + n, 'Synthetic publication event ' || n,
       CASE WHEN n IN (6, 17) THEN pg_temp.native_visibility_id(103) END,
       CASE WHEN n IN (6, 17) THEN pg_temp.native_visibility_id(103) END,
       is_visible, event_status, registration_access, sanction_status, CASE WHEN cancelled THEN now() END
FROM pg_temp.native_visibility_cases;

INSERT INTO public.tournament_divisions (id, event_id, name, is_active, cancelled_at)
SELECT pg_temp.native_visibility_id(n), 99600 + n, 'Synthetic division ' || n, n NOT IN (5, 16), CASE WHEN n = 16 THEN now() END
FROM pg_temp.native_visibility_cases;
INSERT INTO public.tournament_divisions (id, event_id, name) VALUES
    (pg_temp.native_visibility_id(20), 99616, 'Published alongside cancelled division'),
    (pg_temp.native_visibility_id(22), 99604, 'Division belonging to a different event');

INSERT INTO public.draws (id, event_id, division_id, format, status)
SELECT pg_temp.native_visibility_id(n), 99600 + n, pg_temp.native_visibility_id(CASE WHEN n = 19 THEN 22 ELSE n END), 'group_only', draw_status
FROM pg_temp.native_visibility_cases;
INSERT INTO public.draws (id, event_id, division_id, draw_kind, format, status) VALUES
    (pg_temp.native_visibility_id(20), 99616, pg_temp.native_visibility_id(20), 'main', 'group_only', 'published'),
    (pg_temp.native_visibility_id(21), 99617, pg_temp.native_visibility_id(17), 'silver', 'group_only', 'published');

INSERT INTO public.draw_groups (id, draw_id, name)
SELECT d.id, d.id, 'Synthetic group' FROM public.draws d WHERE d.event_id BETWEEN 99601 AND 99619;
INSERT INTO public.draw_entries (id, draw_id, group_id, team_name, player_one_name)
SELECT g.id, g.draw_id, g.id, 'Synthetic team', 'Synthetic player' FROM public.draw_groups g WHERE g.id::text LIKE '3facee01-%';
INSERT INTO public.draw_matches (id, draw_id, group_id, stage, round_code, round_label, entry_one_id)
SELECT e.id, e.draw_id, e.group_id, 'group', 'group', 'Synthetic round', e.id FROM public.draw_entries e WHERE e.id::text LIKE '3facee01-%';
INSERT INTO public.draw_match_sets (id, match_id, set_number, entry_one_games, entry_two_games)
SELECT m.id, m.id, 1, 6, 2 FROM public.draw_matches m WHERE m.id::text LIKE '3facee01-%';
INSERT INTO public.draw_standings (id, draw_id, group_id, entry_id)
SELECT e.id, e.draw_id, e.group_id, e.id FROM public.draw_entries e WHERE e.id::text LIKE '3facee01-%';

INSERT INTO public.native_draw_announcements (id, event_id, division_id, draw_id, is_active)
SELECT d.id, d.event_id,
       CASE WHEN d.id <> pg_temp.native_visibility_id(1) THEN d.division_id END,
       CASE WHEN d.id NOT IN (pg_temp.native_visibility_id(1), pg_temp.native_visibility_id(2), pg_temp.native_visibility_id(16)) THEN d.id END,
       d.id <> pg_temp.native_visibility_id(5)
FROM public.draws d WHERE d.event_id BETWEEN 99601 AND 99619;
INSERT INTO public.native_draw_announcements (id, event_id, division_id, draw_id) VALUES
    (pg_temp.native_visibility_id(22), 99601, pg_temp.native_visibility_id(4), pg_temp.native_visibility_id(4));

INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    (pg_temp.native_visibility_id(100), 'draw-manager@example.test', '{}'),
    (pg_temp.native_visibility_id(101), 'draw-spectator@example.test', '{}'),
    (pg_temp.native_visibility_id(102), 'inactive-draw-spectator@example.test', '{"inactive":true}');
CREATE OR REPLACE FUNCTION public.is_org_admin(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT $1 = '3facee01-0000-4000-8000-000000000103'::uuid AND auth.uid() = '3facee01-0000-4000-8000-000000000100'::uuid;
$$;

CREATE FUNCTION pg_temp.expect_native_visibility(expected_draws integer[], expected_notices integer[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    table_name text;
    actual integer[];
    expected integer[];
BEGIN
    FOREACH table_name IN ARRAY ARRAY['draws', 'draw_groups', 'draw_entries', 'draw_matches', 'draw_match_sets', 'draw_standings', 'native_draw_announcements']
    LOOP
        EXECUTE format(
            'SELECT ARRAY(SELECT right(id::text, 12)::integer FROM public.%I WHERE id::text LIKE %L ORDER BY id)',
            table_name, '3facee01-%'
        ) INTO actual;
        expected := CASE WHEN table_name = 'native_draw_announcements' THEN expected_notices ELSE expected_draws END;
        IF actual IS DISTINCT FROM expected THEN
            RAISE EXCEPTION 'Unexpected visible % for %: expected %, saw %', table_name, current_user, expected, actual;
        END IF;
    END LOOP;
END;
$$;

SELECT set_config('request.jwt.claim.sub', '', true) AS anon_actor \gset
SET ROLE anon;
SELECT pg_temp.expect_native_visibility(ARRAY[1,2,3,4,5,20,21], ARRAY[1,2,3,4,20,21]) AS anon_visibility \gset

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', pg_temp.native_visibility_id(101)::text, true) AS spectator_actor \gset
SELECT pg_temp.expect_native_visibility(ARRAY[1,2,3,4,5,20,21], ARRAY[1,2,3,4,20,21]) AS spectator_visibility \gset
SELECT set_config('request.jwt.claim.sub', pg_temp.native_visibility_id(100)::text, true) AS manager_actor \gset
SELECT pg_temp.expect_native_visibility(ARRAY[1,2,3,4,5,6,17,20,21], ARRAY[1,2,3,4,6,17,20,21]) AS manager_visibility \gset
SELECT set_config('request.jwt.claim.sub', pg_temp.native_visibility_id(102)::text, true) AS inactive_actor \gset
SELECT pg_temp.expect_native_visibility(ARRAY[]::integer[], ARRAY[]::integer[]) AS inactive_visibility \gset

RESET ROLE;
ROLLBACK TO SAVEPOINT public_native_draw_visibility;
RELEASE SAVEPOINT public_native_draw_visibility;
