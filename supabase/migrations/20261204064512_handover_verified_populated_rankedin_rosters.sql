alter table private.event_competition_handover_clearances
  add column roster jsonb,
  add column roster_token text,
  add check (roster is null and roster_token is null or roster is not null and jsonb_typeof(roster)='object'
    and roster_token is not null and roster_token ~ '^[a-f0-9]{64}$');

create function private.admin_competition_handover_roster_state(p_event bigint,p_actor uuid,p_session_id uuid,p_provider text,p_roster jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  class_row jsonb;
  entry_row jsonb;
  class_id text;
  entry_id text;
  first_player text;
  second_player text;
  guest_proof text;
  guest_identity text;
  pair_count integer:=0;
  result jsonb;
  mismatch boolean;
begin
  if jsonb_typeof(p_roster) is distinct from 'object' or octet_length(p_roster::text)>1048576
    or p_roster-array['classes','totalPeople']<>'{}'::jsonb or jsonb_typeof(p_roster->'totalPeople') is distinct from 'number'
    or p_roster->>'totalPeople' !~ '^[1-9][0-9]{0,3}$' or jsonb_typeof(p_roster->'classes') is distinct from 'array' then
    raise exception 'Provide a complete exact RankedIn roster snapshot.' using errcode='22023';
  end if;
  if (p_roster->>'totalPeople')::integer not between 2 and 8000 or jsonb_array_length(p_roster->'classes') not between 1 and 24
    or exists(select from jsonb_array_elements(p_roster->'classes') c group by c->>'classId' having count(*)>1) then
    raise exception 'Provide complete, unique RankedIn classes.' using errcode='22023';
  end if;
  for class_row in select value from jsonb_array_elements(p_roster->'classes') loop
    class_id:=class_row->>'classId';
    if jsonb_typeof(class_row->'classId') is distinct from 'string' or class_id !~ '^[1-9][0-9]{0,18}$'
      or (length(class_id)=19 and class_id collate "C">'9223372036854775807')
      or class_row-array['classId','totalEntries','entries']<>'{}'::jsonb
      or jsonb_typeof(class_row->'totalEntries') is distinct from 'number' or class_row->>'totalEntries' !~ '^(0|[1-9][0-9]{0,3})$'
      or jsonb_typeof(class_row->'entries') is distinct from 'array' then
      raise exception 'Invalid RankedIn class in the handover roster.' using errcode='22023';
    end if;
    pair_count:=pair_count+jsonb_array_length(class_row->'entries');
    if pair_count>4000 or jsonb_array_length(class_row->'entries')<>(class_row->>'totalEntries')::integer
      or exists(select from jsonb_array_elements(class_row->'entries') e group by e->>'entryId' having count(*)>1) then
      raise exception 'Provide complete, unique RankedIn entries.' using errcode='22023';
    end if;
    for entry_row in select value from jsonb_array_elements(class_row->'entries') loop
      entry_id:=entry_row->>'entryId';
      if jsonb_typeof(entry_row->'entryId') is distinct from 'string' or entry_id !~ '^[1-9][0-9]{0,18}$'
        or (length(entry_id)=19 and entry_id collate "C">'9223372036854775807')
        or entry_row-array['entryId','players','guestProof','guestIdentity']<>'{}'::jsonb
        or jsonb_typeof(entry_row->'players') is distinct from 'array' or not (entry_row ?& array['guestProof','guestIdentity']) then
        raise exception 'Invalid RankedIn entry in the handover roster.' using errcode='22023';
      end if;
      first_player:=entry_row#>>'{players,0}';
      second_player:=entry_row#>>'{players,1}';
      guest_proof:=entry_row->>'guestProof';
      guest_identity:=entry_row->>'guestIdentity';
      if jsonb_array_length(entry_row->'players')<>2 or first_player is not distinct from second_player
        or exists(select from jsonb_array_elements(entry_row->'players') p where jsonb_typeof(p)<>'null'
          and (jsonb_typeof(p)<>'string' or p#>>'{}' !~ '^R[0-9]{9}$' or p#>>'{}'='R000000000'))
        or ((first_player is null or second_player is null) and
          (jsonb_typeof(entry_row->'guestProof') is distinct from 'string' or coalesce(guest_proof,'') !~ '^[a-f0-9]{64}$'
            or jsonb_typeof(entry_row->'guestIdentity') is distinct from 'string' or coalesce(guest_identity,'') !~ '^[a-f0-9]{64}$'))
        or (first_player is not null and second_player is not null and (guest_proof is not null or guest_identity is not null)) then
        raise exception 'Provide two exact RankedIn player slots for each entry.' using errcode='22023';
      end if;
    end loop;
  end loop;
  if pair_count=0 then raise exception 'Provide a populated RankedIn roster.' using errcode='22023'; end if;

  with scope as materialized (
    select c->>'classId' class_id,c->'entries' entries,
      case when d.matches=1 and d.active then d.id end division_id
    from jsonb_array_elements(p_roster->'classes') c
    cross join lateral (
      select count(*) matches,(array_agg(v.id))[1] id,bool_and(coalesce(v.is_active,true) and v.cancelled_at is null) active
      from public.tournament_divisions v where v.event_id=p_event and btrim(v.rankedin_class_id)=c->>'classId'
    ) d
  ), source_entries as materialized (
    select s.class_id,s.division_id,e->>'entryId' entry_id,e#>>'{players,0}' provider_a,e#>>'{players,1}' provider_b,e->>'guestProof' guest_proof
      ,e->>'guestIdentity' guest_identity
    from scope s cross join lateral jsonb_array_elements(s.entries) e
  ), approved as materialized (
    select p.id,upper(btrim(p.rankedin_id)) provider,nullif(lower(btrim(p.email)),'') email,
      count(*) over(partition by upper(btrim(p.rankedin_id))) provider_owners,
      count(*) over(partition by nullif(lower(btrim(p.email)),'')) email_owners
    from public.players p where p.approved is true and p.account_type='player'
  ), native_entries as materialized (
    select r.id,r.division_id,nullif(lower(btrim(r.email)),'') owner_email,nullif(lower(btrim(r.partner_email)),'') partner_email,
      nullif(btrim(r.partner_name),'') partner_name
    from public.event_registrations r join scope s on s.division_id=r.division_id
    where r.event_id=p_event and r.status='registered' and not coalesce(r.is_test,false)
  ), native_pairs as materialized (
    select division_id,least(owner_email,partner_email) email_a,greatest(owner_email,partner_email) email_b,
      jsonb_agg(jsonb_build_array(id,owner_email,partner_email,partner_name) order by id) pair_rows
    from native_entries where owner_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      and partner_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' and owner_email<>partner_email
    group by division_id,least(owner_email,partner_email),greatest(owner_email,partner_email)
    having count(*)=count(distinct owner_email) and bool_or(partner_name is not null)
  ), canonical_pairs as (
    select e.class_id,e.entry_id,e.division_id,a.id player_a,b.id player_b,n.pair_rows binding,null::uuid guest_decision
    from source_entries e
    join approved a on a.provider=e.provider_a and a.provider_owners=1 and a.email_owners=1
    join approved b on b.provider=e.provider_b and b.provider_owners=1 and b.email_owners=1
    join native_pairs n on n.division_id=e.division_id and n.email_a=least(a.email,b.email) and n.email_b=greatest(a.email,b.email)
    where e.guest_proof is null and not exists (
      select from native_entries r where r.division_id=e.division_id
        and (r.owner_email in (n.email_a,n.email_b) or r.partner_email in (n.email_a,n.email_b))
        and (r.partner_email is not null or r.partner_name is not null)
        and (r.owner_email is null or r.partner_email is null or least(r.owner_email,r.partner_email)<>n.email_a
          or greatest(r.owner_email,r.partner_email)<>n.email_b)
    )
  ), guest_evidence as materialized (
    select e.*,d.id guest_decision,d.known_player_id,d.guest_player_id,d.local_key,d.revision
    from source_entries e cross join lateral (
      select saved.* from private.event_roster_guest_decisions saved where saved.event_id=p_event and saved.provider_id=p_provider
        and saved.class_id=e.class_id and saved.entry_id=e.entry_id order by saved.revision desc limit 1
    ) d
    where e.division_id is not null and e.guest_proof is not null and d.action='link' and d.source_proof=e.guest_proof
      and d.known_provider_id=coalesce(e.provider_a,e.provider_b)
  ), guest_targets as materialized (
    select g.*,private.admin_event_roster_guest_target(p_event,g.class_id,coalesce(g.provider_a,g.provider_b)) target
    from guest_evidence g
  ), matches as materialized (
    select * from canonical_pairs
    union all
    select g.class_id,g.entry_id,g.division_id,
      case when g.provider_a is null then g.guest_player_id else g.known_player_id end,
      case when g.provider_b is null then g.guest_player_id else g.known_player_id end,
      jsonb_build_array(g.local_key,g.revision),g.guest_decision
    from guest_targets g where g.target->>'localKey'=g.local_key
      and g.target#>>'{knownPlayer,playerId}'=g.known_player_id::text and g.target#>>'{guestPlayer,playerId}'=g.guest_player_id::text
  ), actual_members as materialized (
    select m.class_id,member.player_id,member.source_key from matches m join source_entries s using (class_id,entry_id)
    cross join lateral (values
      (m.player_a,coalesce('r:'||s.provider_a,'g:'||s.guest_identity)),
      (m.player_b,coalesce('r:'||s.provider_b,'g:'||s.guest_identity))
    ) member(player_id,source_key)
  ), provider_snapshot as (
    select jsonb_agg(jsonb_build_array(s.class_id,s.division_id,coalesce((select jsonb_agg(
      jsonb_build_array(e.entry_id,e.provider_a,e.provider_b,e.guest_proof,e.guest_identity) order by e.entry_id::bigint)
      from source_entries e where e.class_id=s.class_id),'[]'::jsonb)) order by s.class_id::bigint) data
    from scope s
  )
  select jsonb_build_object('eventId',p_event::text,'providerId',p_provider,'pairs',count(*),'reviewedGuests',count(m.guest_decision),
    'rosterToken',encode(sha256(convert_to(jsonb_build_array('rankedin-populated-handover-v1',p_event,p_provider,p_actor,p_session_id,
      p_roster->'totalPeople',(select data from provider_snapshot),jsonb_agg(jsonb_build_array(m.class_id,m.entry_id,m.division_id,
        m.player_a,m.player_b,m.binding,m.guest_decision) order by m.class_id::bigint,m.entry_id::bigint))::text,'UTF8')),'hex')),
    count(*)<>pair_count or exists(select from scope s where s.division_id is null)
      or exists(select from actual_members p group by p.class_id,p.player_id having count(*)>1)
      or exists(select from actual_members p group by p.source_key having count(distinct p.player_id)>1)
      or (select count(distinct p.source_key) from actual_members p)<>(p_roster->>'totalPeople')::integer
  into result,mismatch from matches m;
  if mismatch then
    raise exception 'The RankedIn roster does not match the current 4M pairs. Review the roster again.'
      using errcode='40001',hint='roster_mismatch';
  end if;
  return result;
end $$;

create function public.review_admin_competition_handover_roster(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_roster jsonb
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare review jsonb;
begin
  if private.admin_event_roster_guest_actor_active(p_actor,p_session_id) is distinct from true then
    raise exception 'A current platform administrator session is required.' using errcode='42501';
  end if;
  if p_event is null or p_event<1 or p_checked_at is null or coalesce(p_expected_provider_id,'') !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'Provide the exact Calendar and RankedIn tournament.' using errcode='22023';
  end if;
  review:=private.event_competition_handover_review(p_event,p_actor);
  if review->>'state' is distinct from 'ready' or review->>'providerId' is distinct from p_expected_provider_id
    or p_checked_at<=clock_timestamp()-interval '2 minutes' or p_checked_at>clock_timestamp()+interval '5 seconds' then
    raise exception 'The event or its RankedIn evidence changed. Review the handover again.' using errcode='40001';
  end if;
  return private.admin_competition_handover_roster_state(p_event,p_actor,p_session_id,p_expected_provider_id,p_roster);
end $$;

-- A new empty-roster clearance replaces any older populated snapshot for the same session.
create or replace function public.record_admin_competition_handover_clearance(
  p_event bigint,p_actor uuid,p_session_id uuid,p_review_token text,p_expected_provider_id text,p_checked_at timestamptz
) returns boolean language plpgsql volatile security definer set search_path='' as $$
declare
  review jsonb;
begin
  if p_event is null or p_event<1 or coalesce(p_review_token,'') !~ '^[a-f0-9]{64}$'
    or coalesce(p_expected_provider_id,'') !~ '^[1-9][0-9]{0,18}$' or p_checked_at is null then
    raise exception 'Review this Calendar handover before confirming it.' using errcode='22023';
  end if;
  if p_checked_at<=clock_timestamp()-interval '2 minutes' or p_checked_at>clock_timestamp()+interval '5 seconds' then
    raise exception 'RankedIn must be checked again before confirming this handover.' using errcode='40001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
  if not exists(select from auth.users u join auth.sessions s on s.user_id=u.id where u.id=p_actor
    and s.id=p_session_id and (s.not_after is null or s.not_after>clock_timestamp()) and u.deleted_at is null
    and (u.banned_until is null or u.banned_until<clock_timestamp()) and not coalesce(u.is_anonymous,false)
    and public.is_super_admin(u.email) is true) then
    raise exception 'A current platform administrator session is required.' using errcode='42501';
  end if;

  if p_checked_at<=clock_timestamp()-interval '2 minutes' or p_checked_at>clock_timestamp()+interval '5 seconds' then
    raise exception 'RankedIn must be checked again before confirming this handover.' using errcode='40001';
  end if;
  if exists(select from private.event_competition_handovers h where h.event_id=p_event
    and h.provider_id=p_expected_provider_id and h.handed_over_by=p_actor and h.review_token=p_review_token) then
    return true;
  end if;

  review:=private.event_competition_handover_review(p_event,p_actor);
  if review->>'state' is distinct from 'ready' or review->>'providerId' is distinct from p_expected_provider_id
    or review->>'reviewToken' is distinct from p_review_token then
    raise exception 'The event or its RankedIn evidence changed. Review the handover again.' using errcode='40001';
  end if;
  delete from private.event_competition_handover_clearances g
  where g.event_id=p_event and g.checked_at<=clock_timestamp()-interval '2 minutes';
  insert into private.event_competition_handover_clearances(event_id,actor_id,session_id,provider_id,review_token,checked_at)
  values (p_event,p_actor,p_session_id,p_expected_provider_id,p_review_token,p_checked_at)
  on conflict (event_id,actor_id,session_id) do update
    set provider_id=excluded.provider_id,review_token=excluded.review_token,checked_at=excluded.checked_at,
      roster=null,roster_token=null;
  return true;
end $$;

create or replace function public.confirm_admin_event_competition_handover(p_event bigint,p_review_token text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.require_event_competition_handover_admin();
  actor_session text:=auth.jwt()->>'session_id';
  c public.calendar;
  current_review jsonb;
  receipt private.event_competition_handovers;
  provider text;
  clearance private.event_competition_handover_clearances;
  current_roster jsonb;
begin
  if p_event is null or p_event<1 or p_review_token is null or p_review_token !~ '^[a-f0-9]{64}$' then
    raise exception 'Review this Calendar handover before confirming it.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
  -- Stabilise local publication evidence. The class cache trigger writes the
  -- results cache, so take these locks in the same order, before Calendar.
  lock table public.rankedin_cache,public.rankedin_results_cache,private.rankedin_history_records in share mode;
  select * into c from public.calendar row where row.id=p_event for update;
  select * into receipt from private.event_competition_handovers h where h.event_id=p_event;
  if found and receipt.review_token=p_review_token and receipt.handed_over_by=actor then
    return private.event_competition_handover_receipt(receipt);
  end if;
  provider:=private.admin_migration_event_link(c.rankedin_id::text,c.rankedin_url,c.is_league,c.is_quick_event)->>'providerId';
  if provider is not null then
    perform pg_advisory_xact_lock(hashtextextended('competition-handover:rankedin:'||provider,0));
  end if;
  current_review:=private.event_competition_handover_review(p_event,actor);
  if current_review->>'state' is distinct from 'ready' or current_review->>'reviewToken' is distinct from p_review_token then
    raise exception 'The event or its RankedIn evidence changed. Review the handover again.' using errcode='40001';
  end if;
  perform private.require_event_competition_handover_admin();

  select g.* into clearance from private.event_competition_handover_clearances g
  where g.event_id=p_event and g.actor_id=actor and g.session_id::text=actor_session
    and g.provider_id=provider and g.review_token=p_review_token
    and g.checked_at>clock_timestamp()-interval '2 minutes' and g.checked_at<=clock_timestamp()+interval '5 seconds' for update;
  if not found then
    raise exception 'RankedIn must be checked again before confirming this handover.' using errcode='40001';
  end if;
  if clearance.roster is not null then
    -- The event lock also serialises guest decisions. The table locks close
    -- gaps from concurrent direct profile, division and registration edits.
    lock table public.tournament_divisions,public.players,public.event_registrations in share mode nowait;
    current_roster:=private.admin_competition_handover_roster_state(p_event,actor,clearance.session_id,provider,clearance.roster);
    if current_roster->>'rosterToken' is distinct from clearance.roster_token then
      raise exception 'The RankedIn roster or its 4M pair evidence changed. Review the handover again.' using errcode='40001';
    end if;
    perform private.require_event_competition_handover_admin();
  end if;

  -- Consume proof in the same transaction as the permanent handover.
  delete from private.event_competition_handover_clearances g where g.event_id=p_event and g.actor_id=actor
    and g.session_id::text=actor_session and g.provider_id=provider and g.review_token=p_review_token
    and g.checked_at>clock_timestamp()-interval '2 minutes' and g.checked_at<=clock_timestamp()+interval '5 seconds';
  if not found then
    raise exception 'RankedIn must be checked again before confirming this handover.' using errcode='40001';
  end if;

  insert into private.event_competition_handovers(event_id,provider_id,original_rankedin_id,original_rankedin_url,
    event_name,event_slug,start_date,handed_over_by,review_token)
  values(p_event,provider,c.rankedin_id::text,c.rankedin_url,current_review->>'eventName',c.slug,c.start_date,actor,p_review_token)
  returning * into receipt;
  update public.calendar set rankedin_id=null,rankedin_url=null where id=p_event;
  delete from private.event_competition_handover_clearances g where g.event_id=p_event;
  return private.event_competition_handover_receipt(receipt);
exception when lock_not_available then
  raise exception 'The 4M roster is being updated. Review the handover again.' using errcode='40001';
end $$;

create function public.record_admin_competition_handover_roster_clearance(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,
  p_review_token text,p_roster_token text,p_roster jsonb
) returns boolean language plpgsql volatile security definer set search_path='' as $$
declare current_roster jsonb;
begin
  if private.admin_event_roster_guest_actor_active(p_actor,p_session_id) is distinct from true then
    raise exception 'A current platform administrator session is required.' using errcode='42501';
  end if;
  if p_event is null or p_event<1 or coalesce(p_review_token,'') !~ '^[a-f0-9]{64}$'
    or coalesce(p_roster_token,'') !~ '^[a-f0-9]{64}$' then
    raise exception 'Review the exact RankedIn roster before confirming the handover.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
  if exists(select from private.event_competition_handovers h where h.event_id=p_event
    and h.provider_id=p_expected_provider_id and h.handed_over_by=p_actor and h.review_token=p_review_token) then
    return public.record_admin_competition_handover_clearance(p_event,p_actor,p_session_id,p_review_token,p_expected_provider_id,p_checked_at);
  end if;

  current_roster:=public.review_admin_competition_handover_roster(p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_roster);
  if current_roster->>'rosterToken' is distinct from p_roster_token then
    raise exception 'The RankedIn roster or its 4M pair evidence changed. Review the handover again.' using errcode='40001';
  end if;
  perform public.record_admin_competition_handover_clearance(p_event,p_actor,p_session_id,p_review_token,p_expected_provider_id,p_checked_at);
  update private.event_competition_handover_clearances g set roster=p_roster,roster_token=p_roster_token
  where g.event_id=p_event and g.actor_id=p_actor and g.session_id=p_session_id and g.provider_id=p_expected_provider_id
    and g.review_token=p_review_token and g.checked_at=p_checked_at;
  if not found then raise exception 'The handover clearance changed. Review the handover again.' using errcode='40001'; end if;
  return true;
end $$;

revoke all on function private.admin_competition_handover_roster_state(bigint,uuid,uuid,text,jsonb),
  public.review_admin_competition_handover_roster(bigint,uuid,uuid,text,timestamptz,jsonb),
  public.record_admin_competition_handover_roster_clearance(bigint,uuid,uuid,text,timestamptz,text,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.review_admin_competition_handover_roster(bigint,uuid,uuid,text,timestamptz,jsonb),
  public.record_admin_competition_handover_roster_clearance(bigint,uuid,uuid,text,timestamptz,text,text,jsonb) to service_role;
notify pgrst,'reload schema';
