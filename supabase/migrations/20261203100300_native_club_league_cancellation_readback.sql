-- Keep the match archive on its own read path. Active schedule, signup,
-- score and broadcast readers continue using the active season endpoint.
create function public.get_public_cancelled_native_club_league(p_event bigint)
returns jsonb language sql stable security definer set search_path='' as $$
  select private.native_club_league_snapshot(p_event,l.published_revision,l.published_promote_count,released.rounds)
  from private.native_league_cancellations h
  join private.native_club_leagues l on l.event_id=h.event_id
  join public.calendar c on c.id=h.event_id
  cross join lateral (
    select jsonb_agg(r.value order by r.position) rounds
    from jsonb_array_elements(l.rounds) with ordinality r(value,position)
    where r.value->>'state'='completed' and (r.value->>'number')::integer<h.round_number
  ) released
  where h.event_id=p_event and h.league_kind='club' and c.event_status='cancelled'
    and l.published_revision>0 and released.rounds is not null
    and private.native_club_league_calendar_public(jsonb_populate_record(c,'{"event_status":"active"}'::jsonb))
$$;
revoke all on function public.get_public_cancelled_native_club_league(bigint) from public,anon,authenticated,service_role;
grant execute on function public.get_public_cancelled_native_club_league(bigint) to anon,authenticated;

create or replace function public.get_my_native_club_league_fee(p_event bigint) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor_player bigint:=private.native_team_league_registration_player(false);
  fee private.native_club_league_fees;
  event public.calendar;
  closed_round integer;
  refund_status text;
begin
  if actor_player is null then return null; end if;
  select c.* into event from public.calendar c where c.id=p_event;
  if event.id is null then return null; end if;

  if event.event_status='cancelled' then
    select h.round_number into closed_round from private.native_league_cancellations h
      where h.event_id=event.id and h.league_kind='club';
    if closed_round is null then return null; end if;
    select f.* into fee from private.native_club_league_fees f
      where f.event_id=event.id and f.round_number=closed_round and actor_player=any(f.participant_ids)
      order by (f.status<>'void') desc,f.issued_at desc,f.id limit 1;
    if fee.id is null then return null; end if;

    select case
      when r.status='processed' then 'refunded'
      when w.issue is not null or r.status in ('failed','needs_attention') then 'needs_review'
      when r.id is not null and w.attempted_at is not null then 'processing'
      when r.id is not null then 'queued'
      when fee.status='pending' and fee.checkout_started_at is not null then 'awaiting_payment'
      when fee.status in ('paid','review') then 'needs_review'
    end into refund_status
    from (select fee.id id) selected
    left join private.native_club_league_cancel_refunds w on w.fee_id=selected.id
      and w.event_id=fee.event_id and w.round_number=fee.round_number
    left join public.payment_refunds r on r.id=w.refund_id and r.payment_id=fee.payment_id
      and r.paystack_reference=fee.reference and r.reason='club_league_fee_cancelled';

    return private.native_club_fee_receipt(fee)||jsonb_strip_nulls(jsonb_build_object(
      'canPay',false,'cancelled',true,'refundStatus',refund_status,
      'reference',case when refund_status='awaiting_payment' and fee.payer_id=actor_player
        and fee.payer_actor_id=auth.uid() then fee.reference end));
  end if;

  if private.native_club_league_calendar_public(event) is distinct from true then return null; end if;
  select f.* into fee from private.native_club_league_fees f
    where f.event_id=event.id and actor_player=any(f.participant_ids)
    order by (f.status<>'void') desc,f.round_number desc,f.issued_at desc,f.id limit 1;
  if fee.id is null then return null; end if;
  return private.native_club_fee_receipt(fee)||jsonb_strip_nulls(jsonb_build_object(
    'canPay',fee.payer_id=actor_player and private.native_club_fee_request_valid(fee)
      and ((fee.status='due' and private.native_club_fee_route_active(event))
      or (fee.status='pending' and (fee.authorization_url is not null or fee.checkout_started_at is null)
        and fee.payer_actor_id=auth.uid() and private.native_club_fee_pinned_route_active(fee,event))),
    'reference',case when fee.status<>'void' and fee.payer_id=actor_player and fee.payer_actor_id=auth.uid() then fee.reference end));
end $$;

notify pgrst,'reload schema';
