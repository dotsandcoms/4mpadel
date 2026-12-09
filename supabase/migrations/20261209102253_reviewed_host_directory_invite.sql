begin;
set local lock_timeout = '3s';

create table private.host_directory_invites (
    id uuid primary key default gen_random_uuid(),
    review_token text unique not null check (review_token ~ '^[a-f0-9]{64}$'),
    event_id bigint not null references public.calendar(id) on delete cascade,
    organisation_id uuid not null,
    division_id uuid not null,
    registration_id uuid not null,
    invited_registration_id uuid not null,
    invited_player_id bigint not null,
    actor_id uuid not null,
    recipient_email text not null,
    teammate_email text not null,
    payment_token_digest bytea not null check (octet_length(payment_token_digest) = 32),
    is_test boolean not null,
    response jsonb not null,
    delivery_state text not null default 'pending'
        check (delivery_state in ('pending','sending','sent','simulated','needs_review')),
    claim_id uuid,
    claim_session_id uuid,
    claim_expires_at timestamptz,
    created_at timestamptz not null default clock_timestamp(),
    provider_id text,
    delivery_updated_at timestamptz
);
create index host_directory_invites_origin
    on private.host_directory_invites(event_id,organisation_id,actor_id,registration_id,created_at desc);
create index host_directory_invites_partner
    on private.host_directory_invites(event_id,organisation_id,actor_id,invited_registration_id,created_at desc);
alter table private.host_directory_invites enable row level security;
revoke all on private.host_directory_invites from public,anon,authenticated,service_role;

-- These invitations carry the existing public 4M checkout link. Imported,
-- private, rotation and non-platform events retain their existing workflows.
create function private.host_directory_invite_event(p_event public.calendar)
returns boolean language sql stable set search_path = '' as $$
    select private.reviewed_platform_move_event(p_event)
        and p_event.is_manual is true and p_event.is_league is not true
        and p_event.is_weekly is not true and p_event.is_quick_event is not true
        and p_event.is_visible is true
        and coalesce(nullif(p_event.payment_method,''),
            case when p_event.allow_payments is false then 'free' else 'platform' end) in ('platform','free')
        and (p_event.allow_payments is distinct from false or coalesce(nullif(p_event.payment_method,''),'free') = 'free')
        and coalesce(nullif(btrim(p_event.registration_access),''),'public') = 'public'
        and coalesce(nullif(btrim(p_event.sanction_status),''),'approved') = 'approved'
        and nullif(btrim(p_event.rankedin_id::text),'') is null
        and nullif(btrim(p_event.rankedin_url),'') is null
        and (p_event.registration_opens_at is null or p_event.registration_opens_at <= clock_timestamp())
        and (p_event.registration_closes_at is null or p_event.registration_closes_at > clock_timestamp())
$$;

