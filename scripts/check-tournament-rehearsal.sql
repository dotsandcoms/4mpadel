-- Catalog check for the first isolated New Admin draw-to-points rehearsal.
-- This query reads the database catalog. Both ready flags are booleans.
with phases(step, phase) as (
  values (1, 'Account and licensing'), (2, 'Preparation and draws'),
    (3, 'Court bookings and results'), (4, 'Seeding and awards'), (5, 'Player readback')
), checks(step, kind, interface, expected) as (
  values
    (1, 'role', 'anon', null),
    (1, 'role', 'authenticated', null),
    (1, 'role', 'service_role', null),
    (1, 'function', 'public.account_is_active()', 'staff'),
    (1, 'function', 'private.permission_actor_active()', 'staff'),
    (1, 'function', 'private.admin_module(text)', 'staff'),
    (1, 'function', 'public.is_super_admin()', null),
    (1, 'function', 'public.is_super_admin(text)', null),
    (1, 'function', 'public.has_full_license(bigint,integer)', 'public'),
    (1, 'function', 'public.player_license_eligibility(bigint,bigint)', 'public'),
    (1, 'relation', 'public.calendar', null),
    (1, 'relation', 'public.organisations', null),
    (1, 'relation', 'public.organisation_members', null),
    (1, 'relation', 'public.tournament_access', null),
    (1, 'relation', 'public.admin_sidebar_permissions', null),
    (1, 'relation', 'public.license_seasons', null),
    (1, 'column', 'auth.users.deleted_at', 'timestamp with time zone'),
    (1, 'column', 'auth.users.banned_until', 'timestamp with time zone'),
    (1, 'column', 'auth.users.is_anonymous', 'boolean'),
    (1, 'column', 'auth.sessions.not_after', 'timestamp with time zone'),
    (1, 'column', 'public.annual_licenses.valid_from', 'date'),
    (1, 'column', 'public.annual_licenses.revoked_at', 'timestamp with time zone'),
    (1, 'column', 'public.temporary_licenses.revoked_at', 'timestamp with time zone'),
    (2, 'function', 'public.tm_list_events()', 'staff'),
    (2, 'function', 'public.tm_snapshot(bigint)', 'staff'),
    (2, 'function', 'public.tm_save_registration(bigint,uuid,uuid,jsonb,text)', 'staff'),
    (2, 'function', 'public.tm_save_division(bigint,uuid,text,boolean)', 'staff'),
    (2, 'function', 'public.tm_confirm(bigint,uuid,text,jsonb,integer)', 'staff'),
    (2, 'function', 'public.tm_save_draw(bigint,uuid,integer,jsonb)', 'staff'),
    (2, 'function', 'public.tm_publish_draw(bigint,uuid,timestamptz)', 'staff'),
    (2, 'function', 'public.tm_host_draw_preparation(uuid,bigint,text,jsonb)', 'staff'),
    (2, 'function', 'public.tm_opening_pairing(bigint,uuid,text,jsonb,uuid)', 'staff'),
    (2, 'relation', 'public.tournament_confirmations', null),
    (2, 'column', 'public.calendar.cancelled_at', 'timestamp with time zone'),
    (2, 'column', 'public.calendar.registration_access', 'text'),
    (2, 'column', 'public.calendar.sanction_status', 'text'),
    (2, 'column', 'public.tournament_divisions.cancelled_at', 'timestamp with time zone'),
    (2, 'trigger', 'public.event_registrations.reject_cancelled_division_entry', 'public.reject_cancelled_division_entry()'),
    (2, 'unique_index', 'public.draws', 'division_id,draw_kind'),
    (3, 'relation', 'public.tournament_schedules', null),
    (3, 'relation', 'public.tournament_finalisations', null),
    (3, 'column', 'public.event_play_days.is_removed', 'boolean'),
    (3, 'column', 'public.draw_matches.americano_fixture_key', 'text'),
    (3, 'column', 'public.draw_matches.not_before', 'timestamp with time zone'),
    (3, 'column', 'public.draw_matches.match_duration_minutes', 'integer'),
    (3, 'unique_index', 'public.event_play_days', 'event_id,play_date'),
    (3, 'unique_index', 'public.draw_matches', 'americano_fixture_key,draw_id'),
    (3, 'function', 'public.tm_save_settings(bigint,jsonb,jsonb,integer)', 'staff'),
    (3, 'function', 'public.tm_save_schedule(bigint,integer,text,jsonb,jsonb,jsonb)', 'staff'),
    (3, 'function', 'public.tm_publish_schedule(bigint,integer)', 'staff'),
    (3, 'function', 'public.tm_host_schedule(uuid,bigint,text,jsonb)', 'staff'),
    (3, 'function', 'public.tm_record_result(bigint,uuid,timestamptz,jsonb)', 'staff'),
    (3, 'function', 'public.tm_record_live_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)', 'staff'),
    (3, 'function', 'public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)', 'staff'),
    (3, 'function', 'public.native_record_reviewed_main_result(uuid,bigint,uuid,timestamptz,uuid,timestamptz,jsonb)', 'staff'),
    (3, 'function', 'public.tm_qualify_reviewed(bigint,jsonb)', 'staff'),
    (3, 'function', 'public.tm_host_group_qualification(uuid,bigint,text,jsonb)', 'staff'),
    (3, 'function', 'public.tm_finalise(bigint,uuid)', 'staff'),
    (3, 'function', 'public.tm_review_division_finalisation(bigint,uuid)', 'staff'),
    (3, 'function', 'public.tm_finalise_reviewed_division(bigint,uuid,text)', 'staff'),
    (4, 'relation', 'public.ranking_points_table', null),
    (4, 'relation', 'public.player_ranking_points', null),
    (4, 'relation', 'private.native_sapa_main_ranking_editions', null),
    (4, 'column', 'public.tournament_divisions.seeding_ranking_source', 'text'),
    (4, 'function', 'public.tm_review_native_sapa_seeding(bigint,uuid,text,integer,uuid)', 'staff'),
    (4, 'function', 'public.tm_confirm_native_sapa_seeding(bigint,uuid,jsonb,jsonb,integer,text,uuid)', 'staff'),
    (4, 'function', 'public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb)', 'staff'),
    (4, 'function', 'public.confirm_admin_native_ranking_awards(bigint,uuid,uuid,uuid)', 'staff'),
    (4, 'function', 'public.review_admin_native_sapa_ranking_edition(text,date,uuid[],text,integer)', 'staff'),
    (4, 'function', 'public.confirm_admin_native_sapa_ranking_edition(text,date,uuid,boolean)', 'staff'),
    (5, 'public_read', 'public.draws', null),
    (5, 'public_read', 'public.draw_groups', null),
    (5, 'public_draw_entry_read', 'public.draw_entries', null),
    (5, 'public_read', 'public.draw_matches', null),
    (5, 'public_read', 'public.draw_match_sets', null),
    (5, 'public_read', 'public.draw_standings', null),
    (5, 'public_read', 'public.native_draw_announcements', null),
    (5, 'draw_visibility', 'public.draws', 'Public read published native draws'),
    (5, 'announcement_visibility', 'public.native_draw_announcements', 'Public read native draw announcements'),
    (5, 'column', 'private.native_team_leagues.pools', 'jsonb'),
    (5, 'function', 'private.native_draw_has_public_scope(bigint,uuid)', 'public'),
    (5, 'function', 'public.get_public_native_team_league_with_pools(bigint)', 'public'),
    (5, 'function', 'public.get_event_points_sheet(bigint)', 'public'),
    (5, 'function', 'public.get_public_player_upcoming_fixtures(bigint)', 'public'),
    (5, 'function', 'public.get_public_player_completed_matches(bigint)', 'public'),
    (5, 'function', 'public.get_public_player_native_matches(bigint)', 'public'),
    (5, 'function', 'public.get_public_player_competition_results(bigint)', 'public'),
    (5, 'function', 'public.get_public_native_sapa_main_ranking_edition(text,integer)', 'public'),
    (5, 'function', 'public.get_public_native_ranking_breakdown(text,text,integer)', 'public')
), objects as materialized (
  select checks.*,
    case when kind = 'function' then to_regprocedure(interface)::oid end as routine,
    case when kind = 'role' then to_regrole(interface)::oid end as role_id,
    case when kind in ('column', 'trigger') then to_regclass(split_part(interface, '.', 1) || '.' || split_part(interface, '.', 2))::oid
      when kind <> 'function' and kind <> 'role' then to_regclass(interface)::oid end as relation,
    to_regrole('anon')::oid as anon_role,
    to_regrole('authenticated')::oid as authenticated_role
  from checks
), evidence as (
  select o.step,
    case when kind = 'unique_index' then interface || ' (' || expected || ')'
      when kind in ('draw_visibility', 'announcement_visibility') then interface || ' / ' || expected
      else interface end as interface,
    case
      when kind = 'role' and role_id is null then 'missing'
      when routine is null and relation is null and kind <> 'role' then 'missing'
      when kind = 'function' and expected in ('staff', 'public')
        and (
          has_function_privilege(authenticated_role, routine, 'EXECUTE') is distinct from true
          or has_function_privilege(anon_role, routine, 'EXECUTE') is distinct from (expected = 'public')
        ) then 'unexpected_execute_grant'
      when kind = 'column' and a.attnum is null then 'missing_column'
      when kind = 'column' and a.atttypid <> to_regtype(expected) then 'unexpected_column_type'
      when kind = 'trigger' and not exists (
          select from pg_trigger t where t.tgrelid = o.relation
            and t.tgname = split_part(o.interface, '.', 3) and t.tgenabled in ('O', 'A')
            and t.tgfoid = to_regprocedure(o.expected) and t.tgtype = 23
        ) then 'missing_or_inactive_trigger'
      when kind = 'unique_index' and not exists (
          select from pg_index i where i.indrelid = o.relation and i.indisunique
            and i.indisvalid and i.indisready and i.indimmediate and i.indpred is null
            and i.indexprs is null
            and o.expected = (
              select string_agg(k.attname, ',' order by k.attname)
              from unnest(i.indkey) with ordinality as keys(attnum, position)
              join pg_attribute k on k.attrelid = i.indrelid and k.attnum = keys.attnum
              where keys.position <= i.indnkeyatts
            )
        ) then 'missing_usable_unique_index'
      when kind = 'public_read' and (
          c.relrowsecurity is distinct from true
          or has_table_privilege(anon_role, relation, 'SELECT') is distinct from true
          or has_table_privilege(authenticated_role, relation, 'SELECT') is distinct from true
        ) then 'unexpected_public_read_access'
      when kind = 'public_draw_entry_read' and (
          c.relrowsecurity is distinct from true
          or exists (
            select from unnest(array['id','draw_id','source_registration_id','player_one_id','player_two_id','team_name',
              'player_one_name','player_two_name','seed_number','seeding_value','group_id','status','created_at','snapshot']) field(name)
            left join pg_attribute entry_column on entry_column.attrelid=o.relation and entry_column.attname=field.name
              and entry_column.attnum>0 and not entry_column.attisdropped
            cross join (values (o.anon_role),(o.authenticated_role)) reader(role_id)
            where entry_column.attnum is null
              or has_column_privilege(reader.role_id,o.relation,entry_column.attnum,'SELECT') is distinct from (field.name<>'snapshot')
          )
          or has_function_privilege(authenticated_role,to_regprocedure('public.native_draw_manager_entries(bigint,uuid)'),'EXECUTE')
            is distinct from true
          or has_function_privilege(anon_role,to_regprocedure('public.native_draw_manager_entries(bigint,uuid)'),'EXECUTE')
            is distinct from false
        ) then 'unexpected_draw_entry_projection'
      when kind in ('draw_visibility', 'announcement_visibility') and not exists (
          select from pg_policy p where p.polrelid = o.relation and p.polname = o.expected and p.polcmd = 'r'
            and p.polroles @> array[o.anon_role, o.authenticated_role]
            and 0 <> all(p.polroles)
            and case when o.kind = 'draw_visibility' then exists (
                select from pg_depend d where d.classid = 'pg_policy'::regclass and d.objid = p.oid
                  and d.refclassid = 'pg_proc'::regclass
                  and d.refobjid = to_regprocedure('private.native_draw_has_public_scope(bigint,uuid)')
              )
              else pg_get_expr(p.polqual, p.polrelid) like '%native_draw_announcements.division_id%'
                and pg_get_expr(p.polqual, p.polrelid) like '%native_draw_announcements.draw_id%'
              end
        ) then 'missing_public_visibility_guard'
      else 'present'
    end as status
  from objects o
  left join pg_class c on c.oid = o.relation and o.kind in ('public_read','public_draw_entry_read')
  left join pg_attribute a on o.kind = 'column' and a.attrelid = o.relation
    and a.attname = split_part(o.interface, '.', 3) and a.attnum > 0 and not a.attisdropped
)
select p.phase,
  count(*) filter (where status = 'present') as found,
  count(*) as required,
  coalesce(jsonb_agg(jsonb_build_object('interface', interface, 'status', status) order by interface)
    filter (where status <> 'present'), '[]'::jsonb) as issues,
  bool_and(status = 'present') as phase_ready,
  bool_and(bool_and(status = 'present')) over () as rehearsal_ready
from evidence e
join phases p using (step)
group by p.step, p.phase
order by p.step;
