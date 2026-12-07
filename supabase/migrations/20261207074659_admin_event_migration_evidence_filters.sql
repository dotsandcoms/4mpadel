-- Report outstanding public evidence using the same assessment as the source review.
create function public.get_admin_event_migration_review(
  p_search text,p_filter text,p_limit integer,p_offset integer,p_evidence text
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare search text:=lower(btrim(coalesce(p_search,''))); report jsonb;
begin
  if private.permission_actor_active() is distinct from true or public.is_super_admin(auth.email()) is distinct from true then
    raise exception 'Current platform super-admin access is required.' using errcode='42501';
  end if;
  if char_length(search)>160 or p_filter is null or p_filter not in ('all','native','archived','rankedin','setup','excluded')
    or p_evidence is null or p_evidence not in ('all','any','draw','schedule','roster','results','points')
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
  ), source_selected as materialized (
    select r.*,array(
      select item.field from jsonb_each_text(r.assessment->'evidence') item(field,status)
      where r.assessment->>'state'<>'excluded' and item.status in ('provider','pending')
    ) gaps
    from reviewed r where p_filter='all' or r.assessment->>'state'=p_filter
  ), selected as materialized (
    select s.* from source_selected s
    where p_evidence='all' or (p_evidence='any' and cardinality(s.gaps)>0) or p_evidence=any(s.gaps)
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
  ), evidence_gaps as (
    select jsonb_build_object(
      'any',count(*) filter (where cardinality(gaps)>0),
      'draw',count(*) filter (where 'draw'=any(gaps)),
      'schedule',count(*) filter (where 'schedule'=any(gaps)),
      'roster',count(*) filter (where 'roster'=any(gaps)),
      'results',count(*) filter (where 'results'=any(gaps)),
      'points',count(*) filter (where 'points'=any(gaps))) value from source_selected
  )
  select jsonb_build_object('total',(select count(*) from selected),'offset',p_offset,'limit',p_limit,
    'counts',counts.value,'evidenceGaps',evidence_gaps.value,'events',coalesce((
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
    ),'[]'::jsonb)) into report from counts cross join evidence_gaps;
  return report;
end $$;

-- Keep the four-argument entry point used by the current preview.
create or replace function public.get_admin_event_migration_review(
  p_search text default '',p_filter text default 'all',p_limit integer default 25,p_offset integer default 0
) returns jsonb language sql stable security invoker set search_path='' as $$
  select public.get_admin_event_migration_review(p_search,p_filter,p_limit,p_offset,'all')
$$;

revoke all on function public.get_admin_event_migration_review(text,text,integer,integer),
  public.get_admin_event_migration_review(text,text,integer,integer,text) from public,anon,authenticated,service_role;
grant execute on function public.get_admin_event_migration_review(text,text,integer,integer),
  public.get_admin_event_migration_review(text,text,integer,integer,text) to authenticated;

notify pgrst,'reload schema';