create function public.host_directory_invites_available(p_event bigint,p_organisation uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
    host_event public.calendar;
begin
    if to_regprocedure('private.host_division_move_scope(bigint,uuid,boolean)') is null
      or to_regprocedure('private.host_division_move_draws_clear(public.calendar,uuid[])') is null
      or to_regprocedure('private.host_division_move_token(bigint,jsonb)') is null
      or to_regprocedure('private.host_division_move_checkout_contacts(bigint,jsonb)') is null
      or to_regprocedure('private.host_manual_payment_has_claim(public.calendar,public.event_registrations,public.tournament_divisions)') is null
      or to_regprocedure('private.current_entry_fee(bigint,uuid,text)') is null
      or to_regprocedure('private.count_registration_places(jsonb)') is null
      or to_regprocedure('private.event_handover_has_provider_publication(bigint,text)') is null
      or to_regclass('private.host_division_move_review_key') is null
      or to_regclass('public.draws') is null
      or to_regclass('public.draw_matches') is null
      or to_regclass('public.draw_match_sets') is null
      or to_regclass('public.tournament_finalisations') is null
      or to_regclass('public.tournament_schedules') is null
      or to_regclass('private.event_checkout_holds') is null
      or to_regprocedure('private.guard_host_draft_roster(public.draws,public.draws,text)') is null
      or not exists (select from private.host_division_move_review_key where singleton)
      or not exists (
          select from pg_attribute where attrelid = 'public.event_registrations'::regclass
            and attname = 'pay_token' and atttypid = 'uuid'::regtype and not attisdropped
      ) then
        return false;
    end if;
    host_event := private.host_division_move_scope(p_event,p_organisation,false);
    return private.host_directory_invite_event(host_event);
exception when insufficient_privilege then
    return false;
end
$$;

create function private.host_directory_invite_solo(p_event bigint,p_organisation uuid,p_registration uuid,p_lock boolean)
returns public.event_registrations language plpgsql set search_path = '' as $$
declare
    host_event public.calendar;
    entry public.event_registrations;
    division public.tournament_divisions;
    source_id uuid;
    legacy_draft boolean;
begin
    if not public.host_directory_invites_available(p_event,p_organisation) then
        raise exception 'Directory invitations require an approved public 4M tournament with open registration and native entry payment rules.' using errcode = '42501';
    end if;
    select * into entry from public.event_registrations r where r.id = p_registration and r.event_id = p_event;
    select d.id into strict source_id from public.tournament_divisions d where d.event_id = p_event
      and (d.id = entry.division_id or (entry.division_id is null and d.name = entry.division));

    if p_lock and (not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0))
      or not pg_try_advisory_xact_lock(hashtextextended(source_id::text,0))
      or not pg_try_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0))) then
        raise exception 'Another tournament change is in progress. Review the invitation again.' using errcode = '55P03';
    end if;
    host_event := private.host_division_move_scope(p_event,p_organisation,p_lock);
    if p_lock then
        perform 1 from public.tournament_divisions d where d.id = source_id and d.event_id = p_event for update nowait;
        perform private.host_division_move_draws_clear(host_event,array[source_id]);
        perform 1 from public.event_registrations r where r.event_id = p_event order by r.id for update;
        select * into entry from public.event_registrations r where r.id = p_registration and r.event_id = p_event;
    end if;
    select * into strict division from public.tournament_divisions d where d.id = source_id and d.event_id = p_event;
    if not private.host_directory_invite_event(host_event)
      or division.is_active is false or division.cancelled_at is not null
      or division.entries_close_at <= clock_timestamp() then
        raise exception 'Registration has closed for the event or division.' using errcode = '40001';
    end if;
    if exists(select from public.draws d where d.event_id = p_event and d.division_id = source_id
        and (d.status in ('published','in_progress','completed') or d.published_at is not null or d.completed_at is not null)) then
        raise exception 'An invitation can only be added before the draw is published.' using errcode = '40001';
    end if;
    if p_lock and to_regclass('public.tournament_draws') is not null then
        execute 'select exists(select from public.tournament_draws where division_id = $1)' into legacy_draft using source_id;
        if legacy_draft then raise exception 'Resolve the legacy draw before adding a partner.' using errcode = '40001'; end if;
    end if;
    if entry.id is null or entry.status is distinct from 'registered' or entry.withdrawn_at is not null
      or entry.refunded_at is not null or coalesce(entry.refund_amount,0) <> 0
      or coalesce(entry.payment_status,'') not in ('','paid','pending','unpaid','failed')
      or lower(btrim(entry.email)) !~ '^[^[:space:]@<>(),]+@[^[:space:]@<>(),]+\.[^[:space:]@<>(),]+$'
      or nullif(btrim(entry.email),'') is null or nullif(btrim(entry.full_name),'') is null
      or (entry.division_id is distinct from source_id and (entry.division_id is not null or entry.division is distinct from division.name))
      or nullif(btrim(entry.partner_email),'') is not null or nullif(btrim(entry.partner_name),'') is not null
      or nullif(to_jsonb(entry)->>'partner_player_id','') is not null
      or exists (
        select from public.event_registrations other where other.event_id = p_event and other.id <> entry.id
          and other.status is distinct from 'withdrawn'
          and (other.division_id = division.id or ((other.division_id is null or entry.division_id is null)
                and lower(btrim(other.division)) = lower(btrim(division.name))))
          and lower(btrim(entry.email)) in (lower(btrim(other.email)),lower(btrim(other.partner_email)))
      ) then
        raise exception 'The selected player no longer has an available solo entry in this division.' using errcode = '40001';
    end if;
    return entry;
exception when no_data_found or too_many_rows then
    raise exception 'The solo entry must identify one exact event division.' using errcode = '40001';
end
$$;

