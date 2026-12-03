-- Queue only the explicitly reviewed calendar/provider pairs in this batch.
create function public.request_admin_event_archives(p_events jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  entry record;
  receipts jsonb[];
  total integer;
begin
  if auth.uid() is null or private.permission_actor_active() is distinct from true
    or public.is_super_admin(auth.email()) is distinct from true then
    raise exception 'A platform administrator session is required.' using errcode='42501';
  end if;
  if jsonb_typeof(p_events) is distinct from 'array' then
    raise exception 'Provide an array of reviewed event archive requests.' using errcode='22023';
  end if;
  total:=jsonb_array_length(p_events);
  if total not between 1 and 25 then
    raise exception 'Choose between 1 and 25 reviewed events.' using errcode='22023';
  end if;

  if exists(select from jsonb_array_elements(p_events) as input(value) where case
    when jsonb_typeof(input.value) is distinct from 'object' then true
    else input.value-array['eventId','providerId','eventType']<>'{}'::jsonb
      or jsonb_typeof(input.value->'eventId') is distinct from 'string'
      or input.value->>'eventId' !~ '^[1-9][0-9]{0,18}$'
      or (char_length(input.value->>'eventId')=19 and (input.value->>'eventId') collate "C">'9223372036854775807')
      or jsonb_typeof(input.value->'providerId') is distinct from 'string'
      or input.value->>'providerId' !~ '^[1-9][0-9]{0,18}$'
      or (char_length(input.value->>'providerId')=19 and (input.value->>'providerId') collate "C">'9223372036854775807')
      or jsonb_typeof(input.value->'eventType') is distinct from 'string'
      or input.value->>'eventType' not in ('tournament','team_league','club_league') end) then
    raise exception 'Each reviewed archive needs an exact event ID, provider ID and competition type.' using errcode='22023';
  end if;
  if (select count(distinct input.value->>'eventId') from jsonb_array_elements(p_events) input(value))<>total then
    raise exception 'Choose each reviewed event once.' using errcode='22023';
  end if;

  -- Match the displayed order in the response while acquiring the event locks
  -- in numeric order for overlapping batches. Each item uses the same locked
  -- target and worker-lease checks as an individual request.
  receipts:=array_fill(null::jsonb,array[total]);
  for entry in
    select input.ordinality::integer as position,(input.value->>'eventId')::bigint as event_id,
      input.value->>'providerId' as provider_id,input.value->>'eventType' as event_type
    from jsonb_array_elements(p_events) with ordinality input(value,ordinality)
    order by event_id
  loop
    begin
      receipts[entry.position]:=private.queue_reviewed_event_archive(entry.event_id,entry.provider_id,entry.event_type,false);
    exception when serialization_failure then
      receipts[entry.position]:=jsonb_build_object('eventId',entry.event_id::text,'providerId',entry.provider_id,
        'eventType',entry.event_type,'status','changed','requestedAt',null);
    end;
  end loop;
  return jsonb_build_object('receipts',to_jsonb(receipts));
end $$;

revoke all on function public.request_admin_event_archives(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.request_admin_event_archives(jsonb) to authenticated;
notify pgrst,'reload schema';
