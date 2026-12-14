begin;
set local lock_timeout = '3s';

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- Reviews are authenticated snapshots rather than temporary writes. Only
-- completed moves and their exact notices are persisted.
create table private.host_division_move_review_key (
    singleton boolean primary key default true check (singleton),
    secret bytea not null check (octet_length(secret) = 32)
);
insert into private.host_division_move_review_key(secret) values (extensions.gen_random_bytes(32));
alter table private.host_division_move_review_key enable row level security;
revoke all on private.host_division_move_review_key from public,anon,authenticated,service_role;

create table private.host_division_move_confirmations (
    review_token text primary key check (review_token ~ '^[a-f0-9]{64}$'),
    event_id bigint not null references public.calendar(id) on delete cascade,
    organisation_id uuid not null,
    actor_id uuid not null,
    registration_ids uuid[] not null,
    target_division_id uuid not null,
    response jsonb not null,
    created_at timestamptz not null default clock_timestamp()
);
alter table private.host_division_move_confirmations enable row level security;
revoke all on private.host_division_move_confirmations from public,anon,authenticated,service_role;

create table private.host_division_move_emails (
    id uuid primary key default gen_random_uuid(),
    review_token text not null references private.host_division_move_confirmations(review_token) on delete cascade,
    event_id bigint not null references public.calendar(id) on delete cascade,
    registration_id uuid not null,
    target_division_id uuid not null,
    notice jsonb not null,
    created_at timestamptz not null default clock_timestamp(),
    accepted_at timestamptz,
    provider_id text,
    unique(review_token,registration_id)
);
alter table private.host_division_move_emails enable row level security;
revoke all on private.host_division_move_emails from public,anon,authenticated,service_role;
create index host_division_move_emails_entry on private.host_division_move_emails(event_id,registration_id,created_at desc);

create function private.host_division_move_scope(p_event bigint,p_organisation uuid,p_lock boolean)
returns public.calendar language plpgsql set search_path = '' as $$
declare
    host_event public.calendar;
begin
    if auth.uid() is null or private.permission_actor_active() is distinct from true then
        raise exception 'A current organiser session is required.' using errcode = '42501';
    end if;
    if p_lock then
        perform 1 from auth.users u join auth.sessions s on s.user_id = u.id
            where u.id = auth.uid() and s.id::text = auth.jwt()->>'session_id' for share of u,s nowait;
        if not found or private.permission_actor_active() is distinct from true then
            raise exception 'A current organiser session is required.' using errcode = '42501';
        end if;
        perform 1 from public.organisations o join public.organisation_members m on m.organisation_id = o.id
            where o.id = p_organisation and o.status = 'approved' and m.role in ('owner','admin')
              and lower(btrim(m.user_email)) = lower(btrim(auth.email())) for share of o,m nowait;
    else
        perform 1 from public.organisations o join public.organisation_members m on m.organisation_id = o.id
            where o.id = p_organisation and o.status = 'approved' and m.role in ('owner','admin')
              and lower(btrim(m.user_email)) = lower(btrim(auth.email()));
    end if;
    if not found then
        raise exception 'Current owner or administrator access to the approved host is required.' using errcode = '42501';
    end if;
    if p_lock then
        select * into host_event from public.calendar where id = p_event and organisation_id = p_organisation for update nowait;
    else
        select * into host_event from public.calendar where id = p_event and organisation_id = p_organisation;
    end if;
    if host_event.id is null or host_event.is_manual is distinct from true
      or host_event.is_league is true
      or not private.reviewed_platform_move_event(host_event) then
        raise exception 'Choose an active 4M tournament in the reviewed host organisation.' using errcode = '42501';
    end if;
    return host_event;
end
$$;

