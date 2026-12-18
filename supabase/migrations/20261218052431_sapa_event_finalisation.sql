-- Reuse the exact sign-off evidence and the payment guards. Existing sign-offs
-- do not retroactively publish player histories.
set local lock_timeout = '3s';

alter table private.event_settlement_signoffs add column profile_published_at timestamptz;

create function private.stamp_sapa_profile_publication() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.profile_published_at := new.signed_at;
    return new;
end $$;
revoke all on function private.stamp_sapa_profile_publication() from public, anon, authenticated, service_role;
create trigger stamp_sapa_profile_publication before insert or update of evidence, signed_at
    on private.event_settlement_signoffs for each row execute function private.stamp_sapa_profile_publication();

-- Keep the original finance, imported tournament and evidence rules intact.
-- In particular, a missing category must not silently exclude a main draw
-- from both the ranking review and the payout guard.
alter function private.event_settlement_state(public.calendar) rename to event_settlement_base_state;
create function private.event_settlement_state(e public.calendar) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
    state jsonb := private.event_settlement_base_state(e);
    finished timestamptz;
    missing integer;
    publishable integer;
begin
    if state->>'sapa' <> 'true' or state->>'stage' <> 'Complete'
        or not private.tm_finish_public_tournament(e) then return state; end if;
    finished := private.tm_tournament_finished_at(e.id);
    if finished is null then return state; end if;
    state := state || jsonb_build_object('finished_at',finished);
    if state->>'hold' in ('results','finish') then return state; end if;

    select count(*) into missing from public.draws d
        join public.tournament_divisions v on v.id=d.division_id and v.event_id=e.id
        where d.event_id=e.id and d.draw_kind='main' and d.status='completed'
          and d.format in ('knockout','group_knockout','group_only')
          and v.is_active is distinct from false and v.cancelled_at is null
          and (v.ranking_tier_id is null or v.ranking_category is null);
    if missing>0 and state->>'signed_at' is null then
        return state || jsonb_build_object('hold','rankings','missing_setup',missing,'review_key',null);
    end if;
    if state->>'hold' is distinct from 'signoff' and state->>'signed_at' is null then return state; end if;
    select count(*) into publishable
      from private.tm_rankings_handoff_candidates(e.id,null,null,null) h
      join public.player_ranking_points a on a.event_id=e.id and a.division_id=h.division_id
      join private.native_sapa_main_public_players p on p.id=a.player_id
      where a.reversal_of is null and a.points>=0
        and a.config_snapshot->>'source'='native_draw' and a.config_snapshot->>'draw_id'=h.draw_id::text
        and not exists (select from public.player_ranking_points r where r.reversal_of=a.id);
    return state || jsonb_build_object('profile_awards',publishable);
end $$;
revoke all on function private.event_settlement_state(public.calendar) from public, anon, authenticated, service_role;

-- Read the existing award ledger by player ID. A stale sign-off, changed
-- result, withdrawn award or hidden profile immediately disappears on refresh.
-- No writes to preferred rankings, season totals or RankedIn snapshots.
create function private.sapa_profile_event_points(p_player_id bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
    with eligible as materialized (
        select distinct a.event_id from public.player_ranking_points a
        join private.native_sapa_main_public_players p on p.id=a.player_id
        join private.event_settlement_signoffs s on s.event_id=a.event_id
        where a.player_id=p_player_id and s.profile_published_at=s.signed_at
    ), reviewed as materialized (
        select c.id, c.event_name, c.start_date from eligible x join public.calendar c on c.id=x.event_id
        where private.tm_finish_public_tournament(c)
          and private.tm_tournament_finished_at(c.id) is not null
          and private.settlement_requires_sapa(c.sapa_status)
          and private.event_settlement_state(c)->>'signed_at' is not null
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'eventId',e.id::text,'eventName',e.event_name,'date',e.start_date,
        'divisionId',v.id::text,'division',v.name,'position',coalesce(a.config_snapshot->>'final_placement',a.config_snapshot#>>'{points_rule,round_label}',a.round_code),
        'points',a.points
    ) order by e.start_date desc,e.id desc,v.id,a.id),'[]'::jsonb)
    from reviewed e
    join lateral private.tm_rankings_handoff_candidates(e.id,null,null,null) h on true
    join public.tournament_divisions v on v.id=h.division_id and v.event_id=e.id
    join public.player_ranking_points a on a.event_id=e.id and a.division_id=v.id
    where a.player_id=p_player_id and a.reversal_of is null and a.points>=0
        and a.config_snapshot->>'source'='native_draw' and a.config_snapshot->>'draw_id'=h.draw_id::text
      and not exists (select from public.player_ranking_points r where r.reversal_of=a.id)
$$;
create function public.sapa_profile_event_points(p_player_id bigint) returns jsonb
language sql stable security invoker set search_path = ''
    return private.sapa_profile_event_points(p_player_id);
revoke all on function private.sapa_profile_event_points(bigint), public.sapa_profile_event_points(bigint)
    from public, anon, authenticated, service_role;
grant execute on function private.sapa_profile_event_points(bigint), public.sapa_profile_event_points(bigint)
    to anon, authenticated;

-- Keep 'cancelled' for registration and public visibility checks. Archive is
-- the management view of a cancelled event whose refunds are all complete.
-- NULL is the in-flight claim. Callbacks cannot close a partially issued batch.
create function private.check_event_refunds() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    total integer;
    blocked boolean;
    pending boolean;
