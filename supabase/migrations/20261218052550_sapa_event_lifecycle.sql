set local lock_timeout = '3s';
-- Only new 4M tournaments and tier changes enter the new workflow. Existing
-- draws, imports and published events retain their original approvals.
alter table public.calendar
    add column sapa_review_key uuid,
    add column sapa_rules_status text check (sapa_rules_status in ('draft','pending','accepted','declined')),
    add column sapa_entries_reviewed_at timestamptz;

create table private.sapa_event_decisions (
    review_key uuid primary key,
    event_id bigint not null,
    actor uuid not null,
    action text not null check (action in ('accept','decline','proceed')),
    recorded_at timestamptz not null default clock_timestamp(),
    transaction_id bigint not null default txid_current(),
    rules text,
    reason text
);
alter table private.sapa_event_decisions enable row level security;
revoke all on private.sapa_event_decisions from public, anon, authenticated, service_role;

create function private.sapa_licence(tier text) returns boolean
language sql immutable set search_path='' as $$
    select case lower(btrim(tier))
        when 'bronze' then false when 'silver' then false
        when 'gold' then true when 'super gold' then true when 'major' then true
    end
$$;

create or replace function public.enforce_event_sanctioning()
returns trigger
language plpgsql security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
    automatic boolean := lower(btrim(coalesce(new.sapa_status, ''))) in ('', 'none') or (lower(btrim(new.sapa_status)) in ('bronze','silver') and (new.is_manual is not true or new.is_league is true or new.is_weekly is true));
    same_tier boolean := false;
begin
    if new.organisation_id is null or public.is_super_admin() then
        return new;
    end if;

    if tg_op = 'UPDATE' then
        same_tier := old.organisation_id = new.organisation_id
            and lower(btrim(old.sapa_status)) is not distinct from lower(btrim(new.sapa_status));
        -- Preserve the existing host editor's legacy amendment clean-up.
        if not public.is_4m_admin() then
            new.pending_changes := null;
            new.pending_changes_status := null;
            new.pending_changes_notes := null;
            new.pending_changes_submitted_at := null;
        end if;
    end if;

    if same_tier and old.sanction_status = 'rejected' and new.sanction_status is distinct from 'pending' then
        new.sanction_status := 'rejected';
        new.rejection_notes := old.rejection_notes;
    elsif same_tier and old.sanction_status = 'approved' then
        -- An ordinary edit does not undo a prior 4M decision.
        new.sanction_status := 'approved';
    elsif same_tier and old.sanction_status in ('pending', 'rejected') then
        new.sanction_status := 'pending';
    elsif automatic then
        new.sanction_status := 'approved';
    elsif new.sanction_status = 'draft' or (same_tier and old.sanction_status = 'draft'
          and new.sanction_status is distinct from 'pending') then
        new.sanction_status := 'draft';
    else
        new.sanction_status := 'pending';
    end if;

    if new.sanction_status <> 'approved' then
        new.is_visible := false;
    end if;
    if new.sanction_status <> 'rejected' and new.federation_sanction_status is distinct from 'rejected' then
        new.rejection_notes := null;
    end if;
    return new;
end;
$$;
revoke all on function public.enforce_event_sanctioning() from public, anon, authenticated;

-- Runs after the original sanction trigger. A private decision in this
-- transaction is the only way to accept terms or confirm the entry review.
create function private.guard_sapa_event() returns trigger
language plpgsql security definer set search_path='' as $$
declare
    elevated boolean := coalesce(public.is_super_admin(auth.email()) and private.permission_actor_active(),false);
    required boolean := private.sapa_licence(new.sapa_status);
    changed boolean := tg_op='INSERT' or old.sapa_status is distinct from new.sapa_status
        or old.is_manual is distinct from new.is_manual or old.is_league is true and new.is_league is not true
        or old.is_weekly is true and new.is_weekly is not true;
    terms_changed boolean := changed or (old.organisation_id,old.rules_regs,old.start_date,old.end_date)
        is distinct from (new.organisation_id,new.rules_regs,new.start_date,new.end_date);
    sent boolean := new.sapa_rules_status='pending';
    decision private.sapa_event_decisions;
