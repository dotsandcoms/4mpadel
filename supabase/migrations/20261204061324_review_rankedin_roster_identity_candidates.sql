-- Give the trusted roster reader possible profile IDs to verify live with RankedIn.
create function public.review_admin_event_roster_identity_candidates(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_slots jsonb
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  result jsonb;
begin
  if not exists(select from auth.users u join auth.sessions s on s.user_id=u.id where u.id=p_actor
    and s.id=p_session_id and (s.not_after is null or s.not_after>clock_timestamp()) and u.deleted_at is null
    and (u.banned_until is null or u.banned_until<clock_timestamp()) and not coalesce(u.is_anonymous,false)
    and public.is_super_admin(u.email) is true) then
    raise exception 'A current platform administrator session is required.' using errcode='42501';
  end if;
  if p_event is null or p_event<1 or p_checked_at is null or jsonb_typeof(p_slots) is distinct from 'array'
    or coalesce(p_expected_provider_id,'') !~ '^[1-9][0-9]{0,18}$' or octet_length(p_slots::text)>8192 then
    raise exception 'Provide exact RankedIn roster identity slots.' using errcode='22023';
  end if;
  if private.admin_event_roster_provider(p_event) is distinct from p_expected_provider_id
    or p_checked_at<=clock_timestamp()-interval '2 minutes' or p_checked_at>clock_timestamp()+interval '5 seconds' then
    raise exception 'The RankedIn source or roster snapshot changed. Review the roster again.' using errcode='40001';
  end if;
  if jsonb_array_length(p_slots)>16 or exists (
    select from jsonb_array_elements(p_slots) slot
    where jsonb_typeof(slot->'knownProviderId') is distinct from 'string'
      or slot->>'knownProviderId' !~ '^R[0-9]{9}$' or slot->>'knownProviderId'='R000000000'
      or exists (select from unnest(array['classId','entryId','missingInternalId']) field
        where jsonb_typeof(slot->field) is distinct from 'string' or slot->>field !~ '^[1-9][0-9]{0,18}$'
          or (length(slot->>field)=19 and slot->>field collate "C">'9223372036854775807'))
  ) or exists (
    select from jsonb_array_elements(p_slots) slot group by slot->>'classId',slot->>'entryId' having count(*)>1
  ) then raise exception 'Provide up to 16 unique RankedIn roster identity slots.' using errcode='22023'; end if;

  with slots as materialized (
    select s.ordinality position,s.value->>'classId' class_id,s.value->>'entryId' entry_id,
      s.value->>'knownProviderId' known_provider,s.value->>'missingInternalId' missing_internal,
      case when d.matches=1 and d.active then d.id end division_id
    from jsonb_array_elements(p_slots) with ordinality s
    cross join lateral (
      select count(*) matches,(array_agg(v.id order by v.id))[1] id,
        bool_and(coalesce(v.is_active,true) and v.cancelled_at is null) active
      from public.tournament_divisions v where v.event_id=p_event and btrim(v.rankedin_class_id)=s.value->>'classId'
    ) d
  ), approved_profiles as materialized (
    select normalized.*,
      count(*) over(partition by normalized.provider) provider_owners,
      count(*) over(partition by normalized.email) email_owners
    from (
      select nullif(upper(btrim(p.rankedin_id)),'') provider,nullif(lower(btrim(p.email)),'') email
      from public.players p where p.approved is true and p.account_type='player'
    ) normalized
  ), archived_profiles as (
    select ids.missing_internal,min(r.record_key) provider
    from (select distinct missing_internal from slots) ids
    join private.rankedin_history_records r on r.kind='player' and r.record_key ~ '^R[0-9]{9}$'
      and r.record_key<>'R000000000' and r.event_key is null and r.data->'internal_id'=to_jsonb(ids.missing_internal)
      and r.data->'player_ids'=jsonb_build_array(r.record_key)
    group by ids.missing_internal having count(*)=1
  ), native_entries as materialized (
    select r.division_id,nullif(lower(btrim(r.email)),'') owner_email,nullif(lower(btrim(r.partner_email)),'') partner_email,
      nullif(btrim(r.partner_name),'') partner_name
    from public.event_registrations r
    join (select distinct division_id from slots where division_id is not null) d on d.division_id=r.division_id
    where r.event_id=p_event and r.status='registered' and not coalesce(r.is_test,false)
  ), native_pairs as (
    select division_id,least(owner_email,partner_email) email_a,greatest(owner_email,partner_email) email_b
    from native_entries where owner_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      and partner_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' and owner_email<>partner_email
    group by division_id,least(owner_email,partner_email),greatest(owner_email,partner_email)
    having count(*)=count(distinct owner_email) and bool_or(partner_name is not null)
  ), known_teammates as (
    select s.position,min(case when pair.email_a=known.email then pair.email_b else pair.email_a end) email
    from slots s join approved_profiles known on known.provider=s.known_provider and known.provider_owners=1 and known.email_owners=1
    join native_pairs pair on pair.division_id=s.division_id and known.email in (pair.email_a,pair.email_b)
    where not exists (
      select from native_entries r where r.division_id=pair.division_id
        and (r.owner_email in (pair.email_a,pair.email_b) or r.partner_email in (pair.email_a,pair.email_b))
        and (r.partner_email is not null or r.partner_name is not null)
        and (r.owner_email is null or r.partner_email is null or least(r.owner_email,r.partner_email)<>pair.email_a
          or greatest(r.owner_email,r.partner_email)<>pair.email_b)
    ) group by s.position having count(*)=1
  )
  select coalesce(jsonb_agg(jsonb_build_object('classId',s.class_id,'entryId',s.entry_id,'missingInternalId',s.missing_internal,
    'candidates',array_remove(array[archived.provider,case when teammate.provider is distinct from archived.provider then teammate.provider end],null))
    order by s.position),'[]'::jsonb) into result
  from slots s
  left join archived_profiles prior on prior.missing_internal=s.missing_internal and prior.provider<>s.known_provider
  left join approved_profiles archived on archived.provider=prior.provider and archived.provider_owners=1
  left join known_teammates peer on peer.position=s.position
  left join approved_profiles teammate on teammate.email=peer.email and teammate.email_owners=1 and teammate.provider_owners=1
    and teammate.provider ~ '^R[0-9]{9}$' and teammate.provider not in ('R000000000',s.known_provider);
  return result;
end $$;

revoke all on function public.review_admin_event_roster_identity_candidates(bigint,uuid,uuid,text,timestamptz,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.review_admin_event_roster_identity_candidates(bigint,uuid,uuid,text,timestamptz,jsonb) to service_role;
notify pgrst,'reload schema';
