-- Resolve provider identity once for review and for exact archive requests.
create function private.admin_migration_event_link(
  p_raw_id text,p_raw_url text,p_is_league boolean,p_is_quick boolean
) returns jsonb language sql immutable set search_path='' as $$
  with input as (
    select nullif(btrim(p_raw_id),'') raw_id,nullif(btrim(p_raw_url),'') raw_url
  ), parsed as (
    select i.*,
      case when raw_id ~ '^[1-9][0-9]{0,18}$' and (length(raw_id)<19 or raw_id<='9223372036854775807')
        then raw_id end id,
      regexp_match(raw_url,'^https?://(?:www\.)?rankedin\.com/(?:[a-z-]+/)?(tournament|teamleague|clubleague)/([1-9][0-9]{0,18})(?:[/?#]|$)','i') url
    from input i
  ), classified as (
    select p.*,case lower((url)[1]) when 'teamleague' then 'team_league' when 'clubleague' then 'club_league'
      when 'tournament' then 'tournament' end url_type,
      case when length((url)[2])<19 or (url)[2]<='9223372036854775807' then (url)[2] end url_id
    from parsed p
  )
  select jsonb_build_object('providerId',coalesce(id,url_id),'eventType',case
      when p_is_quick is true then 'quick_event'
      when url_type is not null then url_type
      when p_is_league is true then 'team_league'
      else 'tournament' end,
    'conflict', (raw_id is not null and id is null) or (raw_url is not null and url_id is null)
      or (id is not null and url_id is not null and id<>url_id)
      or (url_type is not null and p_is_league is not null and p_is_league<>(url_type in ('team_league','club_league')))
      or (p_is_quick is true and coalesce(id,url_id) is not null))
  from classified;
$$;
revoke all on function private.admin_migration_event_link(text,text,boolean,boolean) from public,anon,authenticated,service_role;

-- Only accept exact, current public archive receipts. Private payloads never
-- enter the report response.
create function private.admin_migration_archive_receipt(
  p_receipt jsonb,p_event bigint,p_provider text,p_section text
) returns boolean language sql immutable set search_path='' as $$
  select coalesce(p_receipt->>'source'='archive' and p_receipt->>'section'=p_section
    and p_receipt->>'eventId'=p_event::text and p_receipt->'providerId'=to_jsonb(p_provider)
    and p_receipt->'stale'='false'::jsonb
    and private.public_fixture_timestamp(p_receipt->>'updatedAt') is not null,false)
$$;

