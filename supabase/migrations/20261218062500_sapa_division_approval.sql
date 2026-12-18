-- Keep published tournaments and their existing points untouched. Hosts submit
-- a proposed category. The ranking fields remain protected by the original trigger.
set local lock_timeout = '3s';

alter table public.calendar add column sapa_sanction_key uuid;
alter table public.tournament_divisions add column requested_ranking_category smallint
    check (requested_ranking_category between 1 and 3);

create table private.sapa_sanction_decisions (
    request_key uuid primary key,
    event_id bigint not null,
    federation_id uuid not null,
    reviewer uuid not null,
    approved boolean not null,
    requested jsonb not null,
    categories jsonb not null,
    reason text,
    recorded_at timestamptz not null default clock_timestamp(),
    transaction_id bigint not null default txid_current()
);
alter table private.sapa_sanction_decisions enable row level security;
revoke all on table private.sapa_sanction_decisions from public, anon, authenticated, service_role;

create function private.full_sapa_tournament(e public.calendar) returns boolean
language sql immutable set search_path = '' as $$
    select e.is_manual is true and e.is_weekly is not true
        and e.is_quick_event is not true and e.is_league is not true
$$;

create function private.requires_tour_licence(e public.calendar) returns boolean
language sql immutable set search_path = '' as $$
    select private.full_sapa_tournament(e) and (e.is_sapa_pro_tour is true
        or lower(trim(coalesce(e.sapa_status,''))) in ('gold','super gold','s gold','major'))
$$;

-- Runs last, after the general organisation and federation guards. A client
-- cannot furnish its own review key or set either approval field to publish.
create function private.guard_sapa_submission() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    same_tier boolean := tg_op = 'UPDATE' and private.full_sapa_tournament(old)
        and lower(trim(old.sapa_status)) = lower(trim(new.sapa_status));
    decision private.sapa_sanction_decisions;
    submitting boolean := new.federation_sanction_status = 'pending';
begin
    new.sapa_sanction_key := null;
    if private.requires_tour_licence(new) then new.license_required_default := true; end if;
    if not private.full_sapa_tournament(new)
        or lower(trim(coalesce(new.sapa_status,''))) not in ('bronze','silver') then return new; end if;

    -- Legacy approvals do not acquire a new workflow on an unrelated save.
    if same_tier and old.sapa_sanction_key is null and old.sanction_status = 'approved'
        and old.federation_id is not distinct from new.federation_id
        and old.organisation_id is not distinct from new.organisation_id
        and (old.is_visible or old.federation_sanction_status='approved') then
        if old.federation_sanction_status is not distinct from new.federation_sanction_status then
            return new;
        end if;
        -- A decision outstanding at rollout must not turn an already published
        -- event back into a draft. No new listing can use this path.
        if old.is_visible and old.federation_sanction_status='pending'
            and new.federation_sanction_status in ('approved','rejected') then
            if auth.uid() is null or private.permission_actor_active() is not true
               or not (coalesce(public.is_super_admin(),false) or exists (
                   select from public.federation_members m where m.federation_id=old.federation_id
                     and lower(m.user_email)=lower(auth.email()) and m.role in ('admin','owner')
               )) then raise exception 'SAPA reviewer access required.' using errcode='42501'; end if;
            return new;
        end if;
    end if;

    new.sapa_sanction_key := gen_random_uuid();
    if new.cancelled_at is not null or new.event_status='cancelled' then
        new.is_visible := false;
        return new;
    end if;
    if same_tier and old.sapa_sanction_key is not null then
        select * into decision from private.sapa_sanction_decisions
          where request_key=old.sapa_sanction_key and event_id=old.id and reviewer=auth.uid()
            and federation_id=new.federation_id and transaction_id=txid_current();
        if found then
            new.sanction_status := case when decision.approved then 'approved' else 'rejected' end;
            new.federation_sanction_status := new.sanction_status;
            new.rejection_notes := decision.reason;
            new.is_visible := decision.approved;
            return new;
        end if;
        if old.sanction_status='approved' and old.federation_sanction_status='approved'
            and new.federation_sanction_status='approved' and new.sanction_status='approved'
            and (new.organisation_id,new.federation_id,new.sanction_requested)
                is not distinct from (old.organisation_id,old.federation_id,old.sanction_requested) then
            new.sapa_sanction_key := old.sapa_sanction_key;
            return new;
        end if;
    end if;

    new.is_visible := false;
    new.sanction_requested := true;
    -- An edit to approved dates or terms can be returned to review by
    -- the existing lifecycle guard. Keep the two queues in sync.
    if submitting or (same_tier and old.sapa_sanction_key is not null
        and old.sanction_status='approved' and new.sanction_status='pending'
        and new.federation_sanction_status='approved') then
        if not exists (select from public.federations f where f.id=new.federation_id and lower(f.slug)='sapa') then
            raise exception 'Select SAPA for this tournament.';
        end if;
        if not exists (select from public.tournament_divisions d where d.event_id=new.id
            and d.is_active is not false and d.cancelled_at is null)
          or exists (select from public.tournament_divisions d where d.event_id=new.id
            and d.is_active is not false and d.cancelled_at is null and d.requested_ranking_category is null) then
            raise exception 'Choose a SAPA category for every active division before submitting.';
        end if;
        new.sanction_status := 'pending';
        new.federation_sanction_status := 'pending';
        new.rejection_notes := null;
    elsif same_tier and old.federation_sanction_status='rejected' and new.federation_sanction_status='rejected' then
        new.sanction_status := 'rejected';
        new.rejection_notes := old.rejection_notes;
    else
        new.sanction_status := 'draft';
        new.federation_sanction_status := 'not_requested';
    end if;
    return new;
