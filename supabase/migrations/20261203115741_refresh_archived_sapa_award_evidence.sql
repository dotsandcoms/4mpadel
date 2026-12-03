-- A historic publication can already serve all public event data while still
-- lacking the exact participant identities needed by the newer SAPA workflow.
create function private.admin_migration_award_identity_refresh(p_event public.calendar,p_provider text)
returns boolean language sql stable set search_path='' as $$
  select coalesce(p_event.id>0 and p_event.is_league is distinct from true
    and p_event.is_quick_event is distinct from true and p_event.is_weekly is distinct from true
    and p_event.is_visible is distinct from false and p_event.cancelled_at is null
    and coalesce(p_event.registration_access,'public')='public'
    and coalesce(p_event.sanction_status,'approved')='approved'
    and coalesce(lower(btrim(p_event.sapa_status)),'') not in ('','none')
    and lower(coalesce(p_event.event_status,'')) not in ('draft','pending','private','withdrawn','cancelled','canceled')
    and coalesce(p_event.end_date,p_event.start_date)<=(now() at time zone 'Africa/Johannesburg')::date
    and coalesce(p_event.end_date,p_event.start_date)+interval '12 months'>(now() at time zone 'Africa/Johannesburg')::date
    and exists (
      select from private.rankedin_history_records a
      where a.kind='event' and a.record_key='published-tournament:'||p_provider and a.event_key='tournament:'||p_provider
        and a.data->'providerId'=to_jsonb(p_provider) and a.data->'version'='1'::jsonb
        and a.data->>'pointsStatus'='verified' and a.data#>'{points,rankingId}'='15809'::jsonb
        and (not (a.data ? 'rankingAwardEvidenceStatus') or (
          a.data->>'rankingAwardEvidenceStatus'='verified' and a.data#>'{rankingAwardEvidence,version}'='0'::jsonb))
    ),false)
$$;
revoke all on function private.admin_migration_award_identity_refresh(public.calendar,text)
  from public,anon,authenticated,service_role;

-- Use the original publication job, lease and throttling. Keep the archived
-- state intact while its separate award identity refresh runs.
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
  archive jsonb;
  award_identity_refresh boolean:=false;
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
    archive:=private.admin_migration_tournament_archive(c.id,provider);
    if private.admin_migration_archive_complete(archive) then
      award_identity_refresh:=archive->>'points'='archived' and private.admin_migration_award_identity_refresh(c,provider);
      if not award_identity_refresh then return null; end if;
    end if;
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
  return jsonb_build_object('providerId',provider,'eventType',event_type,'key',key,'kind',kind,'args',args)
    ||case when award_identity_refresh then '{"awardIdentityRefresh":true}'::jsonb else '{}'::jsonb end;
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
      case when not p.link_conflict and p.event_type='tournament' and p.assessment->>'state'='archived'
        and p.assessment#>>'{evidence,points}'='archived'
        then private.admin_migration_award_identity_refresh(p.event,p.provider_id)
        else false end award_identity_refresh,
      case when not p.link_conflict and p.assessment->>'state' in ('rankedin','archived') and coalesce(
        (p.event).event_status in ('finished','completed')
        or coalesce((p.event).end_date,(p.event).start_date)<(now() at time zone 'Africa/Johannesburg')::date,false
      ) then case when p.event_type='tournament' then 'tournament:publication:'||p.provider_id
        when p.event_type='team_league' and p.provider_id='940' then 'teamleague:publication:940:12616'
        when p.event_type='club_league' and private.club_league_round_source((p.event).id,p.provider_id::bigint)
          then 'clubleague:publication:'||p.provider_id end end job_key
    from paged p
  ), job_status as materialized (
    select p.*,job.matches exact_job,case when p.assessment->>'state'='archived' and not p.award_identity_refresh then 'complete'
      when j.job_key is null then 'idle'
      when not job.matches then 'needs_review'
      when j.lease_id is not null and j.lease_until>now() then 'running'
      when j.attempts>0 or (j.issue='rate_limited' and j.next_attempt_at>now())
        or (p.award_identity_refresh and j.cursor_data<>'{}'::jsonb and j.next_attempt_at>now()) then 'retry'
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
      )||case when j.award_identity_refresh then '{"awardIdentityRefresh":true}'::jsonb else '{}'::jsonb end
      order by (j.event).start_date desc nulls last,(j.event).id desc) from job_status j
    ),'[]'::jsonb)) into report from counts;
  return report;
end $$;

notify pgrst,'reload schema';
