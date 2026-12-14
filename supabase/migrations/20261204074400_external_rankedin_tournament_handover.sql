-- Keep the public event and its old links during staging. Only a verified
-- closed external registration feed can move a non-manual event into 4M.
alter table private.event_competition_handover_clearances
  add column registration_closed_at timestamptz,
  add column external_state text,
  add constraint competition_handover_external_state check (
    (registration_closed_at is null and external_state is null) or (
      registration_closed_at is not null and isfinite(registration_closed_at)
      and registration_closed_at<=checked_at and external_state is not null and external_state ~ '^[a-f0-9]{64}$'
    )
  );

alter table private.event_competition_handovers
  add column registration_source text not null default '4m',
  add column registration_closed_at timestamptz,
  add constraint competition_handover_registration_source check (
    (registration_source='4m' and registration_closed_at is null) or
    (registration_source='rankedin' and registration_closed_at is not null and isfinite(registration_closed_at))
  );

create or replace function private.event_competition_handover_receipt(p_receipt private.event_competition_handovers)
returns jsonb language sql stable strict set search_path='' as $$
  select jsonb_build_object('eventId',p_receipt.event_id::text,'eventName',p_receipt.event_name,
    'startDate',to_char(p_receipt.start_date,'YYYY-MM-DD'),'state','complete','providerId',p_receipt.provider_id,
    'reason',null,'reviewToken',null,'registrationSource',p_receipt.registration_source,
    'handedOverAt',to_char(p_receipt.handed_over_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
$$;

create or replace function private.event_competition_handover_review(p_event bigint,p_actor uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  c public.calendar;
  receipt private.event_competition_handovers;
  source jsonb;
  provider text;
  blocker text;
  state text;
  token text;
begin
  select * into receipt from private.event_competition_handovers h where h.event_id=p_event;
  if found then return private.event_competition_handover_receipt(receipt); end if;
  select * into c from public.calendar row where row.id=p_event;
  source:=private.admin_migration_event_link(c.rankedin_id::text,c.rankedin_url,c.is_league,c.is_quick_event);
  provider:=source->>'providerId';

  if c.id is null then blocker:='This Calendar event is unavailable.';
  elsif c.is_manual is not true and provider is null then
    blocker:='Choose a tournament with an exact registration source.';
  elsif c.is_league is true or c.is_weekly is true or c.is_quick_event is true then
    blocker:='Only a fixed-pair 4M tournament can be handed over here.';
  elsif lower(coalesce(c.event_status,'')) in ('cancelled','canceled','finished','completed','archived','live','in_progress','withdrawn')
    or c.cancelled_at is not null or c.start_date is null
    or c.start_date not between (clock_timestamp() at time zone 'Africa/Johannesburg')::date+1 and date '9999-12-31' then
    blocker:='The event must start on a future South African date and remain open for preparation.';
  elsif source->'conflict' is distinct from 'false'::jsonb or source->>'eventType' is distinct from 'tournament' then
    blocker:='The saved RankedIn link is conflicting or could not be verified.';
  elsif provider is not null then
    if exists(select from private.event_competition_handovers h where h.provider_id=provider)
      or exists(select from public.calendar other where other.id<>p_event
        and (btrim(other.rankedin_id::text)=provider or other.rankedin_url ilike '%/tournament/'||provider||'%')
        and provider in (select private.event_handover_tournament_ids(other.rankedin_id::text,other.rankedin_url,
          other.is_league))) then
      blocker:='This RankedIn tournament is already linked to another Calendar event.';
    elsif not exists(select from public.tournament_divisions v where v.event_id=p_event
      and v.is_active is distinct from false and v.cancelled_at is null) then
      blocker:='Add an active tournament division in 4M before handing over.';
    elsif exists(select from public.tournament_divisions v where v.event_id=p_event and v.is_active is distinct from false
      and v.cancelled_at is null and (
        exists(select from public.draws d where d.division_id=v.id and d.event_id=p_event
          and d.format not in ('knockout','group_only','group_knockout') and d.status is distinct from 'archived')
        or exists(select from public.tournament_confirmations t where t.division_id=v.id and t.event_id=p_event
          and t.configuration->>'format' not in ('knockout','group_only','group_knockout'))
        or exists(select from public.draw_player_reviews r where r.division_id=v.id and r.event_id=p_event
          and r.state#>>'{workflow,format}' not in ('knockout','group_only','group_knockout')))) then
      blocker:='A division uses a format that is outside this fixed-pair handover.';
    elsif private.event_handover_has_provider_publication(p_event,provider) then
      blocker:='A published RankedIn draw or result is already recorded. Keep its original source.';
    end if;
  end if;
  if blocker is not null then state:='blocked';
  elsif provider is null then state:='unlinked';
  else
    state:='ready';
    token:=encode(sha256(convert_to(jsonb_build_array('event-competition-handover',p_actor,to_jsonb(c),provider)::text,'UTF8')),'hex');
  end if;
  return jsonb_build_object('eventId',p_event::text,'eventName',coalesce(nullif(btrim(c.event_name),''),'Event #'||p_event::text),
    'startDate',case when c.start_date between date '0001-01-01' and date '9999-12-31' then to_char(c.start_date,'YYYY-MM-DD') end,
    'state',state,'providerId',provider,'reason',blocker,'reviewToken',token,'handedOverAt',null,
    'registrationSource',case when c.id is null then null when c.is_manual is true then '4m' else 'rankedin' end);
end $$;

create function private.record_competition_handover_clearance(
  p_event bigint,p_actor uuid,p_session_id uuid,p_review_token text,p_expected_provider_id text,p_checked_at timestamptz,
  p_registration_closed_at timestamptz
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
  if (review->>'registrationSource'='rankedin') is distinct from (p_registration_closed_at is not null) then
    raise exception 'Verify that RankedIn registration is closed before moving the tournament.' using errcode='40001';
  end if;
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
      roster=null,roster_token=null,roster_export_digest=null,registration_closed_at=null,external_state=null;
  return true;
end $$;

create or replace function public.record_admin_competition_handover_clearance(
  p_event bigint,p_actor uuid,p_session_id uuid,p_review_token text,p_expected_provider_id text,p_checked_at timestamptz
) returns boolean language sql volatile security definer set search_path='' as $$
  select private.record_competition_handover_clearance(p_event,p_actor,p_session_id,p_review_token,p_expected_provider_id,p_checked_at,null)
$$;

create function private.require_external_competition_handover_closure(p_checked_at timestamptz,p_registration_closed_at timestamptz)
returns void language plpgsql stable set search_path='' as $$
begin
  if p_checked_at is null or not isfinite(p_checked_at) or p_registration_closed_at is null
    or not isfinite(p_registration_closed_at) or p_registration_closed_at>p_checked_at
    or p_checked_at<=clock_timestamp()-interval '2 minutes' or p_checked_at>clock_timestamp()+interval '5 seconds' then
    raise exception 'Check that entries are closed in the current RankedIn feed.' using errcode='40001';
  end if;
end $$;

-- Check that there are no unreviewed local entries, pending checkout activity,
-- or legacy payments that would lose their registration readback after the move.
-- The normal roster verifier has already resolved every source pair by this point.
create function private.external_competition_handover_state(p_event bigint,p_provider text,p_roster jsonb)
returns text language plpgsql stable set search_path='' as $$
declare
  roster_mismatch boolean;
  payment_pending boolean;
  state text;
begin
  with native as materialized (
    select r.*,lower(btrim(r.email)) as owner_contact,lower(btrim(r.partner_email)) as partner_contact
    from public.event_registrations r
    where r.event_id=p_event and r.status='registered' and not coalesce(r.is_test,false)
  ), source_entries as materialized (
    select d.id as division_id,c->>'classId' as class_id,e->>'entryId' as entry_id,
      e#>>'{players,0}' as player_a,e#>>'{players,1}' as player_b
    from jsonb_array_elements(p_roster->'classes') c
    join public.tournament_divisions d on d.event_id=p_event and btrim(d.rankedin_class_id)=c->>'classId'
      and coalesce(d.is_active,true) and d.cancelled_at is null
    cross join lateral jsonb_array_elements(c->'entries') e
  ), mirrored as materialized (
    select e.division_id,lower(btrim(a.email)) contact_a,lower(btrim(b.email)) contact_b
    from source_entries e
    left join lateral (
      select saved.guest_player_id from private.event_roster_guest_decisions saved
      where saved.event_id=p_event and saved.provider_id=p_provider and saved.class_id=e.class_id and saved.entry_id=e.entry_id
      order by saved.revision desc limit 1
    ) g on e.player_a is null or e.player_b is null
    join public.players a on a.approved is true and a.account_type='player'
      and (case when e.player_a is null then a.id=g.guest_player_id else upper(btrim(a.rankedin_id))=e.player_a end)
    join public.players b on b.approved is true and b.account_type='player'
      and (case when e.player_b is null then b.id=g.guest_player_id else upper(btrim(b.rankedin_id))=e.player_b end)
  ), legacy as materialized (
    select p.*,coalesce(nullif(lower(btrim(p.email)),''),nullif(lower(btrim(owner.email)),'')) as owner_contact
    from public.tournament_participants p left join public.players owner on owner.id=p.profile_id
    where p.event_id=p_event and not coalesce(p.is_test,false)
  ), paid_links as materialized (
    select p.id as participant_id,n.id as registration_id,n.owner_contact,n.division_id,lower(btrim(n.division)) as division_name
    from legacy p join native n on p.metadata->>'registration_id'=n.id::text
      and p.owner_contact=n.owner_contact and lower(btrim(p.class_name))=lower(btrim(n.division))
      and n.payment_status='paid'
  ), payments as materialized (
    select p.* from public.payments p where p.event_id=p_event and p.payment_type='event_entry_fee'
      and not coalesce(p.is_test,false)
  )
  select exists (
    select from native n where not exists (
      select from mirrored m where m.division_id=n.division_id and
        ((m.contact_a=n.owner_contact and m.contact_b=n.partner_contact) or
          (m.contact_b=n.owner_contact and m.contact_a=n.partner_contact))
    )
  ) or exists (
    select from legacy p
    where coalesce(p.metadata->>'status','') not in ('withdrawn','cancelled','canceled')
      and p.metadata->>'withdrawn_at' is null and p.metadata->>'cancelled_at' is null
      and coalesce(p.metadata->>'withdrawn','')<>'true' and coalesce(p.metadata->>'cancelled','')<>'true'
      and not exists(select from native n where p.owner_contact in (n.owner_contact,n.partner_contact)
        and lower(btrim(p.class_name))=lower(btrim(n.division)))
  ), exists(select from private.event_checkout_holds h where h.event_id=p_event and h.state='active' and h.expires_at>clock_timestamp())
    or exists(select from legacy p where p.is_paid is true and not exists(select from paid_links l where l.participant_id=p.id))
    or exists(select from payments p where p.status in ('pending','processing','refund_pending')
      or (p.status in ('success','partially_refunded') and (
        case when nullif(p.metadata->>'participant_id','') is not null then not exists (
          select from paid_links l where l.participant_id::text=p.metadata->>'participant_id'
            and (l.registration_id::text=p.metadata->>'registration_id'
              or (nullif(p.metadata->>'registration_id','') is null and exists(
                select from private.host_division_move_checkout_contacts(p_event,p.metadata) contact
                where contact.event_key=p_event::text and contact.email=l.owner_contact
                  and (contact.division_key=l.division_id::text
                    or (contact.division_key is null and contact.division_name=l.division_name)))))
        )
        when nullif(p.metadata->>'registration_id','') is not null then not exists (
          select from native n where n.id::text=p.metadata->>'registration_id' and n.payment_status='paid'
        )
        else not exists (
          select from private.host_division_move_checkout_contacts(p_event,p.metadata) contact where contact.event_key=p_event::text
        ) or exists (
          select from private.host_division_move_checkout_contacts(p_event,p.metadata) contact
          where contact.event_key is distinct from p_event::text or not exists (
            select from native n where n.owner_contact=contact.email and n.payment_status='paid'
              and (n.division_id::text=contact.division_key
                or (contact.division_key is null and lower(btrim(n.division))=contact.division_name))
          )
        ) end
      ))),
    encode(sha256(convert_to(jsonb_build_array(
      'rankedin-external-handover-v1',p_event,p_provider,p_roster,
      (select jsonb_agg(to_jsonb(d) order by d.id) from public.tournament_divisions d where d.event_id=p_event),
      (select jsonb_agg(to_jsonb(n) order by n.id) from native n),
      (select jsonb_agg(to_jsonb(p) order by p.id) from legacy p),
      (select jsonb_agg(to_jsonb(p) order by to_jsonb(p)::text) from payments p)
    )::text,'UTF8')),'hex')
  into roster_mismatch,payment_pending,state;

  if payment_pending then
    raise exception 'Reconcile outstanding checkout or payment records for this event before moving it to 4M.'
      using errcode='40001',hint='registration_payment_review';
  end if;
  if roster_mismatch then
    raise exception 'Resolve the 4M entries that are outside the verified RankedIn pairs before moving this event.'
      using errcode='40001',hint='registration_roster_review';
  end if;
  return state;
end $$;

create function public.record_admin_external_competition_handover_clearance(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,
  p_review_token text,p_roster_token text,p_roster jsonb,p_export_digest text,p_registration_closed_at timestamptz
) returns boolean language plpgsql volatile security definer set search_path='' as $$
declare current_roster jsonb; state text;
begin
  perform private.require_external_competition_handover_closure(p_checked_at,p_registration_closed_at);
  if ((p_roster is null)<>(p_roster_token is null)) or
    (p_roster_token is not null and p_roster_token !~ '^[a-f0-9]{64}$') or
    (p_export_digest is not null and (p_roster is null or p_export_digest !~ '^[a-f0-9]{64}$')) then
    raise exception 'Review the exact closed RankedIn roster before confirming handover.' using errcode='22023';
  end if;
  perform private.record_competition_handover_clearance(
    p_event,p_actor,p_session_id,p_review_token,p_expected_provider_id,p_checked_at,p_registration_closed_at);
  if exists(select from private.event_competition_handovers h where h.event_id=p_event
    and h.provider_id=p_expected_provider_id and h.handed_over_by=p_actor and h.review_token=p_review_token
    and h.registration_source='rankedin'
    and h.roster_export_token is not distinct from private.admin_competition_handover_export_token(p_roster_token,p_export_digest)
    and h.roster_export_digest is not distinct from p_export_digest) then
    return true;
  end if;
  if p_roster is not null then
    current_roster:=public.review_admin_competition_handover_roster(
      p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_roster);
    if current_roster->>'rosterToken' is distinct from p_roster_token then
      raise exception 'The RankedIn roster or its 4M pair evidence changed. Review the handover again.'
        using errcode='40001',hint='roster_mismatch';
    end if;
  end if;
  state:=private.external_competition_handover_state(p_event,p_expected_provider_id,p_roster);
  update private.event_competition_handover_clearances g set roster=p_roster,roster_token=p_roster_token,
    roster_export_digest=p_export_digest,registration_closed_at=p_registration_closed_at,external_state=state
  where g.event_id=p_event and g.actor_id=p_actor and g.session_id=p_session_id and g.provider_id=p_expected_provider_id
    and g.review_token=p_review_token and g.checked_at=p_checked_at;
  if not found then raise exception 'The handover clearance changed. Review the handover again.' using errcode='40001'; end if;
  return true;
end $$;

create or replace function private.confirm_admin_event_competition_handover(
  p_event bigint,p_review_token text,p_roster_token text,p_export_digest text
) returns jsonb language plpgsql volatile set search_path='' as $$
declare
  actor uuid:=private.require_event_competition_handover_admin();
  actor_session text:=auth.jwt()->>'session_id';
  c public.calendar;
  current_review jsonb;
  receipt private.event_competition_handovers;
  provider text;
  clearance private.event_competition_handover_clearances;
  current_roster jsonb;
  external_handover boolean;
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
    if receipt.roster_export_digest is distinct from p_export_digest or receipt.roster_export_token is distinct from p_roster_token then
      raise exception 'The handover was confirmed with different evidence. Review the saved handover.' using errcode='40001';
    end if;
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
  external_handover:=c.is_manual is not true;
  if external_handover is distinct from (clearance.registration_closed_at is not null) then
    raise exception 'Verify that RankedIn registration is closed before moving the tournament.' using errcode='40001';
  end if;
  if clearance.roster_export_digest is distinct from p_export_digest
    or private.admin_competition_handover_export_token(clearance.roster_token,clearance.roster_export_digest) is distinct from p_roster_token then
    raise exception 'The reviewed RankedIn roster export changed. Review the handover again.' using errcode='40001';
  end if;
  if external_handover then
    -- The handover updates division deadlines. Acquire that write lock without
    -- upgrading a weaker relation lock or waiting behind a concurrent checkout.
    lock table public.tournament_divisions in share row exclusive mode nowait;
    lock table public.tournament_participants,public.payments,private.event_checkout_holds,
      public.players,public.event_registrations in share mode nowait;
    if private.external_competition_handover_state(p_event,provider,clearance.roster) is distinct from clearance.external_state then
      raise exception 'The entries or registration policies changed. Review the handover again.' using errcode='40001';
    end if;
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
    event_name,event_slug,start_date,handed_over_by,review_token,roster_export_digest,roster_export_token,
    registration_source,registration_closed_at)
  values(p_event,provider,c.rankedin_id::text,c.rankedin_url,current_review->>'eventName',c.slug,c.start_date,actor,p_review_token,
    clearance.roster_export_digest,p_roster_token,
    case when external_handover then 'rankedin' else '4m' end,clearance.registration_closed_at)
  returning * into receipt;
  if external_handover then
    update public.tournament_divisions v set entries_close_at=least(v.entries_close_at,clearance.registration_closed_at)
    where v.event_id=p_event and coalesce(v.is_active,true) and v.cancelled_at is null
      and v.entries_close_at>clearance.registration_closed_at;
    update public.calendar set rankedin_id=null,rankedin_url=null,is_manual=true,
      registration_closes_at=least(c.registration_closes_at,clearance.registration_closed_at),
      registration_opens_at=case when c.registration_opens_at>clearance.registration_closed_at then null else c.registration_opens_at end,
      allow_payments_after_close=false
    where id=p_event;
  else
    update public.calendar set rankedin_id=null,rankedin_url=null where id=p_event;
  end if;
  delete from private.event_competition_handover_clearances g where g.event_id=p_event;
  return private.event_competition_handover_receipt(receipt);
exception when lock_not_available then
  raise exception 'The 4M roster is being updated. Review the handover again.' using errcode='40001';
end $$;

-- Reuse the transfer engine. The external service routes verify closure,
-- and the original signatures remain limited to 4M registrations.
alter function public.review_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text) set schema private;
alter function public.apply_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text,text) set schema private;
revoke all on function private.review_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text),
  private.apply_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text,text)
  from public,anon,authenticated,service_role;

create function private.require_competition_transfer_registration_source(p_event bigint,p_external boolean)
returns void language plpgsql stable set search_path='' as $$
begin
  if not exists(select from public.calendar c where c.id=p_event and (c.is_manual is not true)=p_external) then
    raise exception 'Review the current event and its verified registration source before transferring pairs.' using errcode='40001';
  end if;
end $$;

create function private.apply_rankedin_competition_roster_transfer(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_roster jsonb,
  p_export_digest text,p_transfer_token text,p_external boolean,p_registration_closed_at timestamptz
) returns jsonb language plpgsql volatile set search_path='' as $$
declare receipt jsonb;
begin
  perform private.competition_roster_transfer_session(p_event,p_actor,p_session_id,p_expected_provider_id,p_export_digest);
  receipt:=public.read_admin_competition_roster_transfer_receipt(
    p_event,p_actor,p_session_id,p_expected_provider_id,p_transfer_token,p_export_digest);
  if receipt is not null then return receipt; end if;
  perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
  lock table public.rankedin_cache,public.rankedin_results_cache,private.rankedin_history_records in share mode nowait;
  perform 1 from public.calendar c where c.id=p_event for update nowait;
  perform private.require_competition_transfer_registration_source(p_event,p_external);
  if p_external then
    perform private.require_external_competition_handover_closure(p_checked_at,p_registration_closed_at);
  end if;
  return private.apply_admin_competition_roster_transfer(
    p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_roster,p_export_digest,p_transfer_token
  );
exception when lock_not_available then
  raise exception 'The event entries changed or are being updated. Review the transfer again.' using errcode='40001';
end $$;

create function public.review_admin_competition_roster_transfer(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_roster jsonb,p_export_digest text
) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.competition_roster_transfer_session(p_event,p_actor,p_session_id,p_expected_provider_id,p_export_digest);
  perform private.require_competition_transfer_registration_source(p_event,false);
  return private.review_admin_competition_roster_transfer(
    p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_roster,p_export_digest);
end $$;

create function public.apply_admin_competition_roster_transfer(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_roster jsonb,
  p_export_digest text,p_transfer_token text
) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.apply_rankedin_competition_roster_transfer(
    p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_roster,p_export_digest,p_transfer_token,false,null)
$$;

create function public.review_admin_external_competition_roster_transfer(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_roster jsonb,
  p_export_digest text,p_registration_closed_at timestamptz
) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.competition_roster_transfer_session(p_event,p_actor,p_session_id,p_expected_provider_id,p_export_digest);
  perform private.require_competition_transfer_registration_source(p_event,true);
  perform private.require_external_competition_handover_closure(p_checked_at,p_registration_closed_at);
  return private.review_admin_competition_roster_transfer(
    p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_roster,p_export_digest);
end $$;

create function public.apply_admin_external_competition_roster_transfer(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,p_roster jsonb,
  p_export_digest text,p_transfer_token text,p_registration_closed_at timestamptz
) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.apply_rankedin_competition_roster_transfer(
    p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_roster,p_export_digest,p_transfer_token,true,p_registration_closed_at)
$$;

create function private.is_staged_external_rankedin_registration(p_event bigint,p_registration uuid)
returns boolean language sql stable set search_path='' as $$
  select exists(
    select from private.competition_roster_transfer_receipts r
    join public.calendar c on c.id=r.event_id and c.is_manual is not true
    cross join lateral jsonb_array_elements(r.pairs) pair
    where r.event_id=p_event and pair->'registrations' @> jsonb_build_array(p_registration)
  )
$$;

-- Keep imported participant rows during an exact transfer and during later
-- edits to its staged native entries while RankedIn is still the public source.
do $external_sync$
declare definition text; patched text;
begin
  if to_regprocedure('private.sync_verified_registration_participant()') is null then return; end if;
  definition:=pg_get_functiondef('private.sync_verified_registration_participant()'::regprocedure);
  patched:=regexp_replace(definition,'\mBEGIN\M',$body$BEGIN
  IF TG_OP='INSERT' AND TG_RELID='public.event_registrations'::regclass
    AND NEW.status='registered' AND NEW.payment_status='pending'
    AND private.is_rankedin_transfer_registration(NEW.id,NEW.event_id,NEW.division_id)
  THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND TG_RELID='public.event_registrations'::regclass
    AND private.is_staged_external_rankedin_registration(OLD.event_id,OLD.id)
  THEN RETURN NEW; END IF;
$body$,'i');
  if patched=definition then raise exception 'Could not scope imported participant sync to the exact transfer'; end if;
  execute patched;
end
$external_sync$;

create function private.guard_external_competition_handover()
returns trigger language plpgsql security definer set search_path='' as $$
declare original text; revised text;
begin
  if old.is_manual is true then return new; end if;
  original:=private.admin_migration_event_link(old.rankedin_id::text,old.rankedin_url,old.is_league,old.is_quick_event)->>'providerId';
  if original is null or old.is_league is true or old.is_quick_event is true or old.is_weekly is true then return new; end if;
  revised:=private.admin_migration_event_link(new.rankedin_id::text,new.rankedin_url,new.is_league,new.is_quick_event)->>'providerId';
  if (new.is_manual is true or revised is null
      or (revised is distinct from original and exists(
        select from private.competition_roster_transfer_receipts r where r.event_id=old.id and r.provider_id=original)))
    and not exists(select from private.event_competition_handovers h where h.event_id=old.id and h.provider_id=original
      and h.registration_source='rankedin' and h.registration_closed_at is not null) then
    raise exception 'Move this RankedIn tournament through verified competition handover.' using errcode='23514';
  end if;
  return new;
end $$;
create trigger guard_external_competition_handover before update of rankedin_id,rankedin_url,is_manual
on public.calendar for each row execute function private.guard_external_competition_handover();

revoke all on function private.record_competition_handover_clearance(bigint,uuid,uuid,text,text,timestamptz,timestamptz),
  private.require_external_competition_handover_closure(timestamptz,timestamptz),
  private.external_competition_handover_state(bigint,text,jsonb),
  private.require_competition_transfer_registration_source(bigint,boolean),
  private.apply_rankedin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text,text,boolean,timestamptz),
  private.is_staged_external_rankedin_registration(bigint,uuid),
  private.guard_external_competition_handover()
  from public,anon,authenticated,service_role;

revoke all on function public.record_admin_external_competition_handover_clearance(bigint,uuid,uuid,text,timestamptz,text,text,jsonb,text,timestamptz),
  public.review_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text),
  public.apply_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text,text),
  public.review_admin_external_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text,timestamptz),
  public.apply_admin_external_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text,text,timestamptz)
  from public,anon,authenticated,service_role;
grant execute on function public.record_admin_external_competition_handover_clearance(bigint,uuid,uuid,text,timestamptz,text,text,jsonb,text,timestamptz),
  public.review_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text),
  public.apply_admin_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text,text),
  public.review_admin_external_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text,timestamptz),
  public.apply_admin_external_competition_roster_transfer(bigint,uuid,uuid,text,timestamptz,jsonb,text,text,timestamptz)
  to service_role;
notify pgrst,'reload schema';