begin
    new.sapa_review_key := old.sapa_review_key;
    new.sapa_rules_status := old.sapa_rules_status;
    new.sapa_entries_reviewed_at := old.sapa_entries_reviewed_at;
    if old.sapa_review_key is not null and not elevated and
        (changed or old.organisation_id is distinct from new.organisation_id
         or new.is_manual is not true or new.is_weekly is true or new.is_league is true) then
        raise exception 'Only SAPA can reassign this tournament or change its tier.';
    end if;
    if required is null or new.is_manual is not true or new.is_weekly is true or new.is_league is true then
        new.sapa_review_key := null;
        new.sapa_rules_status := null;
        new.sapa_entries_reviewed_at := null;
        return new;
    end if;
    if not changed and old.sapa_review_key is null then return new; end if;
    if required and terms_changed and not elevated then
        raise exception 'SAPA creates Gold, Super Gold and Major events and sets their rules and dates.';
    end if;
    new.license_required_default := required;
    if new.event_status='cancelled' or new.cancelled_at is not null then
        new.is_visible := false;
        new.sapa_review_key := coalesce(old.sapa_review_key,gen_random_uuid());
        return new;
    end if;
    if old.cancelled_at is not null or old.event_status='cancelled' then raise exception 'This tournament was cancelled.'; end if;
    if (terms_changed or sent) and not exists (
        select from public.organisations o where o.id=new.organisation_id and o.status='approved'
    ) then raise exception 'Select an approved host organisation for this SAPA event.'; end if;
    select * into decision from private.sapa_event_decisions
      where review_key=old.sapa_review_key and event_id=new.id and actor=auth.uid() and transaction_id=txid_current();
    if new.registration_closes_at is null and (new.is_visible or sent or new.sanction_status='pending') then
        raise exception 'Set a registration closing date for this SAPA event.';
    end if;
    if terms_changed or new.registration_closes_at is distinct from old.registration_closes_at then
        new.sapa_entries_reviewed_at := null;
        new.sapa_review_key := gen_random_uuid();
    end if;
    if required then
        if decision.action in ('accept','decline') then
            new.sapa_rules_status := case decision.action when 'accept' then 'accepted' else 'declined' end;
            new.sanction_status := case decision.action when 'accept' then 'approved' else 'rejected' end;
            new.rejection_notes := decision.reason;
            new.is_visible := decision.action='accept';
            new.sapa_review_key := gen_random_uuid();
        elsif terms_changed or (elevated and sent and old.sapa_rules_status in ('declined','draft')) then
            new.sapa_rules_status := case when sent or new.is_visible then 'pending' else 'draft' end;
            new.sapa_review_key := gen_random_uuid();
            new.rejection_notes := null;
        end if;
        if new.sapa_rules_status='pending' and nullif(btrim(regexp_replace(coalesce(new.rules_regs,''),'<[^>]*>','','g')),'') is null then
            raise exception 'Enter the tournament rules before sending them to the organiser.';
        end if;
        if new.sapa_rules_status <> 'accepted' then
            new.sanction_status := case when new.sapa_rules_status='declined' then 'rejected' else 'draft' end;
            new.is_visible := false;
        end if;
    else
        new.sapa_rules_status := null;
        if not elevated and (terms_changed or old.sanction_status is distinct from 'approved') then
            if old.sanction_status='rejected' and new.sanction_status='rejected' then
                new.rejection_notes := old.rejection_notes;
            else
                new.sanction_status := case when new.sanction_status='draft' then 'draft' else 'pending' end;
            end if;
            new.is_visible := false;
        end if;
    end if;
    if decision.action='proceed' then
        new.sapa_entries_reviewed_at := decision.recorded_at;
        new.sapa_review_key := gen_random_uuid();
    end if;
    -- Invalidate any approval screen opened before an edit or resubmission.
    if not required and (new.sanction_status, new.federation_sanction_status, new.event_name, new.venue, new.entry_fee)
        is distinct from (old.sanction_status, old.federation_sanction_status, old.event_name, old.venue, old.entry_fee) then
        new.sapa_review_key := gen_random_uuid();
    end if;
    if new.sanction_status is distinct from 'approved' then new.is_visible := false; end if;
    return new;
end $$;
create trigger zz_guard_sapa_event before insert or update on public.calendar
    for each row execute function private.guard_sapa_event();

