-- Only the server's live provider check may clear an exact, short-lived review.
create table private.event_competition_handover_clearances (
  event_id bigint not null check (event_id>0),
  actor_id uuid not null,
  session_id uuid not null,
  provider_id text not null check (provider_id ~ '^[1-9][0-9]{0,18}$'),
  review_token text not null check (review_token ~ '^[a-f0-9]{64}$'),
  checked_at timestamptz not null,
  primary key (event_id,actor_id,session_id)
);
alter table private.event_competition_handover_clearances enable row level security;
revoke all on table private.event_competition_handover_clearances from public,anon,authenticated,service_role;

create function public.record_admin_competition_handover_clearance(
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
    set provider_id=excluded.provider_id,review_token=excluded.review_token,checked_at=excluded.checked_at;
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
end $$;

revoke all on function public.record_admin_competition_handover_clearance(bigint,uuid,uuid,text,text,timestamptz),
  public.confirm_admin_event_competition_handover(bigint,text) from public,anon,authenticated,service_role;
grant execute on function public.record_admin_competition_handover_clearance(bigint,uuid,uuid,text,text,timestamptz) to service_role;
grant execute on function public.confirm_admin_event_competition_handover(bigint,text) to authenticated;
notify pgrst,'reload schema';
