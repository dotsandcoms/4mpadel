-- Catalog check for the first isolated New Admin draw-to-points rehearsal.
-- This query reads object identities and routine grants without reading event data.
with checks(step, phase, kind, interface, audience) as (
  values
    (1, 'Account and licensing', 'function', 'public.account_is_active()', 'present'),
    (1, 'Account and licensing', 'function', 'public.is_super_admin()', 'present'),
    (1, 'Account and licensing', 'function', 'public.has_full_license(bigint,integer)', 'present'),
    (1, 'Account and licensing', 'function', 'public.player_license_eligibility(bigint,bigint)', 'present'),
    (1, 'Account and licensing', 'relation', 'public.calendar', null),
    (1, 'Account and licensing', 'relation', 'public.organisations', null),
    (1, 'Account and licensing', 'relation', 'public.organisation_members', null),
    (1, 'Account and licensing', 'relation', 'public.tournament_access', null),
    (2, 'Preparation and draws', 'function', 'public.tm_list_events()', 'staff'),
    (2, 'Preparation and draws', 'function', 'public.tm_snapshot(bigint)', 'staff'),
    (2, 'Preparation and draws', 'function', 'public.tm_save_registration(bigint,uuid,uuid,jsonb,text)', 'staff'),
    (2, 'Preparation and draws', 'function', 'public.tm_save_division(bigint,uuid,text,boolean)', 'staff'),
    (2, 'Preparation and draws', 'function', 'public.tm_confirm(bigint,uuid,text,jsonb,integer)', 'staff'),
    (2, 'Preparation and draws', 'function', 'public.tm_save_draw(bigint,uuid,integer,jsonb)', 'staff'),
    (2, 'Preparation and draws', 'function', 'public.tm_publish_draw(bigint,uuid,timestamptz)', 'staff'),
    (2, 'Preparation and draws', 'function', 'public.tm_host_draw_preparation(uuid,bigint,text,jsonb)', 'staff'),
    (2, 'Preparation and draws', 'relation', 'public.draw_match_sets', null),
    (2, 'Preparation and draws', 'relation', 'public.tournament_confirmations', null),
    (3, 'Court bookings and results', 'relation', 'public.event_play_days', null),
    (3, 'Court bookings and results', 'relation', 'public.tournament_schedules', null),
    (3, 'Court bookings and results', 'relation', 'public.tournament_finalisations', null),
    (3, 'Court bookings and results', 'function', 'public.tm_save_settings(bigint,jsonb,jsonb,integer)', 'staff'),
    (3, 'Court bookings and results', 'function', 'public.tm_save_schedule(bigint,integer,text,jsonb,jsonb,jsonb)', 'staff'),
    (3, 'Court bookings and results', 'function', 'public.tm_publish_schedule(bigint,integer)', 'staff'),
    (3, 'Court bookings and results', 'function', 'public.tm_host_schedule(uuid,bigint,text,jsonb)', 'staff'),
    (3, 'Court bookings and results', 'function', 'public.tm_record_result(bigint,uuid,timestamptz,jsonb)', 'staff'),
    (3, 'Court bookings and results', 'function', 'public.tm_qualify_reviewed(bigint,jsonb)', 'staff'),
    (3, 'Court bookings and results', 'function', 'public.tm_host_group_qualification(uuid,bigint,text,jsonb)', 'staff'),
    (3, 'Court bookings and results', 'function', 'public.tm_finalise(bigint,uuid)', 'staff'),
    (4, 'Seeding and awards', 'relation', 'public.ranking_points_table', null),
    (4, 'Seeding and awards', 'relation', 'public.player_ranking_points', null),
    (4, 'Seeding and awards', 'relation', 'private.native_sapa_main_ranking_editions', null),
    (4, 'Seeding and awards', 'function', 'public.tm_review_native_sapa_seeding(bigint,uuid,text,integer,uuid)', 'staff'),
    (4, 'Seeding and awards', 'function', 'public.tm_confirm_native_sapa_seeding(bigint,uuid,jsonb,jsonb,integer,text,uuid)', 'staff'),
    (4, 'Seeding and awards', 'function', 'public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb)', 'staff'),
    (4, 'Seeding and awards', 'function', 'public.confirm_admin_native_ranking_awards(bigint,uuid,uuid,uuid)', 'staff'),
    (4, 'Seeding and awards', 'function', 'public.review_admin_native_sapa_ranking_edition(text,date,uuid[],text,integer)', 'staff'),
    (4, 'Seeding and awards', 'function', 'public.confirm_admin_native_sapa_ranking_edition(text,date,uuid,boolean)', 'staff'),
    (5, 'Player readback', 'function', 'public.get_public_player_upcoming_fixtures(bigint)', 'public'),
    (5, 'Player readback', 'function', 'public.get_public_player_completed_matches(bigint)', 'public'),
    (5, 'Player readback', 'function', 'public.get_public_native_sapa_main_ranking_edition(text,integer)', 'public'),
    (5, 'Player readback', 'function', 'public.get_public_native_ranking_breakdown(text,text,integer)', 'public')
), objects as materialized (
  select checks.*,
    case when kind = 'function' then to_regprocedure(interface)::oid end as routine,
    case when kind = 'relation' then to_regclass(interface)::oid end as relation
  from checks
), evidence as (
  select step, phase, interface,
    case
      when routine is null and relation is null then 'missing'
      when audience in ('staff', 'public')
        and (
          has_function_privilege('authenticated', routine, 'EXECUTE') is distinct from true
          or has_function_privilege('anon', routine, 'EXECUTE') is distinct from (audience = 'public')
        ) then 'unexpected_execute_grant'
      else 'present'
    end as status
  from objects
)
select phase,
  count(*) filter (where status = 'present') as found,
  count(*) as required,
  coalesce(jsonb_agg(jsonb_build_object('interface', interface, 'status', status) order by interface)
    filter (where status <> 'present'), '[]'::jsonb) as issues
from evidence
group by step, phase
order by step;