create function public.host_division_moves_available(p_event bigint,p_organisation uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
    if not private.reviewed_division_move_dependencies()
      or to_regprocedure('private.permission_actor_active()') is null
      or to_regprocedure('private.reviewed_registration_division_move(bigint,uuid,jsonb,numeric,numeric,jsonb,boolean,text)') is null
      or to_regprocedure('private.admin_migration_event_link(text,text,boolean,boolean)') is null
      or to_regprocedure('private.event_handover_has_provider_publication(bigint,text)') is null
      or to_regprocedure('extensions.hmac(bytea,bytea,text)') is null
      or to_regclass('public.draws') is null
      or to_regclass('public.draw_matches') is null
      or to_regclass('public.draw_match_sets') is null
      or to_regclass('public.tournament_schedules') is null
      or to_regclass('public.tournament_finalisations') is null
      or not exists(select from private.host_division_move_review_key where singleton) then
        return false;
    end if;
    perform private.host_division_move_scope(p_event,p_organisation,false);
    return true;
exception when insufficient_privilege then
    return false;
end
$$;

-- Match Tournament Manager's event, division and timetable lock order before
-- accessing Calendar or a draw. Both reviewers and confirmers share this check.
create function private.host_division_move_draws_clear(p_event public.calendar,p_divisions uuid[])
returns jsonb language plpgsql set search_path = '' as $$
declare
    drafts jsonb;
    provider jsonb;
    blocked boolean;
begin
    perform 1 from public.draws d where d.event_id = p_event.id and d.division_id = any(p_divisions)
      order by d.id for update nowait;
    perform 1 from public.draw_matches m join public.draws d on d.id = m.draw_id
      where d.event_id = p_event.id and d.division_id = any(p_divisions) order by m.id for update of m nowait;
    perform 1 from public.tournament_schedules s where s.event_id = p_event.id for update nowait;
    if exists (
        select from public.draws d where d.event_id = p_event.id and d.division_id = any(p_divisions)
          and (d.status in ('published','in_progress','completed') or d.published_at is not null or d.completed_at is not null)
    ) or exists (
        select from public.tournament_finalisations f where f.event_id = p_event.id and f.division_id = any(p_divisions)
    ) or exists (
        select from public.draw_matches m join public.draws d on d.id = m.draw_id
        where d.event_id = p_event.id and d.division_id = any(p_divisions)
          and (m.scheduled_start is not null or m.scheduled_end is not null
            or (m.entry_one_id is not null and m.entry_two_id is not null
              and (m.status not in ('pending','scheduled') or m.result_type is not null or m.winner_entry_id is not null))
            or exists (select from public.draw_match_sets s where s.match_id = m.id))
    ) or exists (
        select from public.draws d cross join lateral jsonb_array_elements(
            case when jsonb_typeof(d.scoring_rules#>'{americano,fixtures}') = 'array'
                then d.scoring_rules#>'{americano,fixtures}' else '[]'::jsonb end
        ) f where d.event_id = p_event.id and d.division_id = any(p_divisions)
          and (f->>'scheduled_start' is not null or f->>'scheduled_end' is not null or f->>'score' is not null)
    ) or exists (
        select from public.tournament_schedules s where s.event_id = p_event.id
          and (
            exists (
                select from public.draw_matches m join public.draws d on d.id = m.draw_id
                where d.event_id = p_event.id and d.division_id = any(p_divisions)
                  and (s.assignments ? m.id::text or s.published_assignments ? m.id::text)
            ) or (s.status = 'published' and exists (
                select from jsonb_array_elements(s.fixtures) f
                where f->>'division_id' in (select id::text from unnest(p_divisions) ids(id))
                  or f->>'draw_id' in (select d.id::text from public.draws d
                      where d.event_id = p_event.id and d.division_id = any(p_divisions))
            ))
          )
    ) then
        raise exception 'An affected division has a published draw, fixtures or results. Use draw correction first.' using errcode = '40001';
    end if;

    -- Some hosted installations also retain the historic draw tables.
    if to_regclass('public.tournament_draws') is not null then
        execute 'select 1 from public.tournament_draws where division_id = any($1) order by id for update nowait'
            using p_divisions;
        execute $legacy$
            select exists(select from public.tournament_draws d where d.division_id = any($1)
              and (d.metadata->>'published_at' is not null or d.metadata->>'is_published' = 'true'
                or coalesce(d.metadata->>'status','') <> 'draft'))
        $legacy$ into blocked using p_divisions;
        if blocked then raise exception 'An affected division has a published legacy draw.' using errcode = '40001'; end if;
    end if;
    if to_regclass('public.tournament_matches') is not null then
        execute 'select 1 from public.tournament_matches where division_id = any($1) order by id for update nowait'
            using p_divisions;
        execute $legacy$
            select exists(select from public.tournament_matches m where m.division_id = any($1)
              and (m.scheduled_time is not null or nullif(btrim(m.score),'') is not null or m.winner_reg_id is not null
                or lower(coalesce(m.status,'')) in ('scheduled','in_progress','played','completed','finished','walkover','retired')))
        $legacy$ into blocked using p_divisions;
        if blocked then raise exception 'An affected division has scheduled or scored legacy matches.' using errcode = '40001'; end if;
    end if;

    provider := private.admin_migration_event_link(p_event.rankedin_id::text,p_event.rankedin_url,p_event.is_league,p_event.is_quick_event);
    if provider->>'conflict' = 'true' or (provider->>'providerId' is not null
      and private.event_handover_has_provider_publication(p_event.id,provider->>'providerId')) then
        raise exception 'A linked tournament publication needs review before moving entries.' using errcode = '40001';
    end if;
    select coalesce(jsonb_agg(jsonb_build_array(d.id,d.updated_at,d.generated_at) order by d.id),'[]') into drafts
      from public.draws d where d.event_id = p_event.id and d.division_id = any(p_divisions) and d.status = 'draft';
    return drafts;
end
$$;

create function private.host_division_move_token(p_epoch bigint,p_snapshot jsonb)
returns text language sql stable set search_path = '' as $$
    select lpad(to_hex(p_epoch),8,'0') || left(encode(extensions.hmac(
        convert_to(jsonb_build_array('4m-host-division-move-v1',p_epoch,p_snapshot)::text,'UTF8'), key.secret,'sha256'
    ),'hex'),56)
    from private.host_division_move_review_key key where key.singleton
$$;

create function private.host_division_move_plan(p_event bigint,p_organisation uuid,p_entries uuid[],p_target uuid,p_epoch bigint)
returns jsonb language plpgsql set search_path = '' as $$
declare
    host_event public.calendar;
    source public.tournament_divisions;
    target public.tournament_divisions;
    first_entry public.event_registrations;
    source_id uuid;
    source_fee numeric;
    target_fee numeric;
    division_id uuid;
    raw_entries jsonb;
    display_entries jsonb;
    roster_versions jsonb;
    drafts jsonb;
    payment_plan jsonb;
    token text;
begin
    if p_target is null or p_entries is null or array_ndims(p_entries) is distinct from 1
      or array_lower(p_entries,1) is distinct from 1 or cardinality(p_entries) not between 1 and 2
      or array_position(p_entries,null) is not null
      or cardinality(p_entries) <> (select count(distinct id) from unnest(p_entries) ids(id)) then
        raise exception 'Choose one solo entry or both members of one linked team.' using errcode = '22023';
    end if;
    if not public.host_division_moves_available(p_event,p_organisation) then
        raise exception 'Organiser division moves are unavailable for this event.' using errcode = '42501';
    end if;
    select * into first_entry from public.event_registrations where event_id = p_event and id = p_entries[1];
    select d.id into strict source_id from public.tournament_divisions d where d.event_id = p_event
        and (d.id = first_entry.division_id or (first_entry.division_id is null and d.name = first_entry.division));
    if source_id = p_target then raise exception 'Choose a different target division.' using errcode = '22023'; end if;

    if not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0)) then
        raise exception 'Another tournament change is in progress. Review again.' using errcode = '55P03';
    end if;
    for division_id in select id from unnest(array[source_id,p_target]) ids(id) order by id loop
        if not pg_try_advisory_xact_lock(hashtextextended(division_id::text,0)) then
            raise exception 'Another division change is in progress. Review again.' using errcode = '55P03';
        end if;
    end loop;
    if not pg_try_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0)) then
        raise exception 'A timetable change is in progress. Review again.' using errcode = '55P03';
    end if;
    host_event := private.host_division_move_scope(p_event,p_organisation,true);
    perform 1 from public.tournament_divisions d where d.event_id = p_event and d.id in (source_id,p_target)
      order by d.id for update nowait;
    select * into source from public.tournament_divisions d where d.event_id = p_event and d.id = source_id;
    select * into target from public.tournament_divisions d where d.event_id = p_event and d.id = p_target;
    if source.id is null or target.id is null or source.cancelled_at is not null or target.cancelled_at is not null
      or source.is_active is false or target.is_active is false then
        raise exception 'Choose two current divisions in this tournament.' using errcode = '40001';
    end if;
    source_fee := coalesce(source.entry_fee,0);
    target_fee := coalesce(target.entry_fee,0);
    if not (source_fee between 0 and 90071992547409.91 and target_fee between 0 and 90071992547409.91)
      or source_fee <> round(source_fee,2) or target_fee <> round(target_fee,2) then
        raise exception 'Review the saved division fees before moving entries.' using errcode = '40001';
    end if;

    drafts := private.host_division_move_draws_clear(host_event,array[source.id,target.id]);
    perform 1 from public.event_registrations r where r.event_id = p_event order by r.id for update;
    select jsonb_agg(private.reviewed_platform_move_entry(r) order by selected.ordinal),
           jsonb_agg(jsonb_build_array(r.id,r.xmin::text) order by selected.ordinal)
      into raw_entries,roster_versions
      from unnest(p_entries) with ordinality selected(id,ordinal)
      join public.event_registrations r on r.id = selected.id and r.event_id = p_event
      where r.division_id = source.id or (r.division_id is null and r.division = source.name);
    if jsonb_array_length(raw_entries) is distinct from cardinality(p_entries) then
        raise exception 'The reviewed entries changed or no longer share a division.' using errcode = '40001';
    end if;

    -- The private core rejects incomplete pairs, related reservations, unsafe
    -- fees and draws in the same way for review and apply. No stay row is sent.
    payment_plan := private.reviewed_registration_division_move(p_event,p_target,raw_entries,source_fee,target_fee,null,false,'ORGANISER');
    select jsonb_agg(jsonb_build_object('id',r.id,'name',coalesce(nullif(btrim(r.full_name),''),'Player'),
        'status',r.status,'paymentStatus',r.payment_status,'nextPaymentStatus',plan.value->'payment_status') order by plan.ordinal)
      into display_entries
      from jsonb_array_elements(payment_plan->'entries') with ordinality plan(value,ordinal)
      join public.event_registrations r on r.id = (plan.value->>'id')::uuid;
    token := private.host_division_move_token(p_epoch,jsonb_build_array(auth.uid(),p_event,p_organisation,p_entries,
        host_event.event_status,source.id,source.name,source_fee,target.id,target.name,target_fee,
        raw_entries,roster_versions,display_entries,payment_plan,drafts));
    return jsonb_build_object(
        'scope',jsonb_build_object('eventId',p_event::text,'organisationId',p_organisation::text,
            'source',jsonb_build_object('id',source.id,'name',source.name,'feeCents',round(source_fee*100)),
            'target',jsonb_build_object('id',target.id,'name',target.name,'feeCents',round(target_fee*100)),
            'entries',display_entries,'reviewToken',token),
        'rawEntries',raw_entries,'sourceFee',source_fee,'targetFee',target_fee
    );