create function private.decide_sapa_event(p_event_id bigint, p_review_key uuid, p_action text, p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
    e public.calendar;
    host boolean;
    reason text := nullif(btrim(p_reason),'');
begin
    if auth.uid() is null or auth.email() is null or private.permission_actor_active() is distinct from true then
        raise exception 'Sign in again.' using errcode='42501';
    end if;
    select * into e from public.calendar where id=p_event_id for update;
    host := exists (
        select from public.organisation_members m join public.organisations o on o.id=m.organisation_id
        where o.id=e.organisation_id and o.status='approved' and m.role in ('admin','owner')
          and lower(m.user_email)=lower(auth.email())
    );
    if not host and not (p_action='proceed' and coalesce(public.is_super_admin(auth.email()),false)) then
        raise exception 'Only the host organisation may respond to its rules.' using errcode='42501';
    end if;
    if e.id is null or e.sapa_review_key is null or e.sapa_review_key is distinct from p_review_key
        or e.cancelled_at is not null or e.event_status='cancelled' then
        raise exception 'The event changed. Refresh before deciding.';
    end if;
    if p_action in ('accept','decline') then
        if e.sapa_rules_status is distinct from 'pending' or (p_action='decline' and reason is null)
            or length(reason)>2000 then raise exception 'Check the rules and your response.'; end if;
    elsif p_action='proceed' then
        if e.sanction_status is distinct from 'approved' or e.sapa_entries_reviewed_at is not null
            or e.registration_closes_at is null or e.registration_closes_at>now()
            or not exists (select from public.event_registrations r where r.event_id=e.id and r.status='registered') then
            raise exception 'Review registered entries after registration closes.';
        end if;
    else raise exception 'Unknown review action.'; end if;
    insert into private.sapa_event_decisions(review_key,event_id,actor,action,rules,reason)
        values(p_review_key,e.id,auth.uid(),p_action,e.rules_regs,case when p_action='decline' then reason end);
    update public.calendar set sapa_review_key=gen_random_uuid() where id=e.id returning * into e;
    if e.sapa_review_key is not distinct from p_review_key then raise exception 'The review could not be saved.'; end if;
    return jsonb_build_object('event_id',e.id,'action',p_action,'status',e.sapa_rules_status,'reviewed_at',e.sapa_entries_reviewed_at);
end $$;
create function public.decide_sapa_event(p_event_id bigint,p_review_key uuid,p_action text,p_reason text default null)
returns jsonb language sql security invoker set search_path='' as $$
    select private.decide_sapa_event(p_event_id,p_review_key,p_action,p_reason)
$$;
revoke all on function private.decide_sapa_event(bigint,uuid,text,text), public.decide_sapa_event(bigint,uuid,text,text)
    from public,anon,authenticated,service_role;
grant execute on function private.decide_sapa_event(bigint,uuid,text,text), public.decide_sapa_event(bigint,uuid,text,text) to authenticated;

-- Checkout and draw preparation both consume the division licence flag.
create function private.sapa_division_policy() returns trigger
language plpgsql security definer set search_path='' as $$
declare
    requirement boolean;
begin
    select private.sapa_licence(sapa_status) into requirement from public.calendar
        where id=new.event_id and sapa_review_key is not null for share;
    if requirement is not null then new.license_required := requirement; end if;
    return new;
end $$;
create trigger sapa_division_policy before insert or update of event_id,license_required on public.tournament_divisions
    for each row execute function private.sapa_division_policy();
create function private.sync_sapa_divisions() returns trigger
language plpgsql security definer set search_path='' as $$
begin
    if new.sapa_review_key is not null and (old.sapa_review_key is null or new.sapa_status is distinct from old.sapa_status) then
        update public.tournament_divisions set license_required=new.license_required_default
            where event_id=new.id and license_required is distinct from new.license_required_default;
    end if;
    return new;
end $$;
create trigger sync_sapa_divisions after update of sapa_status,is_manual,is_league,is_weekly on public.calendar
    for each row execute function private.sync_sapa_divisions();

-- Draft planning stays private. Public release requires the close review.
create function private.check_sapa_draw_release() returns trigger
language plpgsql security definer set search_path='' as $$
begin
    if new.status='published' and exists (select from public.calendar c where c.id=new.event_id
        and c.sapa_review_key is not null and (c.sapa_entries_reviewed_at is null
        or c.sanction_status is distinct from 'approved' or c.event_status='cancelled' or c.cancelled_at is not null) for share) then
        raise exception 'Confirm entries in Event Manager before publishing the SAPA draw.';
    end if;
    return new;
end $$;
create trigger check_sapa_draw_release before insert or update of status,event_id on public.draws
    for each row execute function private.check_sapa_draw_release();
revoke all on function private.sapa_licence(text), private.guard_sapa_event(), private.sapa_division_policy(),
    private.sync_sapa_divisions(), private.check_sapa_draw_release() from public, anon, authenticated, service_role;

-- Apply the same hold to the status RPC, sign-off, payout requests and payment recording.
-- Keep the existing results and ranking evidence checks intact.
alter function private.event_settlement_state(public.calendar) rename to event_settlement_evidence;
create function private.event_settlement_state(e public.calendar) returns jsonb
language plpgsql stable set search_path='' as $$
declare
    state jsonb := private.event_settlement_evidence(e);
begin
    if e.sapa_review_key is not null and (e.sanction_status is distinct from 'approved'
        or e.event_status='cancelled' or e.cancelled_at is not null or e.sapa_entries_reviewed_at is null) then
        return state || jsonb_build_object('hold','event','signed_at',null,'review_key',null);
    end if;
    return state;
end $$;
revoke all on function private.event_settlement_state(public.calendar), private.event_settlement_evidence(public.calendar)
    from public,anon,authenticated,service_role;
