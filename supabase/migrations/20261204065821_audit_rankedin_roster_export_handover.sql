-- Retain a digest of the reviewed organiser export without storing the export.
alter table private.event_competition_handover_clearances
  add column roster_export_digest text,
  add constraint handover_clearance_export_digest_check
    check (roster_export_digest is null or (roster_token is not null and roster_export_digest ~ '^[a-f0-9]{64}$'));
alter table private.event_competition_handovers
  add column roster_export_digest text,
  add column roster_export_token text,
  add constraint handover_export_hashes_check
    check ((roster_export_digest is null and roster_export_token is null) or
      (roster_export_digest is not null and roster_export_digest ~ '^[a-f0-9]{64}$'
        and roster_export_token is not null and roster_export_token ~ '^[a-f0-9]{64}$'));

-- Both inputs are validated lowercase SHA-256 strings. Match the compact
-- JSON.stringify tuple used by the Edge review, including its field order.
create function private.admin_competition_handover_export_token(p_roster_token text,p_export_digest text)
returns text language sql immutable strict set search_path='' as $$
  select encode(sha256(convert_to(format('["rankedin-export-handover-v1","%s","%s"]',p_roster_token,p_export_digest),'UTF8')),'hex')
$$;

-- Every fresh clearance starts without an export. The export recorder saves
-- its digest only after the populated-roster checks succeed.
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
      roster=null,roster_token=null,roster_export_digest=null;
  return true;
end $$;

create function private.confirm_admin_event_competition_handover(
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
  if clearance.roster_export_digest is distinct from p_export_digest
    or private.admin_competition_handover_export_token(clearance.roster_token,clearance.roster_export_digest) is distinct from p_roster_token then
    raise exception 'The reviewed RankedIn roster export changed. Review the handover again.' using errcode='40001';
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
    event_name,event_slug,start_date,handed_over_by,review_token,roster_export_digest,roster_export_token)
  values(p_event,provider,c.rankedin_id::text,c.rankedin_url,current_review->>'eventName',c.slug,c.start_date,actor,p_review_token,
    clearance.roster_export_digest,p_roster_token)
  returning * into receipt;
  update public.calendar set rankedin_id=null,rankedin_url=null where id=p_event;
  delete from private.event_competition_handover_clearances g where g.event_id=p_event;
  return private.event_competition_handover_receipt(receipt);
exception when lock_not_available then
  raise exception 'The 4M roster is being updated. Review the handover again.' using errcode='40001';
end $$;

create or replace function public.confirm_admin_event_competition_handover(p_event bigint,p_review_token text)
returns jsonb language sql volatile security definer set search_path='' as $$
  select private.confirm_admin_event_competition_handover(p_event,p_review_token,null,null)
$$;

create function public.confirm_admin_event_competition_handover_export(
  p_event bigint,p_review_token text,p_roster_token text,p_export_digest text
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
begin
  if coalesce(p_roster_token,'') !~ '^[a-f0-9]{64}$' or coalesce(p_export_digest,'') !~ '^[a-f0-9]{64}$' then
    raise exception 'Review the exact RankedIn roster export before confirming the handover.' using errcode='22023';
  end if;
  return private.confirm_admin_event_competition_handover(p_event,p_review_token,p_roster_token,p_export_digest);
end $$;

create function public.record_admin_competition_handover_export_clearance(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_checked_at timestamptz,
  p_review_token text,p_roster_token text,p_roster jsonb,p_export_digest text
) returns boolean language plpgsql volatile security definer set search_path='' as $$
begin
  if coalesce(p_export_digest,'') !~ '^[a-f0-9]{64}$' then
    raise exception 'Provide the exact digest of the reviewed RankedIn roster export.' using errcode='22023';
  end if;

  -- Reuse the session, source, roster token and freshness checks. The recorder
  -- takes the event advisory lock for the rest of this transaction.
  perform public.record_admin_competition_handover_roster_clearance(
    p_event,p_actor,p_session_id,p_expected_provider_id,p_checked_at,p_review_token,p_roster_token,p_roster
  );
  update private.event_competition_handover_clearances g set roster_export_digest=p_export_digest
  where g.event_id=p_event and g.actor_id=p_actor and g.session_id=p_session_id and g.provider_id=p_expected_provider_id
    and g.review_token=p_review_token and g.checked_at=p_checked_at and g.roster_token=p_roster_token;

  if found or exists (
    select from private.event_competition_handovers h where h.event_id=p_event and h.provider_id=p_expected_provider_id
      and h.handed_over_by=p_actor and h.review_token=p_review_token and h.roster_export_digest=p_export_digest
      and h.roster_export_token=private.admin_competition_handover_export_token(p_roster_token,p_export_digest)
  ) then
    return true;
  end if;
  raise exception 'The handover clearance changed. Review the handover again.' using errcode='40001';
end $$;

revoke all on function private.admin_competition_handover_export_token(text,text),
  private.confirm_admin_event_competition_handover(bigint,text,text,text),
  public.confirm_admin_event_competition_handover_export(bigint,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.confirm_admin_event_competition_handover_export(bigint,text,text,text) to authenticated;
revoke all on function public.record_admin_competition_handover_export_clearance(bigint,uuid,uuid,text,timestamptz,text,text,jsonb,text)
  from public,anon,authenticated,service_role;
grant execute on function public.record_admin_competition_handover_export_clearance(bigint,uuid,uuid,text,timestamptz,text,text,jsonb,text)
  to service_role;
notify pgrst,'reload schema';