end $$;

create trigger zzz_sapa_submission before insert or update on public.calendar
    for each row execute function private.guard_sapa_submission();

-- Both installed checkout clients and tournament preparation consume the
-- persisted division switch. Cover new rows, bulk updates and tour designation.
create function private.guard_sapa_division() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    e public.calendar;
    decision private.sapa_sanction_decisions;
begin
    if tg_op='UPDATE' and old.event_id is distinct from new.event_id and
        old.requested_ranking_category is not null then
        raise exception 'A ranked division cannot be transferred to another tournament.';
    end if;
    select * into e from public.calendar where id=new.event_id for share;
    if private.requires_tour_licence(e) then new.license_required := true; end if;
    if e.sapa_sanction_key is null then
        new.requested_ranking_category := null;
        return new;
    end if;

    -- Only an authenticated decision in this transaction can translate
    -- proposed categories into official tags. Ordinary writes never do this.
    select * into decision from private.sapa_sanction_decisions
        where request_key=e.sapa_sanction_key and approved and event_id=e.id
          and transaction_id=txid_current() and reviewer=auth.uid();
    if found and decision.categories ? new.id::text then
        select id into strict new.ranking_tier_id from public.ranking_tiers
            where code=lower(trim(e.sapa_status)) and is_active;
        new.ranking_category := (decision.categories->>new.id::text)::smallint;
        new.requested_ranking_category := new.ranking_category;
    end if;
    return new;
end $$;
create trigger zzz_sapa_division before insert or update on public.tournament_divisions
    for each row execute function private.guard_sapa_division();

create function private.refresh_sapa_categories() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    target bigint := case when tg_op='DELETE' then old.event_id else new.event_id end;
    e public.calendar;
begin
    if tg_op='UPDATE' and (old.event_id,old.name,old.entry_fee,old.requested_ranking_category,old.is_active,old.cancelled_at)
            is not distinct from (new.event_id,new.name,new.entry_fee,new.requested_ranking_category,new.is_active,new.cancelled_at)
        then return null; end if;
    select * into e from public.calendar where id=target and sapa_sanction_key is not null for update;
    if not found or e.cancelled_at is not null or e.event_status='cancelled' or exists (
        select from private.sapa_sanction_decisions where request_key=e.sapa_sanction_key
            and transaction_id=txid_current() and reviewer=auth.uid()
    ) then return null; end if;
    -- An ordinary withdrawal or fee edit does not revoke a completed review.
    if e.sanction_status='approved' and (tg_op='DELETE' or new.is_active is false or new.cancelled_at is not null
        or (tg_op='UPDATE' and old.is_active is not false and old.cancelled_at is null
            and new.requested_ranking_category is not distinct from old.requested_ranking_category)) then return null; end if;
    if e.sanction_status='approved' then
        raise exception 'Resubmit the division categories for SAPA review before changing them.';
    end if;
    if e.sanction_status='pending' then
        update public.calendar set sapa_sanction_key=gen_random_uuid() where id=e.id;
    end if;
    return null;
end $$;
create trigger refresh_sapa_categories after insert or update or delete on public.tournament_divisions
    for each row execute function private.refresh_sapa_categories();

