create function private.admin_migration_event_evidence(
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
    elsif p_event_type='team_league' and p_provider='940' then archive:=private.admin_migration_kitkat_archive(); end if;
    archived:=private.admin_migration_archive_complete(archive);
  end if;

  if not eligible or (p_conflict and not native) then
    state:='excluded';
    fallback:='not_applicable';
  else
    state:=case when native then 'native' when archived then 'archived' when p_provider is not null then 'rankedin' else 'setup' end;
    fallback:=case when native or p_provider is null then 'pending' else 'provider' end;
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
      'schedule',case when schedule_public then 'published' when archive->'schedule'='true'::jsonb then 'archived' else fallback end,
      'roster',case when roster_public and state<>'excluded' then 'published' when archive->'roster'='true'::jsonb then 'archived' else fallback end,
      'results',case when results_public then 'published' when archive->'results'='true'::jsonb then 'archived' else fallback end,
      'points',points_evidence));
end $$;

create function public.get_admin_event_migration_review(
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

  with links as materialized (
    select c as event,source.link->>'providerId' provider_id,source.link->>'eventType' event_type,
      source.link->'conflict'='true'::jsonb or (source.link->>'providerId' is not null and
        count(*) over (partition by source.link->>'eventType',source.link->>'providerId')>1) link_conflict
    from public.calendar c
    cross join lateral (select private.admin_migration_event_link(c.rankedin_id::text,c.rankedin_url,c.is_league,c.is_quick_event) link) source
    where c.id>0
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
        when p.event_type='team_league' and p.provider_id='940' then 'teamleague:publication:940:12616' end end job_key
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
      select j.job_key is null or (j.enabled and j.kind=case when p.event_type='tournament' then 'tournament' else 'teamleague' end
        and j.args=case when p.event_type='tournament' then jsonb_build_object('event_id',p.provider_id,
          'event_key','tournament:'||p.provider_id,'publication',true)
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

revoke all on function private.admin_migration_event_evidence(public.calendar,text,text,boolean),
  public.get_admin_event_migration_review(text,text,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_admin_event_migration_review(text,text,integer,integer) to authenticated;
notify pgrst,'reload schema';