create function private.admin_migration_tournament_archive(p_event bigint,p_provider text)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  summary jsonb; roster jsonb; points jsonb; matches jsonb; section jsonb; class_row jsonb; draw_row jsonb;
  draw_verified boolean:=true; has_schedule boolean; points_evidence text;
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
    select exists (
      select 1 from jsonb_array_elements(matches->'payload') m
      where m->>'Date' ~ '^([0-9]{4}-[0-9]{2}-[0-9]{2}[T ]|[0-9]{1,2}/[0-9]{1,2}/[0-9]{4} )[0-9]{1,2}:[0-9]{2}'
        and nullif(btrim(m->>'Court'),'') is not null
    ) into has_schedule;
  end if;
  if private.admin_migration_archive_receipt(points,p_event,p_provider,'points') and points->'updatedAt'=summary->'updatedAt' then
    if points->'payload'='null'::jsonb then points_evidence:='not_applicable';
    elsif points#>'{payload,rankingId}'='15809'::jsonb and jsonb_typeof(points#>'{payload,divisions}')='array'
      and points#>'{payload,divisions}'<>'[]'::jsonb then points_evidence:='archived'; end if;
  end if;
  return jsonb_build_object('draw',draw_verified,'schedule',coalesce(has_schedule,false),
    'roster',private.admin_migration_archive_receipt(roster,p_event,p_provider,'roster')
      and roster->'updatedAt'=summary->'updatedAt' and jsonb_typeof(roster->'payload')='array' and roster->'payload'<>'[]'::jsonb,
    'results',summary#>'{payload,hasResults}'='true'::jsonb,'points',points_evidence,'updatedAt',summary->>'updatedAt');
end $$;

create function private.admin_migration_kitkat_archive()
returns jsonb language plpgsql stable set search_path='' as $$
declare receipt jsonb; match_count bigint; schedule_count bigint;
begin
  receipt:=public.get_public_team_league_season(940,12616);
  if receipt->>'source' is distinct from 'archive' or receipt->>'leagueId' is distinct from '940'
    or receipt->>'poolId' is distinct from '12616' or receipt->>'coverage' is distinct from 'complete-published-season'
    or receipt->'stale'='true'::jsonb or private.public_fixture_timestamp(receipt->>'updatedAt') is null
    or jsonb_typeof(receipt#>'{board,MatchesSectionModel,Rounds}') is distinct from 'array'
    or jsonb_typeof(receipt->'games') is distinct from 'object' then return null; end if;
  select count(distinct m->>'MatchId'),count(*) filter (where nullif(btrim(m#>>'{Details,Date}'),'') is not null
    and nullif(btrim(m#>>'{Details,Time}'),'') is not null)
  into match_count,schedule_count from jsonb_array_elements(receipt#>'{board,MatchesSectionModel,Rounds}') r
  cross join lateral jsonb_array_elements(case when jsonb_typeof(r->'Matches')='array' then r->'Matches' else '[]'::jsonb end) m
  where case when jsonb_typeof(receipt->'games'->(m->>'MatchId'))='array'
    then jsonb_array_length(receipt->'games'->(m->>'MatchId'))=4 else false end;
  if match_count<>28 then return null; end if;
  return jsonb_build_object('draw',true,'schedule',schedule_count=28,'roster',true,'results',true,
    'points','not_applicable','updatedAt',receipt->>'updatedAt');
end $$;

create function private.admin_migration_archive_complete(p_archive jsonb)
returns boolean language sql immutable set search_path='' as $$
  select coalesce(p_archive->'draw'='true'::jsonb and p_archive->'roster'='true'::jsonb
    and p_archive->'results'='true'::jsonb and p_archive->>'points' in ('archived','not_applicable'),false)
$$;

revoke all on function private.admin_migration_archive_receipt(jsonb,bigint,text,text),
  private.admin_migration_tournament_archive(bigint,text),private.admin_migration_kitkat_archive(),
  private.admin_migration_archive_complete(jsonb) from public,anon,authenticated,service_role;

-- A worker request must still identify exactly one public, finished calendar
-- record and one source already supported by the archive reader and worker.
create function private.admin_migration_archive_target(p_event bigint)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  c public.calendar;
  link jsonb;
  provider text;
  event_type text;
  key text;
  kind text;
  args jsonb;
begin
  select * into c from public.calendar where id=p_event;
  if not found or c.is_visible is false or c.event_status='cancelled'
    or (c.sanction_status is not null and c.sanction_status<>'approved')
    or coalesce(c.registration_access,'public')<>'public'
    or not coalesce(c.event_status in ('finished','completed')
      or coalesce(c.end_date,c.start_date)<(now() at time zone 'Africa/Johannesburg')::date,false)
  then return null; end if;

  link:=private.admin_migration_event_link(c.rankedin_id::text,c.rankedin_url,c.is_league,c.is_quick_event);
  provider:=link->>'providerId';
  event_type:=link->>'eventType';
  if provider is null or link->'conflict' is distinct from 'false'::jsonb then return null; end if;
  if event_type='tournament' and c.is_league is distinct from true then
    if c.is_manual is true and exists (
      select 1 from public.draws d where d.event_id=c.id and d.status in ('published','in_progress','completed')
    ) then return null; end if;
    if private.admin_migration_archive_complete(private.admin_migration_tournament_archive(c.id,provider)) then return null; end if;
    kind:='tournament';
    key:='tournament:publication:'||provider;
    args:=jsonb_build_object('event_id',provider,'event_key','tournament:'||provider,'publication',true);
  elsif event_type='team_league' and provider='940' then
    if public.get_public_native_team_league_with_pools(c.id) is not null
      or private.admin_migration_archive_complete(private.admin_migration_kitkat_archive()) then return null; end if;
    kind:='teamleague';
    key:='teamleague:publication:940:12616';
    args:=jsonb_build_object('event_id',provider,'event_key','teamleague:940','pool_id','12616','publication',true);
  else return null;
  end if;

  if exists (
    select 1 from public.calendar other
    cross join lateral (
      select private.admin_migration_event_link(other.rankedin_id::text,other.rankedin_url,other.is_league,other.is_quick_event) link
    ) source
    where other.id<>c.id and (btrim(other.rankedin_id::text)=provider or other.rankedin_url like '%'||provider||'%')
      and source.link->>'providerId'=provider and source.link->>'eventType'=event_type
  ) then return null; end if;
  return jsonb_build_object('providerId',provider,'eventType',event_type,'key',key,'kind',kind,'args',args);
end $$;
revoke all on function private.admin_migration_archive_target(bigint) from public,anon,authenticated,service_role;