exception when no_data_found or too_many_rows then
    raise exception 'The selected registration must identify one exact source division.' using errcode = '40001';
end
$$;

create function public.review_host_division_move(p_event bigint,p_organisation uuid,p_entries uuid[],p_target uuid)
returns jsonb language sql security definer set search_path = '' set lock_timeout = '3s' as $$
    select private.host_division_move_plan(p_event,p_organisation,p_entries,p_target,
        floor(extract(epoch from clock_timestamp()))::bigint)->'scope'
$$;

create function public.confirm_host_division_move(p_event bigint,p_organisation uuid,p_entries uuid[],p_target uuid,p_review_token text)
returns jsonb language plpgsql security definer set search_path = '' set lock_timeout = '3s' as $$
declare
    plan jsonb;
    outcome jsonb;
    response jsonb;
    prior private.host_division_move_confirmations;
    received_at bigint := floor(extract(epoch from clock_timestamp()))::bigint;
    issued_at bigint;
    source_id uuid;
    preview_statuses jsonb;
begin
    if p_review_token is null or p_review_token !~ '^[a-f0-9]{64}$' then
        raise exception 'Review the exact players and fees before confirming.' using errcode = '22023';
    end if;
    perform private.host_division_move_scope(p_event,p_organisation,false);
    -- Serialize matching retries before checking the old source. This lock
    -- does not invert the Tournament Manager lock order followed by the plan.
    if not pg_try_advisory_xact_lock(hashtextextended('host-division-review:'||p_review_token,0)) then
        raise exception 'This move is being confirmed. Retry in a moment.' using errcode = '55P03';
    end if;
    select * into prior from private.host_division_move_confirmations c where c.review_token = p_review_token;
    if found then
        perform private.host_division_move_scope(p_event,p_organisation,true);
        if prior.event_id = p_event and prior.organisation_id = p_organisation and prior.actor_id = auth.uid()
          and prior.registration_ids = p_entries and prior.target_division_id = p_target
          and prior.created_at > now()-interval '23 hours' then return prior.response; end if;
        raise exception 'This review belongs to a different move or has expired.' using errcode = '40001';
    end if;
    issued_at := ('x'||left(p_review_token,8))::bit(32)::bigint;
    if issued_at > received_at or received_at-issued_at > 300 then
        raise exception 'The review expired. Review the move again.' using errcode = '40001';
    end if;
    plan := private.host_division_move_plan(p_event,p_organisation,p_entries,p_target,issued_at);
    if plan#>>'{scope,reviewToken}' is distinct from p_review_token then
        raise exception 'The reviewed entries, fees or draw changed. Review the move again.' using errcode = '40001';
    end if;
    source_id := (plan#>>'{scope,source,id}')::uuid;
    outcome := private.reviewed_registration_division_move(p_event,p_target,plan->'rawEntries',
        (plan->>'sourceFee')::numeric,(plan->>'targetFee')::numeric,null,true,'ORGANISER');
    select jsonb_agg(jsonb_build_object('id',x.value->'id','payment_status',x.value->'nextPaymentStatus') order by x.ordinal)
      into preview_statuses from jsonb_array_elements(plan#>'{scope,entries}') with ordinality x(value,ordinal);
    if outcome->'entries' is distinct from preview_statuses then
        raise exception 'The confirmed player status differs from the review. Refresh and review again.' using errcode = '40001';
    end if;

    response := (plan->'scope') || '{"moved":true}'::jsonb;
    insert into private.host_division_move_confirmations (review_token,event_id,organisation_id,actor_id,registration_ids,target_division_id,response)
      values (p_review_token,p_event,p_organisation,auth.uid(),p_entries,p_target,response);
    insert into private.host_division_move_emails(review_token,event_id,registration_id,target_division_id,notice)
      select p_review_token,c.id,r.id,p_target,jsonb_build_object(
        'to',lower(btrim(r.email)),'eventName',coalesce(nullif(btrim(c.event_name),''),'your event'),
        'playerName',coalesce(nullif(btrim(r.full_name),''),'Player'),
        'fromDivision',response#>>'{source,name}','toDivision',response#>>'{target,name}',
        'feeChange',case when (plan->>'targetFee')::numeric > (plan->>'sourceFee')::numeric then 'higher'
            when (plan->>'targetFee')::numeric < (plan->>'sourceFee')::numeric then 'lower' else 'same' end,
        'paymentPending',coalesce(lower(r.payment_status),'') in ('pending','unpaid','partially_paid'))
      from public.calendar c join public.event_registrations r on r.event_id = c.id
      where c.id = p_event and c.organisation_id = p_organisation and r.division_id = p_target and r.id = any(p_entries);

    update public.draws d set scoring_rules = d.scoring_rules || '{"host_division_move_roster_stale":true}'::jsonb,
      updated_at = clock_timestamp()
      where d.event_id = p_event and d.division_id in (source_id,p_target) and d.status = 'draft';
    return response;
end
$$;

create function private.guard_host_division_move_draft()
returns trigger language plpgsql set search_path = '' as $$
begin
    if old.scoring_rules->'host_division_move_roster_stale' = 'true'::jsonb then
        if new.status in ('published','in_progress','completed') or new.published_at is distinct from old.published_at then
            raise exception 'Entries moved divisions. Regenerate the draw before publishing.' using errcode = '40001';
        end if;
        if new.generated_at is not distinct from old.generated_at or new.generated_at is null then
            new.scoring_rules := new.scoring_rules || '{"host_division_move_roster_stale":true}'::jsonb;
        end if;
    end if;
    return new;
end
$$;

create trigger guard_host_division_move_draft before update of status,published_at,scoring_rules,generated_at on public.draws
for each row execute function private.guard_host_division_move_draft();

create function public.get_host_division_move_notices(p_event bigint,p_organisation uuid,p_review_token text,p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
    if not exists (
        select from public.calendar c join public.organisations o on o.id = c.organisation_id
        join public.organisation_members m on m.organisation_id = o.id
        join auth.users u on u.id = p_actor and lower(btrim(u.email)) = lower(btrim(m.user_email))
        where c.id = p_event and o.id = p_organisation and o.status = 'approved' and m.role in ('owner','admin')
          and u.deleted_at is null and not coalesce(u.is_anonymous,false)
          and (u.banned_until is null or u.banned_until < now())
    ) then
        raise exception 'A current approved host is required to send move notices.' using errcode = '42501';
    end if;
    if not exists(select from public.calendar c where c.id = p_event and private.reviewed_platform_move_event(c)) then
        raise exception 'The event is no longer active.' using errcode = '40001';
    end if;
    return (
        with exact as (
            select n.*,exists (
                select from public.event_registrations r where r.id = n.registration_id and r.event_id = n.event_id
                  and r.division_id = n.target_division_id and r.status = 'registered'
                  and lower(btrim(r.email)) = n.notice->>'to'
            ) and not exists (
                select from private.host_division_move_emails newer
                where newer.event_id = n.event_id and newer.registration_id = n.registration_id and newer.created_at > n.created_at
            ) as still_current
            from private.host_division_move_emails n join private.host_division_move_confirmations c using (review_token)
            where c.event_id = p_event and c.organisation_id = p_organisation
              and c.actor_id = p_actor and c.review_token = p_review_token
        )
        select jsonb_build_object('eventId',p_event::text,'organisationId',p_organisation::text,
            'accepted',count(*) filter(where accepted_at is not null),
            'pending',count(*) filter(where accepted_at is null),
            'notices',coalesce(jsonb_agg(notice||jsonb_build_object('id',id) order by id) filter (
                where accepted_at is null and still_current and created_at > now()-interval '23 hours'
                  and notice->>'to' ~ '^[^[:space:]@<>(),]+@[^[:space:]@<>(),]+\.[^[:space:]@<>(),]+$'
            ),'[]'::jsonb))
        from exact having count(*) > 0
    );
end
$$;

create function public.record_host_division_move_email(p_notice uuid,p_provider_id text)
returns boolean language sql security definer set search_path = '' as $$
    with saved as (
        update private.host_division_move_emails set accepted_at = clock_timestamp(),provider_id = p_provider_id
        where id = p_notice and accepted_at is null and p_provider_id ~ '^[a-z0-9-]{1,128}$'
        returning 1
    ) select exists(select from saved) or exists (
        select from private.host_division_move_emails where id = p_notice and accepted_at is not null and provider_id = p_provider_id
    )
$$;

revoke all on function private.host_division_move_scope(bigint,uuid,boolean),
    private.host_division_move_draws_clear(public.calendar,uuid[]),
    private.host_division_move_token(bigint,jsonb),
    private.host_division_move_plan(bigint,uuid,uuid[],uuid,bigint),
    private.guard_host_division_move_draft(),
    public.host_division_moves_available(bigint,uuid),
    public.review_host_division_move(bigint,uuid,uuid[],uuid),
    public.confirm_host_division_move(bigint,uuid,uuid[],uuid,text),
    public.get_host_division_move_notices(bigint,uuid,text,uuid),
    public.record_host_division_move_email(uuid,text)
    from public,anon,authenticated,service_role;
grant execute on function public.host_division_moves_available(bigint,uuid),
    public.review_host_division_move(bigint,uuid,uuid[],uuid),
    public.confirm_host_division_move(bigint,uuid,uuid[],uuid,text) to authenticated;
grant execute on function public.get_host_division_move_notices(bigint,uuid,text,uuid),
    public.record_host_division_move_email(uuid,text) to service_role;

notify pgrst,'reload schema';
commit;
