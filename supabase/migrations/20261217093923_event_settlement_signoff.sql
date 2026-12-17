-- Completion, review and the payout ledger are independent. Keep the review
-- off the public calendar, including when a client can edit its own event.
set local lock_timeout = '3s';
create table private.event_settlement_signoffs (
    event_id bigint primary key references public.calendar(id) on delete cascade,
    evidence text not null,
    signed_by uuid not null,
    signed_at timestamptz not null default clock_timestamp()
);
alter table private.event_settlement_signoffs enable row level security;
revoke all on private.event_settlement_signoffs from public, anon, authenticated, service_role;

create function private.settlement_requires_sapa(tier text) returns boolean
language sql immutable set search_path = '' as $$
    select lower(btrim(coalesce(tier,''))) not in ('','none','fip event')
$$;

-- Called by the read RPC, the sign-off and both payout write paths.
-- A date alone is never evidence of a finished tournament.
create function private.event_settlement_state(e public.calendar) returns jsonb
language plpgsql stable set search_path = '' set timezone = 'UTC' as $$
declare
    today date := (statement_timestamp() at time zone 'Africa/Johannesburg')::date;
    last_day date := coalesce(e.end_date, e.start_date);
    sapa boolean := private.settlement_requires_sapa(e.sapa_status);
    completed timestamptz;
    finished timestamptz := private.tm_tournament_finished_at(e.id);
    stage text;
    hold text;
    draws integer := 0;
    outstanding integer := 0;
    matches integer := 0;
    incomplete boolean;
    review jsonb;
    results jsonb;
    imported_results jsonb;
    imported_pending boolean;
    provider_id text;
    awards jsonb;
    pending_points integer := 0;
    evidence_key text;
    signed timestamptz;
begin
    select completed_at into completed from public.event_management_completion where event_id=e.id;
    -- A housekeeping action on a future event cannot verify the final scores.
    if (completed at time zone 'Africa/Johannesburg')::date < last_day then completed := null; end if;
    stage := case
        when e.cancelled_at is not null or lower(btrim(e.event_status)) in ('cancelled','canceled','withdrawn') then 'Cancelled'
        when e.start_date is null or last_day < e.start_date then 'Check dates'
        when e.start_date > today then 'Upcoming'
        when last_day > today or (last_day = today and finished is null and completed is null) then 'Live'
        else 'Complete' end;

    if stage <> 'Complete' then
        -- Preserve the existing capped first request for unranked events.
        if sapa or stage not in ('Upcoming','Live') then hold := 'event'; end if;
    else
        select count(*), bool_or(d.status <> 'completed' or d.completed_at is null
            or not exists (select from public.draw_matches m where m.draw_id=d.id)
            or exists (select from public.draw_standings s where s.draw_id=d.id and s.requires_manual_resolution))
        into draws, incomplete from public.draws d where d.event_id=e.id and d.status <> 'archived';

        if draws > 0 then
            select count(*), count(*) filter (where m.status not in ('completed','walkover','retired','cancelled')
                or (m.status='completed' and case when d.format='americano' then not exists (
                    select from jsonb_array_elements(d.scoring_rules->'americano'->'fixtures') fixture
                    where fixture->>'id'=m.americano_fixture_key and jsonb_typeof(fixture->'score')='array'
                        and jsonb_array_length(fixture->'score')=2
                ) else m.result_summary is null
                    and not exists (select from public.draw_match_sets s where s.match_id=m.id) end))
            into matches, outstanding
            from public.draws d join public.draw_matches m on m.draw_id=d.id
            where d.event_id=e.id and d.status <> 'archived';

            if incomplete or outstanding>0 then
                hold := 'results';
            elsif private.tm_finish_public_tournament(e) then
                review := private.tm_tournament_finish_review(e,null);
                if finished is null or jsonb_array_length(review->'divisions')=0
                    or exists (select from jsonb_array_elements(review->'divisions') v
                        where v->'finalised' is distinct from 'true'::jsonb) then
                    hold := 'finish';
                end if;
            end if;
        else
            -- Published RankedIn draws need published results as well as
            -- explicit confirmation. An empty cache is not a score sheet.
            provider_id := coalesce(nullif(btrim(e.rankedin_id::text),''),
                substring(lower(e.rankedin_url) from '/(?:tournament|teamleague|clubleague|draws|results)/([0-9]+)'),
                substring(lower(e.rankedin_url) from '[?&]id=([0-9]+)'));
            -- Match the published-standings check in rankedinTournamentResults.
            select (r.has_draw or r.has_results) and (
                    r.has_results is not true
                    or (provider_id is not null and r.rankedin_id::text is distinct from provider_id)
                    or case when jsonb_typeof(to_jsonb(r.winners))='array' then
                        jsonb_array_length(to_jsonb(r.winners))=0 or exists (
                            select from jsonb_array_elements(to_jsonb(r.winners)) winner
                            where winner->>'resultSource' is distinct from 'rankedin-standings')
                        else true end
                ), jsonb_build_array(r.rankedin_id,r.has_results,r.winners)
            into imported_pending, imported_results
            from public.rankedin_results_cache r where r.event_id=e.id;
            if imported_pending then
                hold := 'rankedin';
            elsif completed is null and (sapa or (e.finance_managed and e.is_league is not true)) then
                hold := 'results';
            end if;
        end if;

        if hold is null and sapa then
            select count(*) into pending_points
            from private.tm_rankings_handoff_candidates(e.id,null,null,null) c
            where private.tm_rankings_handoff_state(c.event_id,c.division_id,c.draw_id) is distinct from 'recorded';
            if pending_points>0 then
                hold := 'rankings';
            else
                select jsonb_agg(jsonb_build_array(d.id,d.division_id,d.completed_at,d.updated_at,
                    public.tm_result_fingerprint(d.division_id),v.ranking_tier_id,v.ranking_category) order by d.id)
                into results from public.draws d join public.tournament_divisions v on v.id=d.division_id
                where d.event_id=e.id and d.status <> 'archived';
                select jsonb_agg(to_jsonb(p) order by p.id) into awards from public.player_ranking_points p where p.event_id=e.id;
                evidence_key := encode(sha256(convert_to(jsonb_build_array(e.id,e.organisation_id,e.event_name,
                    e.sapa_status,e.start_date,e.end_date,e.rankedin_id,e.rankedin_url,finished,completed,
                    results,imported_results,awards)::text,'UTF8')),'hex');
                select signed_at into signed from private.event_settlement_signoffs
                where event_id=e.id and evidence=evidence_key;
                if signed is null then hold := 'signoff'; end if;
            end if;
        end if;
    end if;
    return jsonb_build_object('event_id',e.id,'stage',stage,'sapa',sapa,'hold',hold,
        'days',case when stage='Complete' then today-last_day end,
        'draws',draws,'matches',matches,'outstanding',outstanding,'pending_points',pending_points,
        'review_key',evidence_key,'signed_at',signed);
