-- Batch the same public handover lookups used by individual draw links.
create function public.get_public_event_competition_handovers(p_provider_ids text[])
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare result jsonb;
begin
  if p_provider_ids is null or cardinality(p_provider_ids)>100 then
    raise exception 'Choose up to 100 exact RankedIn tournament IDs.' using errcode='22023';
  end if;

  with requested as (
    select distinct provider_id from unnest(p_provider_ids) as ids(provider_id)
  ), lookups as materialized (
    select provider_id,public.get_public_event_competition_handover(provider_id) as receipt from requested
  )
  select coalesce(jsonb_object_agg(provider_id,receipt) filter (where receipt is not null),'{}'::jsonb)
    into result from lookups;
  return result;
end $$;

revoke all on function public.get_public_event_competition_handovers(text[]) from public,anon,authenticated,service_role;
grant execute on function public.get_public_event_competition_handovers(text[]) to anon,authenticated,service_role;
notify pgrst,'reload schema';
