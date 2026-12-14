-- Expose exact finished tournament publications from the existing private archive.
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
    and c.cancelled_at is null and coalesce(c.registration_access,'public')='public'
    and (c.sanction_status is null or c.sanction_status='approved')
    and lower(btrim(coalesce(c.event_status,''))) not in ('draft','pending','private','withdrawn','cancelled','canceled')
    and (lower(btrim(coalesce(c.event_status,''))) in ('finished','completed')
      or coalesce(c.end_date,c.start_date)<(now() at time zone 'Africa/Johannesburg')::date)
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

-- Keep the public roster behind the same historical publication and event gates.
create function public.get_rankedin_event_roster(p_event bigint,p_rankedin_id text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  publication jsonb;
  roster jsonb;
  projected jsonb;
begin
  publication:=public.get_rankedin_event_publication(p_event,p_rankedin_id,'classes');
  if publication is null then return null; end if;

  select a.data->'roster' into roster from private.rankedin_history_records a
  where a.kind='event' and a.record_key='published-tournament:'||p_rankedin_id
    and a.event_key='tournament:'||p_rankedin_id and a.data->>'rosterStatus'='verified';
  if jsonb_typeof(roster) is distinct from 'array' then return null; end if;
  if jsonb_array_length(roster)<>jsonb_array_length(publication->'payload')
    or (select count(distinct c->>'classId') from jsonb_array_elements(roster) c)<>jsonb_array_length(roster)
    or exists (select 1 from jsonb_array_elements(roster) c where
      jsonb_typeof(c->'teams') is distinct from 'array' or not exists (
        select 1 from jsonb_array_elements(publication->'payload') p where p->>'Id'=c->>'classId'
      )) then return null; end if;
  if exists (select 1 from jsonb_array_elements(roster) c, jsonb_array_elements(c->'teams') t
    where jsonb_typeof(t->'players') is distinct from 'array' or jsonb_typeof(t->'entryId') is distinct from 'string'
      or jsonb_typeof(t->'position') is distinct from 'number') then return null; end if;
  if exists (select 1 from jsonb_array_elements(roster) c, jsonb_array_elements(c->'teams') t
    where jsonb_array_length(t->'players') not between 1 and 2
      or exists (select 1 from jsonb_array_elements(t->'players') r
        where jsonb_typeof(r->'name') is distinct from 'string' or btrim(r->>'name')='')) then return null; end if;

  -- Whitelist public display fields even though the worker already sanitises them.
  select jsonb_agg(jsonb_build_object('classId',c.value->>'classId','name',p.value->>'Name','teams',(
    select coalesce(jsonb_agg(jsonb_build_object('entryId',t.value->>'entryId','position',t.value->'position','players',(
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('name',r.value->>'name',
        'rankedinId',case when r.value->>'rankedinId' ~ '^R[0-9]{9}$' then r.value->>'rankedinId' end,
        'country',case when r.value->>'country' ~ '^[A-Z]{2}$' then r.value->>'country' end)) order by r.ordinality)
      from jsonb_array_elements(t.value->'players') with ordinality r
    )) order by t.ordinality),'[]'::jsonb)
    from jsonb_array_elements(c.value->'teams') with ordinality t
  )) order by c.ordinality) into projected
  from jsonb_array_elements(roster) with ordinality c
  join jsonb_array_elements(publication->'payload') p on p.value->>'Id'=c.value->>'classId';

  return publication||jsonb_build_object('section','roster','payload',projected);
end $$;

revoke all on function public.get_rankedin_event_roster(bigint,text) from public,anon,authenticated,service_role;
grant execute on function public.get_rankedin_event_roster(bigint,text) to anon,authenticated,service_role;
notify pgrst,'reload schema';
