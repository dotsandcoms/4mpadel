-- Cancellation is a permanent lifecycle fact. The season and its recorded
-- fixtures, results, and prior-round signup and fee records remain in storage.
create table private.native_league_cancellations (
  event_id bigint primary key references public.calendar(id) on delete restrict,
  league_kind text not null check (league_kind in ('team','club')),
  round_number integer check (round_number>0),
  organisation_id uuid,
  cancelled_at timestamptz not null,
  cancelled_by text not null,
  reason text,
  actor_id uuid not null,
  actor_organisation uuid,
  review_token text not null,
  receipt jsonb not null,
  check ((league_kind='club')=(round_number is not null)),
  unique(event_id,round_number)
);
alter table private.native_league_cancellations enable row level security;
revoke all on private.native_league_cancellations from public,anon,authenticated,service_role;

-- Reuse the installed active-session check, including its exact session ID.
-- Lock the supplied organisation first, in the same order as fee routing.
create function private.native_league_cancellation_actor(
  p_event bigint,p_organisation uuid,p_lock boolean
) returns public.calendar language plpgsql security definer set search_path='' as $$
declare
  v_calendar public.calendar;
  v_email text:=nullif(lower(btrim(auth.email())),'');
  v_platform boolean;
begin
  if auth.uid() is null or v_email is null or private.permission_actor_active() is distinct from true then
    raise exception 'An active organiser session is required.' using errcode='42501';
  end if;
  if p_event is null or p_event<=0 then
    raise exception 'Choose an exact league event.' using errcode='22023';
  end if;

  v_platform:=coalesce(public.is_super_admin(v_email),false);
  if p_organisation is null then
    if not v_platform then
      raise exception 'Choose the organisation that hosts this league.' using errcode='42501';
    end if;
  else
    if p_lock then
      perform 1 from public.organisations where id=p_organisation and status='approved' for share;
    else
      perform 1 from public.organisations where id=p_organisation and status='approved';
    end if;
    if not found then
      raise exception 'The league must belong to an approved organisation.' using errcode='42501';
    end if;
    if not v_platform then
      if p_lock then
        perform 1 from public.organisation_members m where m.organisation_id=p_organisation
          and lower(btrim(m.user_email))=v_email and m.role in ('owner','admin') for share;
      else
        perform 1 from public.organisation_members m where m.organisation_id=p_organisation
          and lower(btrim(m.user_email))=v_email and m.role in ('owner','admin');
      end if;
      if not found then
        raise exception 'Current league organisation owner or administrator access is required.' using errcode='42501';
      end if;
    end if;
  end if;
  if p_lock then
    select c.* into v_calendar from public.calendar c where c.id=p_event for no key update;
  else
    select c.* into v_calendar from public.calendar c where c.id=p_event;
  end if;
  if p_organisation is not null and v_calendar.organisation_id is distinct from p_organisation then
    raise exception 'The event is outside the reviewed organisation.' using errcode='42501';
  end if;
  if v_calendar.id is null then
    raise exception 'League event not found.' using errcode='P0002';
  end if;
  return v_calendar;
end $$;

