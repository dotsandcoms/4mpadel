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
