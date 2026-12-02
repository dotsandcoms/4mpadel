-- Club League publication jobs use one canonical identity in both claim paths.
create function private.rankedin_club_league_publication_args(p_provider text)
returns jsonb language sql immutable strict set search_path='' as $$
  select case when p_provider ~ '^[1-9][0-9]{0,18}$'
    and (length(p_provider)<19 or p_provider<='9223372036854775807') then jsonb_build_object(
      'event_id',p_provider,'event_key','clubleague:'||p_provider,'publication',true
    ) end
$$;
revoke all on function private.rankedin_club_league_publication_args(text) from public,anon,authenticated,service_role;
grant execute on function private.rankedin_club_league_publication_args(text) to service_role;

-- Extend the reviewed target without changing the public request RPC or its lease handling.
create or replace function private.admin_migration_archive_target(p_event bigint)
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
  elsif event_type='club_league' then
    if private.club_league_round_source(c.id,provider::bigint) is distinct from true
      or private.admin_migration_club_league_archive(c.id,provider)->'verified'='true'::jsonb then return null; end if;
    kind:='clubleague';
    key:='clubleague:publication:'||provider;
    args:=private.rankedin_club_league_publication_args(provider);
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

-- A verified round can include fixtures and evidence the provider did not release.
create or replace function private.admin_migration_event_evidence(
  p_event public.calendar,p_event_type text,p_provider text,p_conflict boolean
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  eligible boolean; native boolean:=false; native_type text; archived boolean:=false; archive jsonb; season jsonb;
  draw_public boolean:=false; schedule_public boolean:=false; roster_public boolean:=false; results_public boolean:=false;
  league_rows jsonb; points_sheet jsonb; points_evidence text; fallback text; state text; tournament boolean;
begin
  eligible:=p_event.is_visible is distinct from false and p_event.event_status is distinct from 'cancelled'
    and coalesce(p_event.registration_access,'public')='public'
    and (p_event.sanction_status is null or p_event.sanction_status='approved');
  tournament:=p_event.is_league is distinct from true;
  if eligible and p_event.is_manual is true then
    if tournament then
      with public_draws as materialized (
        select d.id,d.status,d.scoring_rules from public.draws d
        join public.tournament_divisions v on v.id=d.division_id and v.event_id=p_event.id
          and v.is_active is distinct from false and v.cancelled_at is null
        where d.event_id=p_event.id and d.status in ('published','in_progress','completed')
          and d.format in ('knockout','group_knockout','group_only','americano')
      )
      select exists(select 1 from public_draws),exists(
        select 1 from public_draws d join public.draw_entries e on e.draw_id=d.id and e.status='active'
        where nullif(btrim(e.player_one_name),'') is not null
        union all
        select 1 from public_draws d where jsonb_typeof(d.scoring_rules#>'{americano,players}')='array'
          and d.scoring_rules#>'{americano,players}'<>'[]'::jsonb
      ),exists(
        select 1 from public_draws d join public.draw_matches m on m.draw_id=d.id
        where (m.americano_fixture_key is not null or (m.entry_one_id is not null and m.entry_two_id is not null))
          and m.status in ('completed','retired') and (m.result_type is null or m.result_type in ('played','retirement'))
      ),exists(
        select 1 from public_draws d join public.draw_matches m on m.draw_id=d.id
        left join public.tournament_schedules s on s.event_id=p_event.id
        left join lateral (select s.published_assignments->(m.id::text) value where s.published_revision is not null) release on true
        where (m.americano_fixture_key is not null or (m.entry_one_id is not null and m.entry_two_id is not null))
          and m.status not in ('cancelled','walkover')
          and (case when s.event_id is null then isfinite(m.scheduled_start) and nullif(btrim(m.court_name),'') is not null
            else private.public_fixture_timestamp(release.value->>'scheduled_start') is not null
              and nullif(btrim(release.value->>'court_name'),'') is not null end)
      ) into draw_public,roster_public,results_public,schedule_public;
      native:=draw_public;
      native_type:=case when p_event.is_quick_event is true then 'quick_event' else 'tournament' end;
      roster_public:=roster_public or exists(
        select 1 from public.event_registrations_public e
        join public.tournament_divisions v on v.id=e.division_id and v.event_id=p_event.id
          and v.is_active is distinct from false and v.cancelled_at is null
        where e.event_id=p_event.id and lower(coalesce(e.status,''))<>'withdrawn' and nullif(btrim(e.full_name),'') is not null
      );
    elsif p_event.is_quick_event is distinct from true then
      season:=public.get_public_native_team_league_with_pools(p_event.id);
      native:=season->>'state' in ('published','completed') and season->>'eventId'=p_event.id::text;
      native:=coalesce(native,false);
      native_type:='team_league';
      if native then
        league_rows:=season->'fixtures';
        draw_public:=jsonb_typeof(league_rows)='array' and league_rows<>'[]'::jsonb;
        roster_public:=jsonb_typeof(season->'teams')='array' and season->'teams'<>'[]'::jsonb;
        if draw_public then
          select bool_and(private.public_fixture_timestamp(f->>'startsAt') is not null and nullif(btrim(f->>'court'),'') is not null),
            bool_or(jsonb_typeof(f->'games')='array' and f->'games'<>'[]'::jsonb)
          into schedule_public,results_public from jsonb_array_elements(league_rows) f;
        end if;
      end if;
    end if;
  end if;

  if eligible and not native and not p_conflict and p_provider is not null and coalesce(
    p_event.event_status in ('finished','completed') or coalesce(p_event.end_date,p_event.start_date)<(now() at time zone 'Africa/Johannesburg')::date,
    false
  ) then
    if p_event_type='tournament' and tournament then archive:=private.admin_migration_tournament_archive(p_event.id,p_provider);
    elsif p_event_type='team_league' and p_provider='940' then archive:=private.admin_migration_kitkat_archive();
    elsif p_event_type='club_league' then
      archive:=private.admin_migration_club_league_archive(p_event.id,p_provider);
      if archive->'verified' is distinct from 'true'::jsonb then archive:=null; end if;
    end if;
    archived:=case when p_event_type='club_league' then archive->'verified' is not distinct from 'true'::jsonb
      else private.admin_migration_archive_complete(archive) end;
  end if;

  if not eligible or (p_conflict and not native) then
    state:='excluded';
    fallback:='not_applicable';
  else
    state:=case when native then 'native' when archived then 'archived' when p_provider is not null then 'rankedin' else 'setup' end;
    fallback:=case when native or p_provider is null or (archived and p_event_type='club_league')
      then 'pending' else 'provider' end;
  end if;
  if state='excluded' then points_evidence:=fallback;
  elsif archive->>'points' is not null then points_evidence:=archive->>'points';
  elsif (native or p_provider is null) and lower(coalesce(nullif(btrim(p_event.sapa_status),''),'none'))='none' then
    points_evidence:='not_applicable';
  elsif native and tournament then
    points_sheet:=public.get_event_points_sheet(p_event.id);
    points_evidence:=case when jsonb_typeof(points_sheet->'divisions')='array' and points_sheet->'divisions'<>'[]'::jsonb
      then 'published' else 'pending' end;
  else points_evidence:=fallback; end if;

  return jsonb_build_object('state',state,'eventType',case when native then native_type else p_event_type end,
    'archiveUpdatedAt',archive->>'updatedAt',
    'evidence',jsonb_build_object(
      'draw',case when draw_public then 'published' when archive->'draw'='true'::jsonb then 'archived' else fallback end,
      'schedule',case when schedule_public then 'published'
        when archive->>'scheduleStatus'='withheld' then 'not_applicable'
        when archive->>'scheduleStatus'='partial' then 'pending'
        when archive->'schedule'='true'::jsonb then 'archived' else fallback end,
      'roster',case when roster_public and state<>'excluded' then 'published' when archive->'roster'='true'::jsonb then 'archived' else fallback end,
      'results',case when results_public then 'published' when archive->'results'='true'::jsonb then 'archived' else fallback end,
      'points',points_evidence));
end $$;

create or replace function public.get_admin_event_migration_review(
  p_search text default '',p_filter text default 'all',p_limit integer default 25,p_offset integer default 0
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare search text:=lower(btrim(coalesce(p_search,''))); report jsonb;
begin
  if private.permission_actor_active() is distinct from true or public.is_super_admin(auth.email()) is distinct from true then
    raise exception 'Current platform super-admin access is required.' using errcode='42501';
  end if;
  if char_length(search)>160 or p_filter is null or p_filter not in ('all','native','archived','rankedin','setup','excluded')
    or p_limit is null or p_limit not between 1 and 100 or p_offset is null or p_offset<0 then
    raise exception 'Choose a valid migration search and page.' using errcode='22023';
  end if;

  with parsed_links as (
    select c as event,source.link->>'providerId' provider_id,source.link->>'eventType' event_type,
      source.link->'conflict'='true'::jsonb reported_conflict,
      substring(c.rankedin_url from '(?i)^https?://(?:www\.)?rankedin\.com/(?:[a-z-]+/)?clubleague/([1-9][0-9]*)(?:[/?#]|$)') club_route_id
    from public.calendar c
    cross join lateral (select private.admin_migration_event_link(c.rankedin_id::text,c.rankedin_url,c.is_league,c.is_quick_event) link) source
    where c.id>0
  ), links as materialized (
    select p.event,p.provider_id,p.event_type,
      p.reported_conflict or (p.provider_id is not null and
        count(*) over (partition by p.event_type,p.provider_id)>1)
        or (p.club_route_id is not null and count(*) over (partition by p.club_route_id)>1) link_conflict
    from parsed_links p
  ), reviewed as materialized (
    select l.*,private.admin_migration_event_evidence(l.event,l.event_type,l.provider_id,l.link_conflict) assessment
    from links l where search='' or strpos(lower(coalesce((l.event).event_name,'')),search)>0
      or (l.event).id::text=search or l.provider_id=search
  ), selected as materialized (
    select r.* from reviewed r where p_filter='all' or r.assessment->>'state'=p_filter
  ), paged as materialized (
    select s.* from selected s order by (s.event).start_date desc nulls last,(s.event).id desc offset p_offset limit p_limit
  ), job_sources as materialized (
    select p.*,
      case when not p.link_conflict and p.assessment->>'state' in ('rankedin','archived') and coalesce(
        (p.event).event_status in ('finished','completed')
        or coalesce((p.event).end_date,(p.event).start_date)<(now() at time zone 'Africa/Johannesburg')::date,false
      ) then case when p.event_type='tournament' then 'tournament:publication:'||p.provider_id
        when p.event_type='team_league' and p.provider_id='940' then 'teamleague:publication:940:12616'
        when p.event_type='club_league' and private.club_league_round_source((p.event).id,p.provider_id::bigint)
          then 'clubleague:publication:'||p.provider_id end end job_key
    from paged p
  ), job_status as materialized (
    select p.*,job.matches exact_job,case when p.assessment->>'state'='archived' then 'complete'
      when j.job_key is null then 'idle'
      when not job.matches then 'needs_review'
      when j.lease_id is not null and j.lease_until>now() then 'running'
      when j.attempts>0 or (j.issue='rate_limited' and j.next_attempt_at>now()) then 'retry'
      when j.next_attempt_at<=now() then 'queued'
      when j.issue is not null or j.completed_at is not null then 'needs_review'
      else 'queued' end archive_status
    from job_sources p left join private.rankedin_history_jobs j on j.job_key=p.job_key
    cross join lateral (
      select j.job_key is null or (j.enabled and j.kind=case p.event_type
          when 'tournament' then 'tournament' when 'club_league' then 'clubleague' else 'teamleague' end
        and j.args=case p.event_type when 'tournament' then jsonb_build_object('event_id',p.provider_id,
          'event_key','tournament:'||p.provider_id,'publication',true)
        when 'club_league' then private.rankedin_club_league_publication_args(p.provider_id)
        else '{"event_id":"940","event_key":"teamleague:940","pool_id":"12616","publication":true}'::jsonb end) matches
    ) job
  ), counts as (
    select jsonb_build_object(
      'native',count(*) filter (where assessment->>'state'='native'),
      'archived',count(*) filter (where assessment->>'state'='archived'),
      'rankedin',count(*) filter (where assessment->>'state'='rankedin'),
      'setup',count(*) filter (where assessment->>'state'='setup'),
      'excluded',count(*) filter (where assessment->>'state'='excluded')) value from reviewed
  )
  select jsonb_build_object('total',(select count(*) from selected),'offset',p_offset,'limit',p_limit,
    'counts',counts.value,'events',coalesce((
      select jsonb_agg(jsonb_build_object(
        'eventId',(j.event).id::text,'eventName',coalesce(nullif(btrim((j.event).event_name),''),'Event #'||(j.event).id),
        'startDate',case when (j.event).start_date between date '0001-01-01' and date '9999-12-31'
          then to_char((j.event).start_date,'YYYY-MM-DD') end,
        'endDate',case when (j.event).end_date between date '0001-01-01' and date '9999-12-31'
          then to_char((j.event).end_date,'YYYY-MM-DD') end,
        'providerId',j.provider_id,'eventType',j.assessment->>'eventType','state',j.assessment->>'state',
        'evidence',j.assessment->'evidence','archiveStatus',j.archive_status,
        'queueEligible',case when j.job_key is not null and j.exact_job and j.archive_status in ('idle','needs_review')
          then private.admin_migration_archive_target((j.event).id) is not null else false end,
        'archiveUpdatedAt',j.assessment->'archiveUpdatedAt','linkConflict',j.link_conflict
      ) order by (j.event).start_date desc nulls last,(j.event).id desc) from job_status j
    ),'[]'::jsonb)) into report from counts;
  return report;
end $$;

-- Both clients use the same queue transaction. Older requests cannot authorise
-- a Club League archive by reusing a previously reviewed numeric provider ID.
create function private.queue_reviewed_event_archive(
  p_event bigint,p_expected_provider_id text,p_expected_event_type text,p_legacy boolean
) returns jsonb language plpgsql set search_path='' as $$
declare
  target jsonb;
  existing private.rankedin_history_jobs;
  requested_at timestamptz;
  status text;
begin
  if private.permission_actor_active() is distinct from true
    or public.is_super_admin(auth.email()) is distinct from true then
    raise exception 'A platform administrator session is required.' using errcode='42501';
  end if;

  perform 1 from public.calendar c where c.id=p_event for update;
  target:=private.admin_migration_archive_target(p_event);
  if target is null or target->>'providerId' is distinct from p_expected_provider_id
    or (case when p_legacy then target->>'eventType'='club_league'
      else target->>'eventType' is distinct from p_expected_event_type end) then
    raise exception 'The archive source has changed. Review the event again.' using errcode='40001';
  end if;

  requested_at:=clock_timestamp();
  insert into private.rankedin_history_jobs(job_key,kind,args,next_attempt_at)
  values (target->>'key',target->>'kind',target->'args',requested_at)
  on conflict (job_key) do nothing;
  if found then
    status:='queued';
  else
    select * into existing from private.rankedin_history_jobs j where j.job_key=target->>'key' for update;
    -- A worker may finish a publication while the request waits for its job row.
    if not found or existing.kind is distinct from target->>'kind'
      or existing.args is distinct from target->'args' or not existing.enabled
      or private.admin_migration_archive_target(p_event) is distinct from target then
      raise exception 'The archive source has changed. Review the event again.' using errcode='40001';
    end if;

    requested_at:=clock_timestamp();
    if existing.lease_until>requested_at then
      status:='running';
    elsif existing.completed_at is null or existing.next_attempt_at<=requested_at
      or existing.attempts>0 or existing.cursor_data<>'{}'::jsonb or existing.issue='rate_limited' then
      status:='already_queued';
    else
      -- Advance a settled refresh without clearing completion evidence or retry state.
      update private.rankedin_history_jobs j set next_attempt_at=requested_at where j.job_key=existing.job_key;
      status:='queued';
    end if;
  end if;

  return jsonb_build_object('eventId',p_event::text,'providerId',p_expected_provider_id,
    'eventType',target->>'eventType','status',status,'requestedAt',requested_at);
end $$;

create or replace function public.request_admin_event_archive(p_event bigint,p_expected_provider_id text)
returns jsonb language sql security definer set search_path='' as $$
  select private.queue_reviewed_event_archive(p_event,p_expected_provider_id,null,true)-'eventType'
$$;

create function public.request_admin_event_archive(p_event bigint,p_expected_provider_id text,p_expected_event_type text)
returns jsonb language sql security definer set search_path='' as $$
  select private.queue_reviewed_event_archive(p_event,p_expected_provider_id,p_expected_event_type,false)
$$;

revoke all on function private.queue_reviewed_event_archive(bigint,text,text,boolean),
  public.request_admin_event_archive(bigint,text,text) from public,anon,authenticated,service_role;
grant execute on function public.request_admin_event_archive(bigint,text,text) to authenticated;

-- Claim a reviewed publication ahead of ordinary discovery, respecting the global throttle.
create or replace function public.rankedin_history_claim()
returns jsonb language sql security invoker set search_path='' as $$
  with due as (
    select j.job_key from private.rankedin_history_jobs j
    cross join lateral (
      select coalesce(j.kind='clubleague' and j.job_key='clubleague:publication:'||(j.args->>'event_id')
        and j.args=private.rankedin_club_league_publication_args(j.args->>'event_id'),false) exact_publication
    ) club
    where j.enabled and j.next_attempt_at<=now() and (j.lease_until is null or j.lease_until<=now())
      and (j.kind<>'clubleague' or club.exact_publication
        or (j.job_key not like 'clubleague:publication:%' and j.args->'publication' is distinct from 'true'::jsonb))
      and not exists (
        select 1 from private.rankedin_history_jobs x
        where x.enabled and x.issue='rate_limited' and x.next_attempt_at>now()
      )
    order by case when club.exact_publication or (
        j.kind='tournament' and j.args->>'event_id' ~ '^[1-9][0-9]*$'
        and j.job_key='tournament:publication:'||(j.args->>'event_id')
        and j.args=jsonb_build_object('event_id',j.args->>'event_id',
          'event_key','tournament:'||(j.args->>'event_id'),'publication',true)
      ) or (
        j.kind='teamleague' and j.job_key='teamleague:publication:940:12616'
        and j.args='{"event_id":"940","event_key":"teamleague:940","pool_id":"12616","publication":true}'::jsonb
      ) then 0 else 1 end, (j.completed_at is not null), j.next_attempt_at, j.job_key
    limit 1 for update of j skip locked
  ), claimed as (
    update private.rankedin_history_jobs j
    set lease_id=gen_random_uuid(), lease_until=now()+interval '12 minutes'
    from due where j.job_key=due.job_key
    returning j.job_key as key,j.kind,j.args,j.cursor_data as cursor,j.lease_id,j.attempts
  )
  select to_jsonb(claimed) from claimed;
$$;

-- A targeted Club League pilot needs an exact publication key, canonical arguments and a due lease.
create or replace function public.rankedin_history_claim_publications(p_keys text[])
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare claimed jsonb;
begin
  if cardinality(p_keys) is null or cardinality(p_keys) not between 1 and 25 or exists (
    select 1 from unnest(p_keys) as key where key is null or
      (key !~ '^tournament:publication:[1-9][0-9]*$' and key<>'teamleague:publication:940:12616'
        and private.rankedin_club_league_publication_args(substring(key from '^clubleague:publication:([1-9][0-9]{0,18})$')) is null)
  ) then raise exception 'Choose exact publication jobs'; end if;

  with due as (
    select j.job_key from private.rankedin_history_jobs j
    where j.enabled and j.job_key=any(p_keys) and j.args->'publication'='true'::jsonb
      and ((j.kind='tournament' and j.job_key='tournament:publication:'||(j.args->>'event_id'))
        or (j.kind='teamleague' and j.job_key='teamleague:publication:940:12616' and j.args->>'event_id'='940'
          and j.args->>'event_key'='teamleague:940' and j.args->>'pool_id'='12616')
        or (j.kind='clubleague' and j.job_key='clubleague:publication:'||(j.args->>'event_id')
          and j.args=private.rankedin_club_league_publication_args(j.args->>'event_id')
          and not exists (select 1 from private.rankedin_history_jobs x
            where x.enabled and x.issue='rate_limited' and x.next_attempt_at>now())))
      and j.next_attempt_at<=now() and (j.lease_until is null or j.lease_until<=now())
    order by j.next_attempt_at,j.job_key limit 1 for update of j skip locked
  ), leased as (
    update private.rankedin_history_jobs j set lease_id=gen_random_uuid(),lease_until=now()+interval '12 minutes'
    from due where j.job_key=due.job_key
    returning j.job_key as key,j.kind,j.args,j.cursor_data as cursor,j.lease_id,j.attempts
  ) select to_jsonb(leased) into claimed from leased;
  return claimed;
end $$;

notify pgrst,'reload schema';