-- Covers changed identities and statuses even when the displayed totals
-- happen to be unchanged. Counts describe obligations, with no personal data.
create function private.native_league_cancellation_snapshot(p_calendar public.calendar,p_organisation uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_saved jsonb;
  v_team private.native_team_leagues;
  v_club private.native_club_leagues;
  v_latest jsonb;
  v_kind text;
  v_round integer;
  v_reason text;
  v_pending bigint:=0;
  v_approved bigint:=0;
  v_paid bigint:=0;
  v_started bigint:=0;
  v_legacy bigint:=0;
  v_requests jsonb;
  v_signup jsonb;
  v_fees jsonb;
  v_legacy_evidence jsonb;
  v_proposals jsonb;
  v_token text;
begin
  select receipt into v_saved from private.native_league_cancellations where event_id=p_calendar.id;
  if found then return v_saved; end if;

  select * into v_team from private.native_team_leagues where event_id=p_calendar.id;
  select * into v_club from private.native_club_leagues where event_id=p_calendar.id;
  if v_team.event_id is not null and v_club.event_id is not null then
    raise exception 'This event has conflicting native league formats. Review its records first.' using errcode='40001';
  elsif v_team.event_id is not null then
    v_kind:='team';
  elsif v_club.event_id is not null then
    v_kind:='club';
    v_latest:=v_club.rounds->-1;
    v_round:=jsonb_array_length(v_club.rounds);
  else
    raise exception 'This event has no native league season.' using errcode='P0002';
  end if;

  if p_calendar.cancelled_at is not null or p_calendar.event_status in ('cancelled','canceled','withdrawn') then
    v_reason:='This league was already cancelled outside this workflow.';
  elsif p_calendar.is_manual is distinct from true or p_calendar.is_league is distinct from true
    or p_calendar.is_weekly is true or p_calendar.is_quick_event is true then
    v_reason:='This Calendar event no longer has an eligible native league configuration.';
  elsif (v_kind='team' and v_team.state='completed') or p_calendar.event_status in ('finished','completed') then
    v_reason:='The league is complete. Its results and financial history are retained.';
  elsif v_kind='club' and v_latest->>'state'='completed' then
    v_reason:='The latest Club League round is complete. Its results and payments are retained.';
  elsif v_kind='club' and (v_latest->'number' is distinct from to_jsonb(v_round)
      or coalesce(v_latest->>'state','') not in ('draft','published')
      or private.native_club_league_calendar_eligible(p_calendar) is distinct from true) then
    v_reason:='Review the current Club League round and its Calendar link before cancelling.';
  end if;

  if v_reason is null then
    if v_kind='team' then
      select count(*) filter(where status='pending'),count(*) filter(where status='approved'),
        jsonb_agg(jsonb_build_array(id,revision,status) order by id)
      into v_pending,v_approved,v_requests from private.native_team_league_registration_requests
      where event_id=p_calendar.id and status in ('pending','approved');
      v_signup:=jsonb_build_array(v_team.signup_configured,v_team.signup_open);
    else
      select count(*) filter(where status in ('invited','pending')),count(*) filter(where status='approved'),
        jsonb_agg(jsonb_build_array(id,revision,status) order by id)
      into v_pending,v_approved,v_requests from private.native_club_signup_requests
      where event_id=p_calendar.id and round_number=v_round and status in ('invited','pending','approved');
      select jsonb_build_array(revision,is_open,entry_size) into v_signup from private.native_club_signup
      where event_id=p_calendar.id and round_number=v_round;
      select jsonb_agg(jsonb_build_array(fixture_id,revision,status) order by fixture_id) into v_proposals
      from private.native_club_time_proposals where event_id=p_calendar.id and round_number=v_round
        and status in ('pending','agreed');
      select count(*) filter(where p.status='success'),
        count(*) filter(where p.status is distinct from 'success' and (f.checkout_started_at is not null
          or (f.status='pending' and p.status is distinct from 'pending'))),
        jsonb_agg(jsonb_build_array(f.id,f.request_id,f.status,extract(epoch from f.checkout_started_at),
          f.amount_cents,f.is_test,f.payment_id,p.reference,p.status,p.amount) order by f.id)
      into v_paid,v_started,v_fees
      from private.native_club_league_fees f
      left join public.payments p on p.id=f.payment_id and p.event_id=f.event_id and p.reference=f.reference
      where f.event_id=p_calendar.id and f.round_number=v_round and f.status<>'void';
    end if;

    select count(*),jsonb_agg(jsonb_build_array(id,status,payment_status) order by id)
    into v_legacy,v_legacy_evidence from public.event_registrations
    where event_id=p_calendar.id and lower(coalesce(status,'')) not in ('withdrawn','cancelled','canceled');

    v_token:=encode(sha256(convert_to(jsonb_build_array('native-league-cancellation-v1',auth.uid(),p_organisation,
      p_calendar.id,p_calendar.event_name,p_calendar.organisation_id,p_calendar.event_status,
      p_calendar.start_date,p_calendar.end_date,p_calendar.allow_payments,p_calendar.paystack_subaccount_checkout,
      p_calendar.rankedin_id,p_calendar.rankedin_url,
      v_kind,v_round,v_team.revision,v_team.state,v_club.revision,v_club.published_revision,
      v_signup,v_requests,v_proposals,v_fees,v_legacy_evidence)::text,'UTF8')),'hex');
  end if;
  return jsonb_build_object('eventId',p_calendar.id::text,'eventName',coalesce(nullif(btrim(p_calendar.event_name),''),'League'),
    'kind',v_kind,'round',v_round,'state',case when v_reason is null then 'ready' else 'blocked' end,
    'reason',v_reason,'reviewToken',v_token,'cancelledAt',null,'pendingEntries',v_pending,
    'approvedEntries',v_approved,'paidFees',v_paid,'startedFees',v_started,'legacyEntries',v_legacy);
end $$;

create function public.review_native_league_cancellation(p_event bigint,p_organisation uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_calendar public.calendar;
begin
  v_calendar:=private.native_league_cancellation_actor(p_event,p_organisation,true);
  return private.native_league_cancellation_snapshot(v_calendar,p_organisation);
end $$;

create function public.confirm_native_league_cancellation(
  p_event bigint,p_review_token text,p_reason text default null,p_organisation uuid default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_calendar public.calendar;
  v_snapshot jsonb;
  v_saved private.native_league_cancellations;
  v_reason text:=nullif(btrim(p_reason),'');
  v_kind text;
  v_round integer;
  v_now timestamptz;
  v_fee record;
begin
  if p_review_token is null or p_review_token!~'^[0-9a-f]{64}$' or char_length(v_reason)>500 then
    raise exception 'Review the league cancellation and enter a reason of up to 500 characters.' using errcode='22023';
  end if;
  v_calendar:=private.native_league_cancellation_actor(p_event,p_organisation,true);
  select * into v_saved from private.native_league_cancellations where event_id=p_event;
  if found then
    if v_saved.actor_id=auth.uid() and v_saved.actor_organisation is not distinct from p_organisation
      and v_saved.review_token=p_review_token and v_saved.reason is not distinct from v_reason then
      return v_saved.receipt;
    end if;
    raise exception 'This league is already cancelled. Review its saved outcome.' using errcode='40001';
  end if;

  v_snapshot:=private.native_league_cancellation_snapshot(v_calendar,p_organisation);
  if v_snapshot->>'state'<>'ready' or v_snapshot->>'reviewToken' is distinct from p_review_token then
    raise exception 'The league or its payment evidence changed. Review it again before cancelling.' using errcode='40001';
  end if;
  v_kind:=v_snapshot->>'kind';
  v_round:=(v_snapshot->>'round')::integer;
  v_now:=clock_timestamp();

  update public.calendar set event_status='cancelled',cancelled_at=v_now,cancelled_by=lower(btrim(auth.email())),
    cancellation_reason=v_reason,cancellation_refund_status=case
      when (v_snapshot->>'legacyEntries')::bigint>0 then 'needs_attention'
      when (v_snapshot->>'paidFees')::bigint>0 or (v_snapshot->>'startedFees')::bigint>0 then 'processing'
      else 'complete' end, featured_event=false,featured_result=false,is_spotlight=false,allow_payments=false
    where id=p_event;
  delete from public.player_schedule_events where event_id=p_event;

  if v_kind='team' then
    update private.native_team_leagues set signup_open=false,revision=revision+1 where event_id=p_event and signup_open;
    update private.native_team_league_registration_requests set status='withdrawn',revision=revision+1
      where event_id=p_event and status in ('pending','approved');
  else
    update private.native_club_signup set is_open=false,revision=revision+1
      where event_id=p_event and round_number=v_round and is_open;
    update private.native_club_signup_requests set status='withdrawn',revision=revision+1,updated_at=v_now
      where event_id=p_event and round_number=v_round and status in ('invited','pending','approved');
    update private.native_club_time_proposals set status='closed',revision=revision+1
      where event_id=p_event and round_number=v_round and status in ('pending','agreed');

    -- This matches the installed void transition, which preserves the ledger
    -- and only permits a pending payment with no checkout attempt to cancel.
    for v_fee in
      select f.id,f.payment_id,f.reference from private.native_club_league_fees f
      where f.event_id=p_event and f.round_number=v_round and f.checkout_started_at is null
        and (f.status='due' or (f.status='pending' and exists(
          select 1 from public.payments p where p.id=f.payment_id and p.event_id=p_event
            and p.reference=f.reference and p.status='pending')))
      order by f.id for update
    loop
      update private.native_club_league_fees set status='void' where id=v_fee.id;
      if v_fee.payment_id is not null then
        update public.payments set status='cancelled' where id=v_fee.payment_id and event_id=p_event
          and reference=v_fee.reference and status='pending';
        if not found then
          raise exception 'A saved checkout changed. Review the cancellation again.' using errcode='40001';
        end if;
      end if;
    end loop;
  end if;

  v_snapshot:=v_snapshot||jsonb_build_object('state','cancelled','reason',v_reason,'reviewToken',null,
    'cancelledAt',to_char(v_now at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  insert into private.native_league_cancellations(event_id,league_kind,round_number,organisation_id,
    cancelled_at,cancelled_by,reason,actor_id,actor_organisation,review_token,receipt)
  values(p_event,v_kind,v_round,v_calendar.organisation_id,v_now,lower(btrim(auth.email())),v_reason,
    auth.uid(),p_organisation,p_review_token,v_snapshot);
  return v_snapshot;
end $$;

-- A stale editor cannot reopen the league or move its audit information.
-- New private calendars and updates to other event settings still work.
create function private.guard_native_league_cancellation_calendar()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if row(new.event_status,new.allow_payments,new.cancelled_at,new.cancelled_by,new.cancellation_reason)
    is distinct from row(old.event_status,old.allow_payments,old.cancelled_at,old.cancelled_by,old.cancellation_reason)
    and exists(select 1 from private.native_league_cancellations where event_id=old.id) then
    raise exception 'This native league is cancelled and cannot be reopened.' using errcode='23514';
  end if;
  return new;
end $$;
create trigger guard_native_league_cancellation_calendar
before update of event_status,allow_payments,cancelled_at,cancelled_by,cancellation_reason on public.calendar
for each row execute function private.guard_native_league_cancellation_calendar();

create function private.guard_native_league_cancellation_schedule()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if new.event_id is not distinct from old.event_id then return new; end if;
    perform 1 from public.calendar where id=new.event_id for share nowait;
  else
    perform 1 from public.calendar where id=new.event_id for share;
  end if;
  if exists(select 1 from private.native_league_cancellations where event_id=new.event_id) then
    raise exception 'This native league is cancelled and cannot be added to a schedule.' using errcode='23514';
  end if;
  return new;
end $$;
create trigger guard_native_league_cancellation_schedule
before insert or update of event_id on public.player_schedule_events
for each row execute function private.guard_native_league_cancellation_schedule();

revoke all on function private.native_league_cancellation_actor(bigint,uuid,boolean),
  private.native_league_cancellation_snapshot(public.calendar,uuid),
  private.guard_native_league_cancellation_calendar(),private.guard_native_league_cancellation_schedule()
  from public,anon,authenticated,service_role;
revoke all on function public.review_native_league_cancellation(bigint,uuid),
  public.confirm_native_league_cancellation(bigint,text,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.review_native_league_cancellation(bigint,uuid),
  public.confirm_native_league_cancellation(bigint,text,text,uuid) to authenticated;
notify pgrst,'reload schema';