begin
    select count(*),bool_or(f.status is null or f.status in ('failed','needs_attention')),
        bool_or(f.status in ('pending','processing'))
      into total,blocked,pending
      from public.payment_refunds f join public.event_registrations r on r.id=f.event_registration_id
      where r.event_id=new.id and f.reason in ('event_cancelled','division_cancelled');

    if blocked or exists (
        select from public.event_registrations r where r.event_id=new.id
        and (r.status is distinct from 'withdrawn' or (
            r.withdrawn_at>=new.cancelled_at and r.payment_status='paid' and not exists (
                select from public.payment_refunds f where f.event_registration_id=r.id
                and f.reason in ('event_cancelled','division_cancelled') and f.metadata->>'cover_type'='entry'
            )
        ))
    ) then
        new.cancellation_refund_status:='needs_attention';
    elsif pending then
        new.cancellation_refund_status:='processing';
    elsif total>0 then
        new.cancellation_refund_status:='complete';
    end if;
    return new;
end $$;
revoke all on function private.check_event_refunds() from public,anon,authenticated,service_role;
create trigger check_event_refunds before update of cancellation_refund_status on public.calendar
    for each row when (new.event_status='cancelled' and new.cancellation_refund_status is not null)
    execute function private.check_event_refunds();

create function private.refresh_event_refunds() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    target bigint;
begin
    select event_id into target from public.event_registrations where id=new.event_registration_id;
    -- Serialise concurrent callbacks, including one racing the final batch update.
    perform 1 from public.calendar where id=target and event_status='cancelled' for update;
    if found then
        update public.calendar set cancellation_refund_status=cancellation_refund_status
          where id=target and cancellation_refund_status is not null;
    end if;
    return new;
end $$;
revoke all on function private.refresh_event_refunds() from public,anon,authenticated,service_role;
create trigger refresh_event_refunds after update of status on public.payment_refunds
    for each row when (new.reason in ('event_cancelled','division_cancelled') and old.status is distinct from new.status)
    execute function private.refresh_event_refunds();

-- Attest to an external repayment only. This cannot initiate a transfer,
-- acknowledge a gateway refund or be used by a host to clear their own ledger.
create function private.confirm_manual_cancellation_refund(
    p_event_id bigint, p_refund_id uuid, p_amount numeric, p_reference text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    receipt public.payment_refunds;
    paid numeric;
begin
    if auth.uid() is null or private.permission_actor_active() is distinct from true
        or public.is_super_admin(auth.email()) is distinct from true then
        raise exception 'Only an active Super Admin can record a repayment.' using errcode='42501';
    end if;
    if coalesce(length(btrim(p_reference)),0) not between 3 and 100 then
        raise exception 'Provide a payment reference.';
    end if;
    select f.* into receipt from public.payment_refunds f
      join public.event_registrations r on r.id=f.event_registration_id
      join public.calendar e on e.id=r.event_id
      where f.id=p_refund_id and f.status='needs_attention' and e.id=p_event_id
        and f.amount=p_amount and f.amount>0 and f.currency='ZAR' and r.status='withdrawn'
        and f.paystack_refund_id is null and f.metadata @> '{"manual_cancellation":true}'
        and ((f.reason='event_cancelled' and e.event_status='cancelled')
          or (f.reason='division_cancelled' and exists (
            select from public.tournament_divisions d where d.event_id=e.id and d.cancelled_at is not null
              and (d.id=r.division_id or (r.division_id is null and d.name=r.division))
          )))
      for update of f,r;
    if not found then raise exception 'Refund details changed. Refresh the statement.'; end if;
    select p.amount into paid from public.payments p where p.id=receipt.payment_id and p.event_id=p_event_id
        and p.status='success' and lower(p.payment_method) in ('cash','manual','eft')
        and lower(p.payment_method)=receipt.metadata->>'method' for update;
    if paid is null or paid < (select sum(amount) from public.payment_refunds
        where payment_id=receipt.payment_id and status is distinct from 'failed') then
        raise exception 'Check the original payment before recording a refund.';
    end if;
    update public.payment_refunds set status='processed',processed_at=clock_timestamp(),
        metadata=metadata||jsonb_build_object('repayment_reference',btrim(p_reference),'confirmed_by',auth.uid())
        where id=receipt.id;
    update public.event_registrations set payment_status='refunded',refunded_at=clock_timestamp(),
        refund_amount=(select sum(amount) from public.payment_refunds where event_registration_id=receipt.event_registration_id
          and status='processed' and reason=receipt.reason)
        where id=receipt.event_registration_id and event_id=p_event_id
          and exists (select from public.payment_refunds where event_registration_id=receipt.event_registration_id
            and reason=receipt.reason and metadata->>'cover_type'='entry')
          and not exists (select from public.payment_refunds where event_registration_id=receipt.event_registration_id
            and reason=receipt.reason and status is distinct from 'processed');
    perform public._insert_event_activity(p_event_id,auth.email(),'SUPER_ADMIN','manual_cancellation_refund','FINANCE',
        'Recorded an external cancellation repayment.',jsonb_build_object('refund_id',receipt.id,'amount',receipt.amount));
    return jsonb_build_object('refund_id',receipt.id,'status','processed');
end $$;
create function public.confirm_manual_cancellation_refund(
    p_event_id bigint, p_refund_id uuid, p_amount numeric, p_reference text
) returns jsonb language sql security invoker set search_path = ''
    return private.confirm_manual_cancellation_refund(p_event_id,p_refund_id,p_amount,p_reference);
revoke all on function public.confirm_manual_cancellation_refund(bigint,uuid,numeric,text),
    private.confirm_manual_cancellation_refund(bigint,uuid,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.confirm_manual_cancellation_refund(bigint,uuid,numeric,text),
    private.confirm_manual_cancellation_refund(bigint,uuid,numeric,text) to authenticated;
