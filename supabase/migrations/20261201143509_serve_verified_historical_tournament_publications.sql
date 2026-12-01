-- Project only verified tournament publications from the existing private archive.
create function public.rankedin_history_claim_publications(p_keys text[])
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare claimed jsonb;
begin
  if cardinality(p_keys) is null or cardinality(p_keys) not between 1 and 25 or exists (
    select 1 from unnest(p_keys) as key where key is null or key !~ '^tournament:publication:[1-9][0-9]*$'
  ) then raise exception 'Choose exact tournament publication jobs'; end if;

  with due as (
    select j.job_key from private.rankedin_history_jobs j
    where j.kind='tournament' and j.enabled and j.job_key=any(p_keys)
      and j.args->'publication'='true'::jsonb and j.job_key='tournament:publication:'||(j.args->>'event_id')
      and j.next_attempt_at<=now() and (j.lease_until is null or j.lease_until<=now())
    order by j.next_attempt_at,j.job_key limit 1 for update of j skip locked
  ), leased as (
    update private.rankedin_history_jobs j set lease_id=gen_random_uuid(),lease_until=now()+interval '12 minutes'
    from due where j.job_key=due.job_key
    returning j.job_key as key,j.kind,j.args,j.cursor_data as cursor,j.lease_id,j.attempts
  ) select to_jsonb(leased) into claimed from leased;
  return claimed;
end $$;

revoke all on function public.rankedin_history_claim_publications(text[]) from public,anon,authenticated,service_role;
grant execute on function public.rankedin_history_claim_publications(text[]) to service_role;

create function public.get_rankedin_event_publication(
  p_event bigint, p_rankedin_id text, p_section text,
  p_class_id text default null, p_stage integer default null, p_strength integer default null
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  publication private.rankedin_history_records;
  payload jsonb;
begin
  if p_event is null or p_event < 1 or p_rankedin_id is null or p_rankedin_id !~ '^[1-9][0-9]*$'
    or p_section is null or p_section not in ('summary','classes','matches','draw','points') then return null; end if;
  if p_section='draw' then
    if p_class_id is null or p_class_id !~ '^[1-9][0-9]*$'
      or p_stage is null or p_stage<0 or p_strength is null or p_strength<0 then return null; end if;
  elsif num_nonnulls(p_class_id,p_stage,p_strength)<>0 then return null;
  end if;

  select a.* into publication from public.calendar c
  join private.rankedin_history_records a on a.kind='event'
    and a.record_key='published-tournament:'||p_rankedin_id and a.event_key='tournament:'||p_rankedin_id
  where c.id=p_event and c.is_visible is distinct from false and c.is_league is distinct from true
    and c.event_status is distinct from 'cancelled' and coalesce(c.registration_access,'public')='public'
    and (c.sanction_status is null or c.sanction_status='approved')
    and (c.event_status in ('finished','completed') or coalesce(c.end_date,c.start_date)<(now() at time zone 'Africa/Johannesburg')::date)
    and p_rankedin_id=case when btrim(c.rankedin_id::text) ~ '^[1-9][0-9]*$' then btrim(c.rankedin_id::text)
      else substring(c.rankedin_url from '(?i)^https?://(?:www\.)?rankedin\.com/(?:[a-z-]+/)?tournament/([1-9][0-9]*)(?:[/?#]|$)') end
    and (c.is_manual is distinct from true or not exists (
      select 1 from public.draws d where d.event_id=c.id and d.status in ('published','in_progress','completed')
    ));
  if publication.record_key is null or publication.data->'version' is distinct from '1'::jsonb
    or publication.data->'providerId' is distinct from to_jsonb(p_rankedin_id)
    or jsonb_typeof(publication.data->'classes') is distinct from 'array'
    or jsonb_typeof(publication.data->'matches') is distinct from 'array'
    or jsonb_typeof(publication.data->'draws') is distinct from 'array'
    or jsonb_typeof(publication.data->'winners') is distinct from 'array'
    then return null;
  end if;
  if jsonb_array_length(publication.data->'classes')=0 or jsonb_array_length(publication.data->'draws')=0
    or exists (select 1 from jsonb_array_elements(publication.data->'classes') as class
      where class->'IsPublished' is distinct from 'true'::jsonb) then return null; end if;

  case p_section
    when 'summary' then payload:=jsonb_build_object('classes',publication.data->'classes','winners',publication.data->'winners',
      'hasResults',jsonb_array_length(publication.data->'winners')>0 or exists (
        select 1 from jsonb_array_elements(publication.data->'matches') as m
        where m#>'{MatchResult,IsPlayed}'='true'::jsonb and m->'ShowResult' is distinct from 'false'::jsonb
      ));
    when 'classes' then payload:=publication.data->'classes';
    when 'matches' then payload:=publication.data->'matches';
    when 'points' then
      if publication.data->>'pointsStatus'='verified' and publication.data#>'{points,rankingId}'='15809'::jsonb
        and jsonb_typeof(publication.data#>'{points,divisions}')='array' then
        payload:=publication.data->'points';
      elsif publication.data->>'pointsStatus' is distinct from 'no-sapa' then return null;
      end if;
    when 'draw' then
      select d->'payload' into payload from jsonb_array_elements(publication.data->'draws') as d
      where d->'classId'=to_jsonb(p_class_id) and d->'stage'=to_jsonb(p_stage) and d->'strength'=to_jsonb(p_strength)
        and jsonb_typeof(d->'payload')='array';
  end case;
  return jsonb_build_object('source','archive','section',p_section,'eventId',p_event,'providerId',p_rankedin_id,
    'updatedAt',publication.last_seen_at,'stale',false,'payload',payload);
end $$;

revoke all on function public.get_rankedin_event_publication(bigint,text,text,text,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_rankedin_event_publication(bigint,text,text,text,integer,integer) to anon,authenticated,service_role;
notify pgrst,'reload schema';