create function private.sync_tour_licences() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if private.requires_tour_licence(new) then
        update public.tournament_divisions set license_required=true
            where event_id=new.id and license_required is not true;
    end if;
    return null;
end $$;
create trigger sync_tour_licences after update of is_sapa_pro_tour,sapa_status,is_manual,is_weekly,is_quick_event,is_league,license_required_default
    on public.calendar for each row execute function private.sync_tour_licences();

revoke all on function private.full_sapa_tournament(public.calendar), private.requires_tour_licence(public.calendar),
    private.guard_sapa_submission(), private.guard_sapa_division(), private.refresh_sapa_categories(),
    private.sync_tour_licences() from public, anon, authenticated, service_role;

-- Federation reviewers may not otherwise edit the host's calendar. Validate
-- authority, the exact submission and all approved categories in one transaction.
create function private.decide_sapa_sanction(p_event_id bigint, p_key uuid, p_federation_id uuid,
    p_approve boolean, p_reason text, p_categories jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    e public.calendar;
    requested jsonb;
    reason text := nullif(trim(p_reason),'');
    expected text := case when p_approve then 'approved' else 'rejected' end;
begin
    if auth.uid() is null or private.permission_actor_active() is not true
        or not (coalesce(public.is_super_admin(),false) or exists (
            select from public.federation_members m where m.federation_id=p_federation_id
              and lower(m.user_email)=lower(auth.email()) and m.role in ('admin','owner')
        )) then raise exception 'SAPA reviewer access required.' using errcode='42501'; end if;
    select * into e from public.calendar c where c.id=p_event_id and c.sapa_sanction_key=p_key
        and c.federation_id=p_federation_id and c.federation_sanction_status='pending'
        and c.sanction_status='pending' and c.is_visible is false and c.sanction_requested
        and c.event_status is distinct from 'cancelled' and c.cancelled_at is null
        and exists(select from public.federations f where f.id=p_federation_id and lower(f.slug)='sapa')
        for update;
    if not found then raise exception 'The SAPA submission changed. Reopen the review.'; end if;
    if p_approve is null or (not p_approve and reason is null) or length(reason)>2000 then
        raise exception 'Check the decision and provide feedback for a rejection.';
    end if;
    select coalesce(jsonb_object_agg(d.id::text,d.requested_ranking_category),'{}'::jsonb)
        into requested from public.tournament_divisions d
        where d.event_id=e.id and d.is_active is not false and d.cancelled_at is null;
    if p_approve and (requested='{}'::jsonb or jsonb_typeof(p_categories) is distinct from 'object'
        or exists (select from jsonb_each(requested) r where r.value='null'::jsonb or not p_categories ? r.key)
        or exists (select from jsonb_each(p_categories) v where not requested ? v.key
            or v.value not in ('1'::jsonb,'2'::jsonb,'3'::jsonb))) then
        raise exception 'Review the category for every active division.';
    end if;
    insert into private.sapa_sanction_decisions(request_key,event_id,federation_id,reviewer,approved,requested,categories,reason)
        values(p_key,e.id,p_federation_id,auth.uid(),p_approve,requested,
               case when p_approve then p_categories else '{}'::jsonb end,case when not p_approve then reason end);
    if p_approve then
        update public.tournament_divisions d set requested_ranking_category=(p_categories->>d.id::text)::smallint
            where d.event_id=e.id and d.is_active is not false and d.cancelled_at is null;
    end if;
    update public.calendar set federation_sanction_status=expected
        where id=e.id and sapa_sanction_key=p_key returning * into strict e;
    if e.sanction_status is distinct from expected or e.is_visible is distinct from p_approve then
        raise exception 'SAPA decision could not be confirmed.';
    end if;
    return jsonb_build_object('event_id',e.id::text,'status',e.sanction_status,'published',e.is_visible);
end $$;
create function public.decide_sapa_sanction(p_event_id bigint, p_key uuid, p_federation_id uuid,
    p_approve boolean, p_reason text, p_categories jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
    select private.decide_sapa_sanction(p_event_id,p_key,p_federation_id,p_approve,p_reason,p_categories)
$$;
revoke all on function private.decide_sapa_sanction(bigint,uuid,uuid,boolean,text,jsonb),
    public.decide_sapa_sanction(bigint,uuid,uuid,boolean,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function private.decide_sapa_sanction(bigint,uuid,uuid,boolean,text,jsonb),
    public.decide_sapa_sanction(bigint,uuid,uuid,boolean,text,jsonb) to authenticated;
notify pgrst,'reload schema';