end $$;

create function private.event_settlement_status(p_event_ids bigint[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    admin boolean := coalesce(public.is_super_admin(auth.email()),false);
    result jsonb := '[]';
    e public.calendar;
    state jsonb;
begin
    if auth.uid() is null or auth.email() is null or private.permission_actor_active() is distinct from true
        or p_event_ids is null or cardinality(p_event_ids) not between 1 and 25 then
        raise exception 'Settlement access denied.' using errcode='42501';
    end if;
    for e in select * from public.calendar where id=any(p_event_ids) loop
        if not admin and (e.organisation_id is null or public.is_organisation_admin(e.organisation_id) is distinct from true) then
            raise exception 'Settlement access denied.' using errcode='42501';
        end if;
        state := private.event_settlement_state(e);
        if not admin then state := state - 'review_key'; end if;
        result := result || jsonb_build_array(state);
    end loop;
    if jsonb_array_length(result) <> cardinality(p_event_ids) then
        raise exception 'Settlement records changed. Refresh and try again.';
    end if;
    return result;
end $$;

create function private.sign_off_event_settlement(p_event_id bigint, p_review_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    e public.calendar;
    state jsonb;
    signed timestamptz;
begin
    if auth.uid() is null or auth.email() is null or private.permission_actor_active() is distinct from true
        or public.is_super_admin(auth.email()) is distinct from true then
        raise exception 'Only an active Super Admin may sign off a SAPA event.' using errcode='42501';
    end if;
    select * into e from public.calendar where id=p_event_id for update;
    if not found then raise exception 'Event unavailable.'; end if;
    state := private.event_settlement_state(e);
    if state->>'hold' is distinct from 'signoff' or p_review_key is null
        or state->>'review_key' is distinct from p_review_key then
        raise exception 'The tournament review changed. Check the results and points again.' using errcode='40001';
    end if;
    insert into private.event_settlement_signoffs(event_id,evidence,signed_by)
    values (e.id,p_review_key,auth.uid())
    on conflict(event_id) do update set evidence=excluded.evidence,signed_by=excluded.signed_by,signed_at=excluded.signed_at
    returning signed_at into signed;
    perform public._insert_event_activity(e.id,auth.email(),'SUPER_ADMIN','sapa_settlement_signed_off','FINANCE',
        'Signed off tournament results and ranking points for organiser payment.',
        jsonb_build_object('signed_at',signed,'signed_by',auth.uid(),'evidence',p_review_key));
    return jsonb_build_object('event_id',e.id,'signed_at',signed);
end $$;

create function public.event_settlement_status(p_event_ids bigint[]) returns jsonb
language sql stable security invoker set search_path = '' as $$
    select private.event_settlement_status(p_event_ids)
$$;
create function public.sign_off_event_settlement(p_event_id bigint, p_review_key text) returns jsonb
language sql security invoker set search_path = '' as $$
    select private.sign_off_event_settlement(p_event_id,p_review_key)
$$;
revoke all on function private.event_settlement_status(bigint[]), public.event_settlement_status(bigint[]),
    private.sign_off_event_settlement(bigint,text), public.sign_off_event_settlement(bigint,text)
    from public, anon, authenticated, service_role;
grant execute on function private.event_settlement_status(bigint[]), public.event_settlement_status(bigint[]),
    private.sign_off_event_settlement(bigint,text), public.sign_off_event_settlement(bigint,text) to authenticated;

-- Re-read the actual event at request time and when an existing request is
-- marked paid. Cancellation must remain available even after a reopening.
create function private.require_event_settlement(e public.calendar) returns void
language plpgsql set search_path = '' as $$
declare
    state jsonb := private.event_settlement_state(e);
begin
    if state->>'hold' is not null then
        raise exception 'Organiser payment is on hold. Check event completion, results and SAPA sign-off in Event Manager.'
            using errcode='P0001';
    end if;
end $$;

create function private.check_requested_settlement() returns trigger
language plpgsql security definer set search_path = '' as $$
declare e public.calendar;
begin
    if new.status='cancelled' then return new; end if;
    select * into e from public.calendar where id=new.event_id for update;
    if not found or e.organisation_id is distinct from new.organisation_id then
        raise exception 'The event organisation changed. Review the payout request.';
    end if;
    perform private.require_event_settlement(e);
    return new;
end $$;
create trigger check_requested_settlement before insert or update of status on banking_private.payout_requests
for each row execute function private.check_requested_settlement();

create function private.check_recorded_settlement() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    previous jsonb := '[]';
    confirmation jsonb;
begin
    if tg_op='UPDATE' then
        previous := coalesce(old.organiser_interim_payments,'[]');
        confirmation := old.organiser_settlement_confirmation;
        if private.settlement_requires_sapa(old.sapa_status) and not private.settlement_requires_sapa(new.sapa_status)
            and (public.is_super_admin(auth.email()) is distinct from true or private.permission_actor_active() is distinct from true)
            and (old.finance_managed or old.start_date <= (now() at time zone 'Africa/Johannesburg')::date
                 or exists(select from public.payments where event_id=old.id)) then
            raise exception 'Only a Super Admin may remove this event’s SAPA payout review.' using errcode='42501';
        end if;
        if new.sapa_status is distinct from old.sapa_status and private.settlement_requires_sapa(new.sapa_status)
            and exists(select from private.event_paystack_routes where event_id=new.id) then
            raise exception 'Review automatic Paystack routing before assigning a SAPA tier.';
        end if;
    end if;
    if (new.organiser_settlement_confirmation is distinct from confirmation
        or coalesce(new.organiser_interim_payments,'[]') is distinct from previous)
        and (auth.uid() is null or private.permission_actor_active() is distinct from true
            or public.is_super_admin(auth.email()) is distinct from true) then
        raise exception 'Only a Super Admin may edit organiser payments.' using errcode='42501';
    end if;
    -- A removal may correct an old record. Compare multisets so duplicate
    -- records, replacements and changes of amount still require clearance.
    if (new.organiser_settlement_confirmation is not null and new.organiser_settlement_confirmation is distinct from confirmation)
        or (coalesce(new.organiser_interim_payments,'[]') is distinct from previous and exists(
            select value from jsonb_array_elements(new.organiser_interim_payments)
            except all select value from jsonb_array_elements(previous)
        )) then
        perform private.require_event_settlement(new);
    end if;
    return new;
end $$;
create trigger check_recorded_settlement before insert or update of
    organiser_interim_payments,organiser_settlement_confirmation,sapa_status on public.calendar
    for each row execute function private.check_recorded_settlement();

-- Direct subaccount splits pay the organiser during player checkout, before
-- a tournament can possibly be reviewed. Keep SAPA on platform collection.
create function private.check_sapa_split() returns trigger
language plpgsql security definer set search_path = '' as $$
declare tier text;
begin
    select sapa_status into tier from public.calendar where id=new.event_id for share;
    if private.settlement_requires_sapa(tier) then
        raise exception 'SAPA events must collect through 4M until Super Admin sign-off. Automatic splits are unavailable.';
    end if;
    return new;
end $$;
create trigger check_sapa_route before insert or update on private.event_paystack_routes
    for each row when (new.paused is false) execute function private.check_sapa_split();
create trigger check_sapa_split before insert on private.payment_paystack_splits
    for each row execute function private.check_sapa_split();

revoke all on function private.settlement_requires_sapa(text), private.event_settlement_state(public.calendar),
    private.require_event_settlement(public.calendar), private.check_requested_settlement(),
    private.check_recorded_settlement(), private.check_sapa_split() from public,anon,authenticated,service_role;

notify pgrst, 'reload schema';
