-- A tournament timetable is ready for cutover only when each played match
-- with a released schedule has a real start time and a named court.
create function private.admin_archive_match_has_booking(p_match jsonb)
returns boolean language plpgsql immutable set search_path='' as $$
declare value text:=btrim(p_match->>'Date'); parts text[];
begin
  if jsonb_typeof(p_match->'Court') is distinct from 'string' or nullif(btrim(p_match->>'Court'),'') is null then
    return false;
  end if;
  -- RankedIn has used both ISO timestamps and day/month/year with a local clock.
  -- The local offset is only used to validate the components, not stored.
  parts:=regexp_match(value,'^([0-9]{1,2})/([0-9]{1,2})/([0-9]{4})[ ]+([0-9]{1,2}):([0-9]{2})(:[0-9]{2})?$');
  if parts is not null then
    value:=parts[3]||'-'||lpad(parts[2],2,'0')||'-'||lpad(parts[1],2,'0')||'T'
      ||lpad(parts[4],2,'0')||':'||parts[5]||coalesce(parts[6],'');
  else value:=replace(value,' ','T'); end if;
  if value is null or left(value,4) in ('0000','0001')
    or value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})?$'
  then return false; end if;
  if value !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' then value:=value||'+02:00'; end if;
  return private.public_fixture_timestamp(value) is not null;
end $$;
revoke all on function private.admin_archive_match_has_booking(jsonb) from public,anon,authenticated,service_role;

create or replace function private.admin_migration_tournament_archive(p_event bigint,p_provider text)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  summary jsonb; roster jsonb; points jsonb; matches jsonb; section jsonb; class_row jsonb; draw_row jsonb;
  draw_verified boolean:=true; schedule_status text:='partial'; points_evidence text;
  required_matches bigint; scheduled_matches bigint;
begin
  if not exists (select 1 from private.rankedin_history_records r where r.kind='event'
    and r.record_key='published-tournament:'||p_provider and r.event_key='tournament:'||p_provider) then return null; end if;
  summary:=public.get_rankedin_event_publication(p_event,p_provider,'summary');
  if not private.admin_migration_archive_receipt(summary,p_event,p_provider,'summary')
    or jsonb_typeof(summary#>'{payload,classes}') is distinct from 'array' then return null; end if;
  if jsonb_array_length(summary#>'{payload,classes}')=0 then return null; end if;

  <<catalogue>>
  for class_row in select value from jsonb_array_elements(summary#>'{payload,classes}') loop
    if class_row->'IsPublished' is distinct from 'true'::jsonb or coalesce(class_row->>'Id','') !~ '^[1-9][0-9]*$'
      or jsonb_typeof(class_row->'TournamentDraws') is distinct from 'array' then draw_verified:=false; exit; end if;
    if jsonb_array_length(class_row->'TournamentDraws')=0 then draw_verified:=false; exit; end if;
    for draw_row in select value from jsonb_array_elements(class_row->'TournamentDraws') loop
      if coalesce(draw_row->>'Stage','') !~ '^[0-9]{1,9}$' or coalesce(draw_row->>'Strength','') !~ '^[0-9]{1,9}$' then
        draw_verified:=false; exit catalogue;
      end if;
      section:=public.get_rankedin_event_publication(p_event,p_provider,'draw',class_row->>'Id',
        (draw_row->>'Stage')::integer,(draw_row->>'Strength')::integer);
      if not private.admin_migration_archive_receipt(section,p_event,p_provider,'draw')
        or section->'updatedAt' is distinct from summary->'updatedAt'
        or jsonb_typeof(section->'payload') is distinct from 'array' then draw_verified:=false; exit catalogue; end if;
      if jsonb_array_length(section->'payload')=0 then draw_verified:=false; exit catalogue; end if;
    end loop;
  end loop;

  roster:=public.get_rankedin_event_roster(p_event,p_provider);
  points:=public.get_rankedin_event_publication(p_event,p_provider,'points');
  matches:=public.get_rankedin_event_publication(p_event,p_provider,'matches');
  if private.admin_migration_archive_receipt(matches,p_event,p_provider,'matches')
    and matches->'updatedAt'=summary->'updatedAt' and jsonb_typeof(matches->'payload')='array' then
    with required as (
      select m from jsonb_array_elements(matches->'payload') m
      where m#>'{MatchResult,IsPlayed}'='true'::jsonb
        and m->'Cancellation' is distinct from 'true'::jsonb
        and m#>'{MatchResult,HasCancellation}' is distinct from 'true'::jsonb
        and m->'ScheduleWithheld' is distinct from 'true'::jsonb
    )
    select count(*),count(*) filter (where private.admin_archive_match_has_booking(m))
    into required_matches,scheduled_matches from required;
    if required_matches>0 and scheduled_matches=required_matches then
      schedule_status:='complete';
    elsif required_matches=0 and jsonb_array_length(matches->'payload')>0 and not exists (
      select from jsonb_array_elements(matches->'payload') m
      where coalesce(m->'Cancellation'='true'::jsonb or m#>'{MatchResult,HasCancellation}'='true'::jsonb
        or m#>'{MatchResult,IsPlayed}'='true'::jsonb and m->'ScheduleWithheld'='true'::jsonb
        or m#>'{MatchResult,IsPlayed}' is distinct from 'true'::jsonb
          and (jsonb_typeof(m#>'{MatchResult,IsFirstParticipantWinner}')='boolean'
            or m#>>'{MatchResult,WinnerParticipantId}' ~ '^[1-9][0-9]*$'),false) is false
    ) then
      schedule_status:='withheld';
    end if;
  end if;
  if private.admin_migration_archive_receipt(points,p_event,p_provider,'points') and points->'updatedAt'=summary->'updatedAt' then
    if points->'payload'='null'::jsonb then points_evidence:='not_applicable';
    elsif points#>'{payload,rankingId}'='15809'::jsonb and jsonb_typeof(points#>'{payload,divisions}')='array'
      and points#>'{payload,divisions}'<>'[]'::jsonb then points_evidence:='archived'; end if;
  end if;
  return jsonb_build_object('draw',draw_verified,'schedule',schedule_status='complete','scheduleStatus',schedule_status,
    'roster',private.admin_migration_archive_receipt(roster,p_event,p_provider,'roster')
      and roster->'updatedAt'=summary->'updatedAt' and jsonb_typeof(roster->'payload')='array' and roster->'payload'<>'[]'::jsonb,
    'results',summary#>'{payload,hasResults}'='true'::jsonb,'points',points_evidence,'updatedAt',summary->>'updatedAt');
end $$;

-- Tournament archives include scheduleStatus. Keep the existing Team League
-- completeness contract for its separately verified season format.
create or replace function private.admin_migration_archive_complete(p_archive jsonb)
returns boolean language sql immutable set search_path='' as $$
  select coalesce(p_archive->'draw'='true'::jsonb and p_archive->'roster'='true'::jsonb
    and p_archive->'results'='true'::jsonb and p_archive->>'points' in ('archived','not_applicable')
    and (not (p_archive ? 'scheduleStatus') or p_archive->>'scheduleStatus' in ('complete','withheld')),false)
$$;