create function private.host_directory_invite_candidate(
    p_event bigint,p_division uuid,p_division_name text,p_solo_email text,p_player public.players
)
returns boolean language sql stable set search_path = '' as $$
    select p_player.id is not null and p_player.approved is true and p_player.account_type = 'player'
      and nullif(btrim(p_player.name),'') is not null
      and lower(btrim(p_player.email)) ~ '^[^[:space:]@<>(),]+@[^[:space:]@<>(),]+\.[^[:space:]@<>(),]+$'
      and lower(btrim(p_player.email)) <> lower(btrim(p_solo_email))
      and not exists (
        select from public.players other where other.id <> p_player.id and other.account_type = 'player'
          and other.approved is true and lower(btrim(other.email)) = lower(btrim(p_player.email))
      )
      and not exists (
        select from public.event_registrations other where other.event_id = p_event and other.status is distinct from 'withdrawn'
          and (other.division_id = p_division or (other.division_id is null and lower(btrim(other.division)) = lower(btrim(p_division_name))))
          and lower(btrim(p_player.email)) in (lower(btrim(other.email)),lower(btrim(other.partner_email)))
      )
$$;

create function public.search_host_directory_invite_players(
    p_event bigint,p_organisation uuid,p_registration uuid,p_search text
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    entry public.event_registrations;
    division public.tournament_divisions;
    term text := lower(btrim(p_search));
begin
    entry := private.host_directory_invite_solo(p_event,p_organisation,p_registration,false);
    if term is null or length(term) not between 2 and 100 then return '[]'::jsonb; end if;
    select * into strict division from public.tournament_divisions d where d.event_id = p_event
      and (d.id = entry.division_id or (entry.division_id is null and d.name = entry.division));
    return (
        select coalesce(jsonb_agg(jsonb_build_object('id',player.id::text,'name',player.name,'displayDetail',player.detail)
            order by lower(player.name),player.id),'[]'::jsonb)
        from (
            select p.id,p.name,concat_ws(' · ',
                case when to_jsonb(p)->>'city' !~ '@' then nullif(left(btrim(to_jsonb(p)->>'city'),64),'') end,
                left(lower(btrim(p.email)),1)||'•••@'||left(split_part(lower(btrim(p.email)),'@',2),1)||'•••') as detail
            from public.players p
            where (strpos(lower(p.name),term)>0 or lower(btrim(p.email)) = term)
              and private.host_directory_invite_candidate(p_event,division.id,division.name,entry.email,p)
            order by lower(p.name),p.id limit 20
        ) player
    );
end
$$;

create function private.host_directory_invite_checkout(
    p_event bigint,p_division public.tournament_divisions,p_entry public.event_registrations,p_candidate_email text
)
returns boolean language sql stable set search_path = '' as $$
    select exists (
        select from private.event_checkout_holds h
        where h.event_id = p_event and h.state = 'active' and h.expires_at > clock_timestamp()
          and (h.division_id = p_division.id or lower(btrim(h.division)) = lower(btrim(p_division.name)))
          and (lower(btrim(h.email)) in (lower(btrim(p_entry.email)),p_candidate_email)
            or lower(btrim(h.owner_email)) in (lower(btrim(p_entry.email)),p_candidate_email))
    ) or exists (
        select from public.payments p
        cross join lateral (select private.host_manual_payment_metadata(p.metadata) as data) meta
        cross join lateral (values (meta.data),(private.host_manual_payment_metadata(meta.data#>'{original_trx,metadata}'))) layer(data)
        where p.event_id = p_event and p.payment_type = 'event_entry_fee' and p.status in ('pending','processing')
          and coalesce(p.is_test,false) = coalesce(p_entry.is_test,false)
          and (layer.data->>'registration_id' = p_entry.id::text
            or exists (
                select from private.host_division_move_checkout_contacts(p.event_id,layer.data) contact
                where contact.event_key = p_event::text and contact.email in (lower(btrim(p_entry.email)),p_candidate_email)
                  and (contact.division_key = p_division.id::text
                    or contact.division_name = lower(btrim(p_division.name))
                    or (contact.division_key is null and contact.division_name is null))
            )
          )
    )
$$;

create function private.host_directory_invite_plan(
    p_event bigint,p_organisation uuid,p_registration uuid,p_player bigint,p_issued bigint
)
returns jsonb language plpgsql set search_path = '' as $$
declare
    host_event public.calendar;
    entry public.event_registrations;
    division public.tournament_divisions;
    candidate public.players;
    historical public.event_registrations;
    selected_email text;
    entry_version text;
    drafts jsonb;
    amount numeric;
    token text;
begin
    entry := private.host_directory_invite_solo(p_event,p_organisation,p_registration,true);
    select * into strict host_event from public.calendar where id = p_event;
    select * into strict division from public.tournament_divisions d where d.event_id = p_event
      and (d.id = entry.division_id or (entry.division_id is null and d.name = entry.division));
    select * into candidate from public.players p where p.id = p_player for share nowait;
    if private.host_directory_invite_candidate(p_event,division.id,division.name,entry.email,candidate) is distinct from true then
        raise exception 'Choose one approved directory player who is not entered or paired in this division.' using errcode = '40001';
    end if;
    selected_email := lower(btrim(candidate.email));

    if private.host_directory_invite_checkout(p_event,division,entry,selected_email) then
        raise exception 'There is a checkout in progress for one of these players. Review it before inviting.' using errcode = '40001';
    end if;
    if exists(select from public.payment_refunds f where f.event_registration_id = entry.id) then
        raise exception 'The existing registration has a refund that needs review.' using errcode = '40001';
    end if;
    -- Preserve the old row ID, checkout key and financial history when an
    -- empty withdrawn place blocks reuse of the registration uniqueness key.
    for historical in select * from public.event_registrations old
        where old.event_id = p_event and old.status = 'withdrawn' and lower(btrim(old.email)) = selected_email
          and (old.division_id = division.id or (old.division_id is null and lower(btrim(old.division)) = lower(btrim(division.name))))
        order by old.id
    loop
        if historical.refunded_at is not null or coalesce(historical.refund_amount,0) <> 0
           or coalesce(historical.payment_status,'') not in ('','pending','unpaid','failed')
           or private.host_manual_payment_has_claim(host_event,historical,division) then
            raise exception 'The selected player has a previous payment or refund in this division. Review that entry first.' using errcode = '40001';
        end if;
    end loop;
    -- A deleted or previously imported row can still have an exact receipt.
    historical.id := null;
    historical.event_id := p_event;
    historical.email := selected_email;
    historical.division := division.name;
    historical.is_test := entry.is_test;
    if private.host_manual_payment_has_claim(host_event,historical,division) then
        raise exception 'The selected player has payment evidence in this division. Review that entry first.' using errcode = '40001';
    end if;
    amount := private.current_entry_fee(p_event,division.id,division.name);
    if amount is null or not (amount between 0 and 99999999.99) or amount <> round(amount,2) then
        raise exception 'The division does not have a verified 4M entry fee.' using errcode = '40001';
    end if;

    select r.xmin::text into entry_version from public.event_registrations r where r.id = entry.id;
    select coalesce(jsonb_agg(jsonb_build_array(d.id,d.updated_at,d.generated_at) order by d.id),'[]'::jsonb) into drafts
      from public.draws d where d.event_id = p_event and d.division_id = division.id and d.status = 'draft';
    token := private.host_division_move_token(p_issued,jsonb_build_array(
        'host-directory-invite-v1',auth.uid(),p_event,p_organisation,host_event.event_name,host_event.event_status,
        host_event.registration_opens_at,host_event.registration_closes_at,host_event.payment_method,
        division.id,division.name,division.entry_limit,division.entries_close_at,entry.id,entry_version,
        candidate.id,candidate.name,selected_email,amount,drafts
    ));
    return jsonb_build_object('scope',jsonb_build_object(
        'eventId',p_event::text,'organisationId',p_organisation,'registrationId',entry.id,
        'playerId',candidate.id::text,'playerName',btrim(entry.full_name),'invitedPlayerName',btrim(candidate.name),
        'divisionId',division.id,'division',division.name,'amountCents',round(amount*100)::bigint,'reviewToken',token
    ),'recipientEmail',selected_email);
end
$$;

create function public.review_host_directory_invite(p_event bigint,p_organisation uuid,p_registration uuid,p_player bigint)
returns jsonb language sql security definer set search_path = '' set lock_timeout = '3s' as $$
    select private.host_directory_invite_plan(p_event,p_organisation,p_registration,p_player,
        floor(extract(epoch from clock_timestamp()))::bigint)->'scope'
$$;

-- Compare two live reciprocal rows with the saved recipient and event. Never
-- use a browser-provided email or token to decide where a notice should go.
create function private.host_directory_invite_link_current(p_invite private.host_directory_invites)
returns boolean language sql stable set search_path = '' as $$
    select exists (
        select from public.event_registrations entry
        join public.event_registrations invited on invited.id = p_invite.invited_registration_id and invited.event_id = entry.event_id
        join public.tournament_divisions division on division.id = p_invite.division_id and division.event_id = entry.event_id
        where entry.id = p_invite.registration_id and entry.event_id = p_invite.event_id
          and (entry.division_id = division.id or (entry.division_id is null and entry.division = division.name))
          and invited.division_id = division.id and entry.status = 'registered' and invited.status = 'registered'
          and entry.withdrawn_at is null and invited.withdrawn_at is null
          and lower(btrim(entry.email)) = p_invite.teammate_email and lower(btrim(entry.partner_email)) = p_invite.recipient_email
          and lower(btrim(invited.email)) = p_invite.recipient_email and lower(btrim(invited.partner_email)) = p_invite.teammate_email
          and coalesce(entry.is_test,false) = p_invite.is_test and coalesce(invited.is_test,false) = p_invite.is_test
    )
$$;

create function public.confirm_host_directory_invite(
    p_event bigint,p_organisation uuid,p_registration uuid,p_player bigint,p_review_token text
)
returns jsonb language plpgsql security definer set search_path = '' set lock_timeout = '3s' as $$
declare
    prior private.host_directory_invites;
    entry public.event_registrations;
    invited public.event_registrations;
    saved_entry public.event_registrations;
    division public.tournament_divisions;
    response jsonb;
    plan jsonb;
    issued_at bigint;
    requested_at bigint := floor(extract(epoch from clock_timestamp()))::bigint;
    invited_id uuid := gen_random_uuid();
    invite_token uuid := gen_random_uuid();
    candidate_email text;
    candidate_name text;
    roster jsonb;
    old_places integer;
begin
    if p_review_token is null or p_review_token !~ '^[a-f0-9]{64}$' then
        raise exception 'Review the directory invitation before confirming.' using errcode = '22023';
    end if;
    perform private.host_division_move_scope(p_event,p_organisation,false);
    if not pg_try_advisory_xact_lock(hashtextextended('host-directory-invite:'||p_review_token,0)) then
        raise exception 'This invitation is being saved. Retry the reviewed request.' using errcode = '55P03';
    end if;
    select * into prior from private.host_directory_invites i where i.review_token = p_review_token;
    if found then
        perform private.host_division_move_scope(p_event,p_organisation,true);
        if prior.event_id = p_event and prior.organisation_id = p_organisation and prior.actor_id = auth.uid()
          and prior.registration_id = p_registration and prior.invited_player_id = p_player
          and private.host_directory_invite_link_current(prior) then
            return prior.response;
        end if;
        raise exception 'The saved invitation is stale or belongs to a different entry.' using errcode = '40001';
    end if;
    issued_at := ('x'||left(p_review_token,8))::bit(32)::bigint;
    if issued_at > requested_at or requested_at-issued_at > 300 then
        raise exception 'The invitation review expired. Review the entry again.' using errcode = '40001';
    end if;
    plan := private.host_directory_invite_plan(p_event,p_organisation,p_registration,p_player,issued_at);
    if plan#>>'{scope,reviewToken}' is distinct from p_review_token then
        raise exception 'The reviewed entry, player or fee changed. Review the invitation again.' using errcode = '40001';
    end if;

    select * into strict entry from public.event_registrations r where r.id = p_registration and r.event_id = p_event;
    select * into strict division from public.tournament_divisions d where d.id = (plan#>>'{scope,divisionId}')::uuid and d.event_id = p_event;
    candidate_email := plan->>'recipientEmail';
    candidate_name := plan#>>'{scope,invitedPlayerName}';
    select coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) into roster from public.event_registrations r
      where r.event_id = p_event and (r.division_id = division.id or (r.division_id is null and r.division = division.name));
    old_places := private.count_registration_places(roster);

    update public.event_registrations r set division = '__archived__/'||r.id,division_id = null
      where r.event_id = p_event and r.status = 'withdrawn' and lower(btrim(r.email)) = candidate_email
        and (r.division_id = division.id or (r.division_id is null and lower(btrim(r.division)) = lower(btrim(division.name))));
    -- Link the new row toward the existing solo on insert. The shared capacity
    -- trigger already counts this one-way link as one place for both players.
    insert into public.event_registrations (
        id,event_id,division_id,division,email,full_name,partner_email,partner_name,partner_payment_status,
        status,payment_status,payment_method,registered_by,pay_token,is_test
    ) values (
        invited_id,p_event,division.id,division.name,candidate_email,candidate_name,lower(btrim(entry.email)),btrim(entry.full_name),
        case when entry.payment_status = 'paid' then 'paid' else 'pending' end,'registered','pending',null,
        lower(btrim(entry.email)),invite_token,coalesce(entry.is_test,false)
    ) returning * into invited;
    update public.event_registrations r set partner_email = invited.email,partner_name = invited.full_name,partner_payment_status = 'pending'
      where r.id = entry.id and r.event_id = p_event returning * into saved_entry;
    if saved_entry.id is distinct from entry.id
      or (saved_entry.payment_status,saved_entry.payment_method,saved_entry.pay_token,saved_entry.division_id,saved_entry.division)
        is distinct from (entry.payment_status,entry.payment_method,entry.pay_token,entry.division_id,entry.division)
      or invited.id is distinct from invited_id or invited.pay_token is distinct from invite_token
      or invited.payment_status is distinct from 'pending' or invited.division_id is distinct from division.id
      or lower(btrim(invited.email)) is distinct from candidate_email then
        raise exception 'The exact partner entry could not be saved.' using errcode = '40001';
    end if;

    select coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) into roster from public.event_registrations r
      where r.event_id = p_event and (r.division_id = division.id or (r.division_id is null and r.division = division.name));
    if private.count_registration_places(roster) is distinct from old_places then
        raise exception 'This pair would change the number of reserved division places.' using errcode = '40001';
    end if;
    response := plan->'scope'||jsonb_build_object('invited',true,'invitedRegistrationId',invited_id);
    insert into private.host_directory_invites (
        review_token,event_id,organisation_id,division_id,registration_id,invited_registration_id,
        invited_player_id,actor_id,recipient_email,teammate_email,payment_token_digest,is_test,response
    ) values (
        p_review_token,p_event,p_organisation,division.id,entry.id,invited_id,
        p_player,auth.uid(),candidate_email,lower(btrim(entry.email)),sha256(uuid_send(invite_token)),coalesce(entry.is_test,false),response
    ) returning * into prior;
    if not private.host_directory_invite_link_current(prior) then
        raise exception 'The saved entries were not linked exactly as reviewed.' using errcode = '40001';
    end if;
    insert into public.event_activity_log(event_id,actor_email,actor_role,action,category,summary,details)
    values(p_event,auth.email(),'ORGANISER','admin.partner_invited','REGISTRATION','Invited a directory player to join a solo entry',
        jsonb_build_object('registration_id',entry.id,'invited_registration_id',invited_id,'division_id',division.id,'player_id',p_player));
    update public.draws d set scoring_rules = coalesce(d.scoring_rules,'{}')||'{"host_directory_invite_roster_stale":true}'::jsonb,
      updated_at = clock_timestamp()
      where d.event_id = p_event and d.division_id = division.id and d.status = 'draft';
    return response;
end
$$;

create function private.guard_host_directory_invite_draft()
returns trigger language plpgsql set search_path = '' as $$
begin
    return private.guard_host_draft_roster(old,new,'host_directory_invite_roster_stale');
end
$$;
create trigger guard_host_directory_invite_draft before update of status,published_at,scoring_rules,generated_at on public.draws
for each row execute function private.guard_host_directory_invite_draft();

create function public.read_host_directory_invite_for_entry(p_event bigint,p_organisation uuid,p_registration uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
    perform private.host_division_move_scope(p_event,p_organisation,false);
    return (
        select invite.response from private.host_directory_invites invite
        where invite.event_id = p_event and invite.organisation_id = p_organisation and invite.actor_id = auth.uid()
          and p_registration in (invite.registration_id,invite.invited_registration_id)
          and private.host_directory_invite_link_current(invite)
        order by invite.created_at desc,invite.id limit 1
    );
end
$$;

create function private.host_directory_invite_sendable(p_invite private.host_directory_invites)
returns boolean language sql stable set search_path = '' as $$
    select p_invite.created_at > clock_timestamp()-interval '23 hours'
      and private.host_directory_invite_link_current(p_invite) and exists (
          select from public.calendar c
          join public.tournament_divisions d on d.id = p_invite.division_id and d.event_id = c.id
          join public.event_registrations r on r.id = p_invite.invited_registration_id and r.event_id = c.id
          join public.players player on player.id = p_invite.invited_player_id
          where c.id = p_invite.event_id and c.organisation_id = p_invite.organisation_id
            and private.host_directory_invite_event(c) and d.is_active is distinct from false
            and d.cancelled_at is null and (d.entries_close_at is null or d.entries_close_at > clock_timestamp())
            and sha256(uuid_send(r.pay_token)) = p_invite.payment_token_digest and r.payment_status in ('pending','unpaid','failed')
            and r.refunded_at is null and coalesce(r.refund_amount,0) = 0
            and player.approved is true and player.account_type = 'player'
            and lower(btrim(player.email)) = p_invite.recipient_email
            and private.current_entry_fee(c.id,d.id,d.name)*100 = (p_invite.response->>'amountCents')::numeric
      )
$$;

create function private.host_directory_invite_state(p_invite private.host_directory_invites)
returns text language sql stable set search_path = '' as $$
    select case
        when p_invite.delivery_state in ('sent','simulated','needs_review') then p_invite.delivery_state
        when p_invite.delivery_state = 'sending' and p_invite.claim_expires_at <= clock_timestamp()
            then 'needs_review'
        when not private.host_directory_invite_sendable(p_invite) then 'needs_review'
        else 'pending'
    end
$$;

create function private.host_directory_invite_status(p_invite private.host_directory_invites,p_state text)
returns jsonb language sql immutable set search_path = '' as $$
    select jsonb_build_object('eventId',p_invite.event_id::text,'organisationId',p_invite.organisation_id,
        'reviewToken',p_invite.review_token,'state',p_state,
        'accepted',case when p_state = 'sent' then 1 else 0 end,
        'pending',case when p_state = 'pending' then 1 else 0 end)
$$;

create function public.read_host_directory_invite_status(p_event bigint,p_organisation uuid,p_review_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    invite private.host_directory_invites;
begin
    perform private.host_division_move_scope(p_event,p_organisation,false);
    select * into invite from private.host_directory_invites i where i.review_token = p_review_token
      and i.event_id = p_event and i.organisation_id = p_organisation and i.actor_id = auth.uid();
    if not found then
        raise exception 'This invitation is unavailable to the current organiser.' using errcode = '42501';
    end if;
    return private.host_directory_invite_status(invite,private.host_directory_invite_state(invite));
end
$$;

create function private.host_directory_invite_delivery_actor(p_event bigint,p_organisation uuid,p_actor uuid,p_session uuid)
returns boolean language sql stable set search_path = '' as $$
    select exists (
        select from public.calendar event
        join public.organisations org on org.id = event.organisation_id and org.status = 'approved'
        join public.organisation_members member on member.organisation_id = org.id and member.role in ('owner','admin')
        join auth.users actor on actor.id = p_actor and lower(btrim(actor.email)) = lower(btrim(member.user_email))
        join auth.sessions session on session.id = p_session and session.user_id = actor.id
        where event.id = p_event and event.organisation_id = p_organisation
          and private.reviewed_platform_move_event(event)
          and actor.deleted_at is null and not coalesce(actor.is_anonymous,false)
          and (actor.banned_until is null or actor.banned_until < now())
          and (session.not_after is null or session.not_after > now())
    )
$$;

create function public.claim_host_directory_invite_email(
    p_event bigint,p_organisation uuid,p_review_token text,p_actor uuid,p_session uuid
)
returns jsonb language plpgsql security definer set search_path = '' set lock_timeout = '3s' as $$
declare
    invite private.host_directory_invites;
    status text;
    details jsonb;
begin
    if not private.host_directory_invite_delivery_actor(p_event,p_organisation,p_actor,p_session) then
        raise exception 'A current approved host is required to send this invitation.' using errcode = '42501';
    end if;
    perform 1 from public.calendar where id = p_event and organisation_id = p_organisation for share nowait;
    select * into invite from private.host_directory_invites i
      where i.review_token = p_review_token and i.event_id = p_event and i.organisation_id = p_organisation and i.actor_id = p_actor
      for update;
    if not found then
        raise exception 'This invitation is unavailable to the current organiser.' using errcode = '42501';
    end if;
    status := private.host_directory_invite_state(invite);
    if status <> 'pending' or invite.delivery_state = 'sending' then
        return private.host_directory_invite_status(invite,status);
    end if;

    select jsonb_build_object('id',invite.id,'to',invite.recipient_email,'isTest',invite.is_test,
        'playerName',invite.response->>'invitedPlayerName','partnerName',invite.response->>'playerName',
        'eventName',coalesce(nullif(btrim(c.event_name),''),'your 4M tournament'),'division',invite.response->>'division',
        'amountCents',invite.response->'amountCents','paymentToken',r.pay_token)
    into details from public.event_registrations r join public.calendar c on c.id = r.event_id
      where r.id = invite.invited_registration_id and r.event_id = p_event and c.organisation_id = p_organisation
        and sha256(uuid_send(r.pay_token)) = invite.payment_token_digest;
    if details is null or details->>'paymentToken' is null then
        return private.host_directory_invite_status(invite,'needs_review');
    end if;
    update private.host_directory_invites set delivery_state = 'sending',claim_id = gen_random_uuid(),
      claim_session_id = p_session,claim_expires_at = clock_timestamp()+interval '2 minutes',delivery_updated_at = clock_timestamp()
      where id = invite.id returning * into invite;
    return private.host_directory_invite_status(invite,'claimed')
      ||jsonb_build_object('claimId',invite.claim_id,'notice',details);
end
$$;

create function public.finish_host_directory_invite_email(
    p_id uuid,p_claim uuid,p_actor uuid,p_session uuid,p_state text,p_provider_id text default null
)
returns boolean language plpgsql security definer set search_path = '' set lock_timeout = '3s' as $$
declare
    invite private.host_directory_invites;
begin
    if p_state is null or p_state not in ('sent','pending','simulated','needs_review')
      or (p_state = 'sent' and coalesce(p_provider_id,'') !~ '^[A-Za-z0-9_-]{1,128}$')
      or (p_state <> 'sent' and p_provider_id is not null) then
        return false;
    end if;
    select * into invite from private.host_directory_invites i where i.id = p_id and i.actor_id = p_actor
      and i.claim_id = p_claim and i.claim_session_id = p_session for update;
    if not found then return false; end if;
    if invite.delivery_state = p_state and invite.provider_id is not distinct from p_provider_id then return true; end if;
    if invite.delivery_state <> 'sending' then return false; end if;
    update private.host_directory_invites set delivery_state = p_state,provider_id = p_provider_id,
        delivery_updated_at = clock_timestamp() where id = invite.id;
    return true;
end
$$;

revoke all on function private.host_directory_invite_event(public.calendar),
    private.host_directory_invite_solo(bigint,uuid,uuid,boolean),
    private.host_directory_invite_candidate(bigint,uuid,text,text,public.players),
    private.host_directory_invite_checkout(bigint,public.tournament_divisions,public.event_registrations,text),
    private.host_directory_invite_plan(bigint,uuid,uuid,bigint,bigint),
    private.host_directory_invite_link_current(private.host_directory_invites),
    private.guard_host_directory_invite_draft(),
    private.host_directory_invite_sendable(private.host_directory_invites),
    private.host_directory_invite_state(private.host_directory_invites),
    private.host_directory_invite_status(private.host_directory_invites,text),
    private.host_directory_invite_delivery_actor(bigint,uuid,uuid,uuid),
    public.host_directory_invites_available(bigint,uuid),
    public.search_host_directory_invite_players(bigint,uuid,uuid,text),
    public.review_host_directory_invite(bigint,uuid,uuid,bigint),
    public.confirm_host_directory_invite(bigint,uuid,uuid,bigint,text),
    public.read_host_directory_invite_for_entry(bigint,uuid,uuid),
    public.read_host_directory_invite_status(bigint,uuid,text),
    public.claim_host_directory_invite_email(bigint,uuid,text,uuid,uuid),
    public.finish_host_directory_invite_email(uuid,uuid,uuid,uuid,text,text)
    from public,anon,authenticated,service_role;
grant execute on function public.host_directory_invites_available(bigint,uuid),
    public.search_host_directory_invite_players(bigint,uuid,uuid,text),
    public.review_host_directory_invite(bigint,uuid,uuid,bigint),
    public.confirm_host_directory_invite(bigint,uuid,uuid,bigint,text),
    public.read_host_directory_invite_for_entry(bigint,uuid,uuid),
    public.read_host_directory_invite_status(bigint,uuid,text) to authenticated;
grant execute on function public.claim_host_directory_invite_email(bigint,uuid,text,uuid,uuid),
    public.finish_host_directory_invite_email(uuid,uuid,uuid,uuid,text,text) to service_role;

notify pgrst,'reload schema';
commit;
