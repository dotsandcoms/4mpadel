begin;
set local lock_timeout = '3s';

create table private.host_registration_withdrawals (
    review_token text primary key check (review_token ~ '^[0-9a-f]{64}$'),
    operation_id uuid not null unique default gen_random_uuid(),
    event_id bigint not null references public.calendar(id) on delete cascade,
    organisation_id uuid not null,
    actor_id uuid not null,
    registration_ids uuid[] not null check (cardinality(registration_ids) between 1 and 2),
    mode text not null check (mode in ('no_refund','cash_refund','refund')),
    reviewed_entries jsonb not null,
    withdrawn_at timestamptz not null default clock_timestamp(),
    processing_at timestamptz,
    response jsonb
);
alter table private.host_registration_withdrawals enable row level security;
revoke all on private.host_registration_withdrawals from public,anon,authenticated,service_role;

-- Reserve one reviewed gateway claim per sole-cover original charge before a
-- provider call, including across different organiser withdrawal requests.
create unique index reviewed_host_withdrawal_payment_claims on public.payment_refunds(paystack_reference)
    where metadata ? 'host_withdrawal_operation_id' and metadata->>'method' = 'paystack';

create function public.host_registration_withdrawal_available(p_event bigint,p_organisation uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
    perform private.host_division_move_scope(p_event,p_organisation,false);
    return true;
exception when insufficient_privilege then return false;
end $$;

create function private.plan_host_registration_withdrawal(
    p_organisation uuid,p_event bigint,p_entries uuid[],p_mode text,p_issued_at bigint
) returns jsonb language plpgsql set search_path = '' as $$
declare
    host_event public.calendar;
    division public.tournament_divisions;
    first_entry public.event_registrations;
    second_entry public.event_registrations;
    reviewed jsonb;
    display_rows jsonb;
    row_versions jsonb;
    drafts jsonb;
    receipt_versions jsonb;
    legacy_draft boolean;
    token text;
begin
    if p_mode is null or p_mode not in ('no_refund','cash_refund','refund') or p_entries is null
      or array_ndims(p_entries) is distinct from 1 or array_lower(p_entries,1) is distinct from 1
      or cardinality(p_entries) not between 1 and 2 or array_position(p_entries,null) is not null
      or cardinality(p_entries) <> (select count(distinct id) from unnest(p_entries) ids(id)) then
        raise exception 'Choose one solo entry or both members of one team and a refund option.' using errcode = '22023';
    end if;

    perform private.host_division_move_scope(p_event,p_organisation,false);
    select * into first_entry from public.event_registrations where id = p_entries[1] and event_id = p_event;
    select * into strict division from public.tournament_divisions where event_id = p_event
        and (id = first_entry.division_id or (first_entry.division_id is null and name = first_entry.division));

    if not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0))
      or not pg_try_advisory_xact_lock(hashtextextended(division.id::text,0))
      or not pg_try_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0)) then
        raise exception 'Another tournament change is in progress. Review entries again.' using errcode = '55P03';
    end if;
    host_event := private.host_division_move_scope(p_event,p_organisation,true);
    select d.* into division from public.tournament_divisions d where d.id = division.id and d.event_id = p_event for update nowait;
    if division.id is null or division.cancelled_at is not null or division.is_active is false then
        raise exception 'The selected division is no longer available.' using errcode = '40001';
    end if;
    if p_mode = 'refund' and (to_jsonb(host_event)->>'paystack_subaccount_checkout')::boolean is true
      and public.paystack_split_staff_permission(p_event,auth.email()) is distinct from true then
        raise exception 'The approved Paystack route requires separate Finance review.' using errcode = '42501';
    end if;
    drafts := private.host_division_move_draws_clear(host_event,array[division.id]);
    if to_regclass('public.tournament_draws') is not null then
        execute 'select exists(select from public.tournament_draws where division_id = $1)' into legacy_draft using division.id;
        if legacy_draft then raise exception 'Resolve the legacy draw before withdrawing entries.' using errcode = '40001'; end if;
    end if;
    perform 1 from public.event_registrations where event_id = p_event order by id for update;
    select * into first_entry from public.event_registrations where id = p_entries[1] and event_id = p_event;
    select * into second_entry from public.event_registrations where id = p_entries[2] and event_id = p_event;

    select jsonb_agg(jsonb_build_object('id',r.id,'event_id',r.event_id,'email',r.email,'full_name',r.full_name,
      'division',r.division,'division_id',r.division_id,'payment_status',r.payment_status,'status',r.status,
      'is_test',coalesce(r.is_test,false)) order by selected.ordinal),
      jsonb_agg(jsonb_build_object('id',r.id,'name',coalesce(nullif(btrim(r.full_name),''),'Player'),
        'division',r.division,'paymentStatus',r.payment_status) order by selected.ordinal),
      jsonb_agg(r.xmin::text order by selected.ordinal)
    into reviewed,display_rows,row_versions
    from unnest(p_entries) with ordinality selected(id,ordinal)
    join public.event_registrations r on r.id = selected.id and r.event_id = p_event
    where r.status = 'registered' and nullif(btrim(r.email),'') is not null and r.division = division.name
      and (r.division_id = division.id or r.division_id is null)
      and r.withdrawn_at is null and r.refunded_at is null and coalesce(r.refund_amount,0) = 0
      and coalesce(r.payment_status,'') not in ('refunded','partially_refunded');
    if jsonb_array_length(reviewed) is distinct from cardinality(p_entries) then
        raise exception 'The reviewed entries changed or no longer share an active division.' using errcode = '40001';
    end if;

    if (cardinality(p_entries) = 1 and (nullif(btrim(first_entry.partner_email),'') is not null
          or nullif(btrim(first_entry.partner_name),'') is not null))
      or (cardinality(p_entries) = 2 and (lower(btrim(first_entry.email)) = lower(btrim(second_entry.email))
          or lower(btrim(first_entry.partner_email)) is distinct from lower(btrim(second_entry.email))
          or lower(btrim(second_entry.partner_email)) is distinct from lower(btrim(first_entry.email))
          or coalesce(first_entry.is_test,false) <> coalesce(second_entry.is_test,false)))
      or exists (
        select from public.event_registrations r
        join public.event_registrations member on member.id = any(p_entries)
        where r.event_id = p_event and r.status = 'registered' and not (r.id = any(p_entries))
          and (r.division_id = division.id or (r.division_id is null and r.division = division.name))
          and lower(btrim(member.email)) in (lower(btrim(r.email)),lower(btrim(r.partner_email)))
    ) then
        raise exception 'Select both registrations for the exact team, or choose an unpaired entry.' using errcode = '40001';
    end if;

    if exists (
        select from private.event_checkout_holds hold
        join public.event_registrations member on member.id = any(p_entries)
        where hold.event_id = p_event and hold.state = 'active' and hold.expires_at > clock_timestamp()
          and (hold.division_id = division.id or (hold.division_id is null and hold.division = division.name))
          and lower(btrim(member.email)) in (lower(btrim(hold.email)),lower(btrim(hold.owner_email)))
    ) or exists (
        select from public.payments payment
        join public.event_registrations member on member.id = any(p_entries)
        where payment.event_id = p_event and payment.payment_type = 'event_entry_fee'
          and payment.status in ('pending','processing') and payment.payment_method = 'paystack'
          and coalesce(payment.is_test,false) = coalesce(member.is_test,false)
          and (payment.metadata->>'registration_id' = member.id::text or exists (
            select from private.host_division_move_checkout_contacts(p_event,payment.metadata) contact
            where contact.event_key = p_event::text and contact.email = lower(btrim(member.email))
              and (contact.division_key = division.id::text or contact.division_name = lower(btrim(division.name)))
          ))
    ) then
        raise exception 'A payment for this entry is still open. Resolve it before withdrawing the entry.' using errcode = '40001';
    end if;

    if p_mode <> 'no_refund' then
        with receipts as (
            select p.id,encode(sha256(convert_to(to_jsonb(p)::text,'UTF8')),'hex') as version
            from public.payments p where p.event_id = p_event and (
                p.metadata->>'registration_id' in (select id::text from unnest(p_entries) ids(id))
                or exists (select from private.verified_payment_entry_transfers t where t.payment_id = p.id
                    and t.event_id = p_event and t.registration_id = any(p_entries))
                or exists (
                    select from private.host_division_move_checkout_contacts(p_event,p.metadata) c
                    join public.event_registrations m on m.id = any(p_entries) and lower(btrim(m.email)) = c.email
                    where c.event_key = p_event::text and (c.division_key = division.id::text or c.division_name = lower(btrim(division.name)))
                )
            ) order by p.id for share nowait
        )
        select jsonb_agg(jsonb_build_array(p.id,p.version,(select jsonb_agg(jsonb_build_array(f.id,f.status,f.amount,f.xmin::text) order by f.id)
            from public.payment_refunds f where f.payment_id = p.id)) order by p.id) into receipt_versions from receipts p;
    end if;

    token := private.host_division_move_token(p_issued_at,jsonb_build_array('host-withdrawal',auth.uid(),p_event,p_organisation,
        p_entries,p_mode,host_event.event_status,division.id,division.name,row_versions,reviewed,drafts,receipt_versions));
    return jsonb_build_object('eventId',p_event::text,'organisationId',p_organisation::text,'entries',display_rows,
      'reviewToken',token,'mode',p_mode,'privateEntries',reviewed,'divisionId',division.id);
exception when no_data_found or too_many_rows then
    raise exception 'The selected entry no longer identifies one current division.' using errcode = '40001';
end $$;

create function public.review_host_registration_withdrawal(p_organisation uuid,p_event bigint,p_entries uuid[],p_mode text)
returns jsonb language sql security definer set search_path = '' set lock_timeout = '3s' as $$
    select private.plan_host_registration_withdrawal(p_organisation,p_event,p_entries,p_mode,
        floor(extract(epoch from clock_timestamp()))::bigint) - array['privateEntries','divisionId']
$$;

create function private.host_registration_withdrawal_response(p_row private.host_registration_withdrawals)
returns jsonb language sql stable set search_path = '' as $$
    with refund_result as (
        select count(*) > 0 as has_refunds, bool_and(r.status = 'processed') as settled,
            bool_or(r.status in ('failed','needs_attention')) as needs_review,
            coalesce(sum(r.amount) filter (where r.status = 'processed'),0) as refunded
        from public.payment_refunds r where r.event_registration_id = any(p_row.registration_ids)
          and r.metadata->>'host_withdrawal_operation_id' = p_row.operation_id::text
    )
    select case when p_row.response->>'state' = 'processing' and result.has_refunds then
        p_row.response||jsonb_build_object('state',case when result.needs_review then 'needs_review'
            when result.settled then 'completed' else 'processing' end,'totalRefunded',result.refunded,
            'warnings',case when result.needs_review then '["Finance needs to check a saved refund attempt."]'::jsonb else '[]'::jsonb end)
      else coalesce(p_row.response,jsonb_build_object('eventId',p_row.event_id::text,'organisationId',p_row.organisation_id::text,
        'entries',p_row.registration_ids,'state',case when coalesce(p_row.processing_at,p_row.withdrawn_at) < now()-interval '5 minutes' then 'needs_review' else 'processing' end,
        'totalRefunded',0,'warnings',case when coalesce(p_row.processing_at,p_row.withdrawn_at) < now()-interval '5 minutes'
            then '["The roster was updated. Finance needs to check the saved refund attempt."]'::jsonb else '[]'::jsonb end)) end
    from refund_result result
$$;

create function public.confirm_host_registration_withdrawal(
    p_organisation uuid,p_event bigint,p_entries uuid[],p_mode text,p_review_token text
) returns jsonb language plpgsql security definer set search_path = '' set lock_timeout = '3s' as $$
declare
    prior private.host_registration_withdrawals;
    plan jsonb;
    issued_at bigint;
    current_epoch bigint := floor(extract(epoch from clock_timestamp()))::bigint;
    entry_count integer;
    selected_division_id uuid;
begin
    if coalesce(p_review_token,'') !~ '^[0-9a-f]{64}$' then
        raise exception 'Review the exact registrations before withdrawing them.' using errcode = '22023';
    end if;
    perform private.host_division_move_scope(p_event,p_organisation,false);
    if not pg_try_advisory_xact_lock(hashtextextended('host-withdraw-review:'||p_review_token,0)) then
        raise exception 'This withdrawal is being confirmed. Check again shortly.' using errcode = '55P03';
    end if;
    select * into prior from private.host_registration_withdrawals where review_token = p_review_token;
    if found then
        if prior.event_id = p_event and prior.organisation_id = p_organisation and prior.actor_id = auth.uid()
          and prior.registration_ids = p_entries and prior.mode = p_mode then
            return private.host_registration_withdrawal_response(prior);
        end if;
        raise exception 'This review belongs to a different withdrawal.' using errcode = '40001';
    end if;
    issued_at := ('x'||left(p_review_token,8))::bit(32)::bigint;
    if issued_at > current_epoch or current_epoch-issued_at > 300 then
        raise exception 'The review expired. Review the entries again.' using errcode = '40001';
    end if;
    plan := private.plan_host_registration_withdrawal(p_organisation,p_event,p_entries,p_mode,issued_at);
    if plan->>'reviewToken' is distinct from p_review_token then
        raise exception 'The reviewed entries changed. Review the withdrawal again.' using errcode = '40001';
    end if;

    update public.event_registrations set status = 'withdrawn', withdrawn_at = clock_timestamp()
      where event_id = p_event and id = any(p_entries) and status = 'registered';
    get diagnostics entry_count = row_count;
    if entry_count <> cardinality(p_entries) then
        raise exception 'The reviewed entries changed. Review the withdrawal again.' using errcode = '40001';
    end if;
    selected_division_id := (plan->>'divisionId')::uuid;
    update public.draws d set scoring_rules = coalesce(d.scoring_rules,'{}')||'{"host_registration_withdrawal_roster_stale":true}'::jsonb,
        updated_at = clock_timestamp()
      where d.event_id = p_event and d.division_id = selected_division_id and d.status = 'draft';
    insert into public.event_activity_log(event_id,actor_email,actor_role,action,category,summary,details)
      values(p_event,auth.email(),'ORGANISER','admin.removed','REGISTRATION','Organiser withdrew reviewed entries.',
        jsonb_build_object('registration_ids',p_entries,'division_id',selected_division_id,'mode',p_mode));
    insert into private.host_registration_withdrawals(review_token,event_id,organisation_id,actor_id,registration_ids,mode,reviewed_entries,response)
      values(p_review_token,p_event,p_organisation,auth.uid(),p_entries,p_mode,plan->'privateEntries',case when p_mode = 'no_refund'
        then jsonb_build_object('eventId',p_event::text,'organisationId',p_organisation::text,'entries',p_entries,
          'state','completed','totalRefunded',0,'warnings','[]'::jsonb) end) returning * into prior;
    return private.host_registration_withdrawal_response(prior);
end $$;

create function private.host_draft_roster_digest(p_draw public.draws)
returns text language sql stable set search_path = '' as $$
    select encode(sha256(convert_to(jsonb_build_array(
        (select jsonb_agg(e.source_registration_id order by e.source_registration_id)
            from public.draw_entries e where e.draw_id = p_draw.id),
        (select jsonb_agg(r->>'id' order by r->>'id') from jsonb_array_elements(case when
            jsonb_typeof(p_draw.scoring_rules#>'{americano,players}') = 'array'
            then p_draw.scoring_rules#>'{americano,players}' else '[]'::jsonb end) r)
    )::text,'UTF8')),'hex')
$$;

create function private.host_draft_roster_current(p_draw public.draws)
returns boolean language plpgsql stable set search_path = '' as $$
declare
    rotation jsonb := p_draw.scoring_rules->'americano';
begin
    if rotation is not null then
        if to_regprocedure('private.draw_rules_with_saved_roster(uuid,jsonb)') is not null then
            execute 'select private.draw_rules_with_saved_roster($1,$2)->''americano''' into rotation using p_draw.id,p_draw.scoring_rules;
        end if;
        return case when jsonb_typeof(rotation->'players') = 'array' and jsonb_typeof(rotation->'fixtures') = 'array' then
            jsonb_array_length(rotation->'players') >= 4 and jsonb_array_length(rotation->'fixtures') > 0
            and jsonb_array_length(rotation->'players') = (select count(distinct p->>'id') from jsonb_array_elements(rotation->'players') p)
            and not exists (select from jsonb_array_elements(rotation->'players') player
                where not exists (select from public.event_registrations r where r.event_id = p_draw.event_id
                    and r.division_id = p_draw.division_id and r.status = 'registered'
                    and (r.id::text = player->>'id' or (r.id::text||':partner' = player->>'id' and r.partner_email is not null))))
            and not exists (select from jsonb_array_elements(rotation->'fixtures') fixture
                cross join lateral jsonb_array_elements((fixture->'one')||(fixture->'two')) participant
                where not exists (select from jsonb_array_elements(rotation->'players') player where player->'id' = participant))
        else false end;
    end if;
    return exists (select from public.draw_entries e where e.draw_id = p_draw.id) and not exists (
        select from public.draw_entries e left join public.event_registrations r on r.id = e.source_registration_id
            and r.event_id = p_draw.event_id and r.division_id = p_draw.division_id and r.status = 'registered'
        where e.draw_id = p_draw.id and (r.id is null or (to_jsonb(e)->>'player_two_name' is not null
            and lower(btrim(to_jsonb(e)->>'player_two_name')) is distinct from lower(btrim(r.partner_name))))
    );
end $$;

-- A target draft may still contain a perfectly valid subset of registrations
-- after a player arrives. Require a fresh authoritative included roster for it.
create function private.host_draft_has_current_confirmation(p_draw public.draws)
returns boolean language plpgsql stable set search_path = '' as $$
declare
    valid boolean;
    rotation jsonb := p_draw.scoring_rules->'americano';
begin
    if to_regclass('public.tournament_confirmations') is null or to_regprocedure('public.tm_player_fingerprint(uuid)') is null then
        return false;
    end if;
    if rotation is not null and to_regprocedure('private.draw_rules_with_saved_roster(uuid,jsonb)') is not null then
        execute 'select private.draw_rules_with_saved_roster($1,$2)->''americano''' into rotation using p_draw.id,p_draw.scoring_rules;
    end if;
    execute $verify$
        select exists (
            select from public.tournament_confirmations c where c.event_id = ($1).event_id and c.division_id = ($1).division_id
              and c.players_confirmed_at is not null and c.players_fingerprint = public.tm_player_fingerprint(c.division_id)
              and c.revision::text = ($1).scoring_rules->>'preparation_revision'
              and (with included as (
                    select r.*
                    from public.event_registrations r where r.event_id = c.event_id and r.division_id = c.division_id
                      and r.status = 'registered' and not (coalesce(c.review->'excluded','[]') ? r.id::text)
                ), teams as (
                    select r.id,jsonb_build_array(least(lower(btrim(r.email)),lower(btrim(r.partner_email))),
                        greatest(lower(btrim(r.email)),lower(btrim(r.partner_email))))::text team
                    from included r
                )
                select case
                    when $2 is null then
                        (select count(distinct team) from teams) = (select count(*) from public.draw_entries where draw_id = ($1).id)
                        and (select array_agg(distinct team order by team) from teams) is not distinct from (
                            select array_agg(t.team order by t.team) from public.draw_entries e join teams t on t.id = e.source_registration_id
                            where e.draw_id = ($1).id)
                    when $2->>'variant' = 'team' then (
                        select array_agg(distinct email order by email) from (
                            select lower(btrim(r.email)) email from included r
                            union all select lower(btrim(r.partner_email)) from included r
                        ) included_players
                    ) is not distinct from (
                        select array_agg(email order by email) from (
                            select case when p->>'id' = r.id::text then lower(btrim(r.email)) else lower(btrim(r.partner_email)) end email
                            from jsonb_array_elements($2->'players') p
                            join included r on r.id::text = replace(p->>'id',':partner','')
                        ) saved_players
                    )
                    else (
                        select array_agg(distinct player_key order by player_key) from (
                            select coalesce('player:'||(to_jsonb(r)->>'player_id'),lower(btrim(r.email)),r.id::text) player_key
                            from included r where r.payment_status = 'paid' or nullif(btrim(c.review->'exceptions'->>r.id::text),'') is not null
                        ) included_players
                    ) is not distinct from (
                        select array_agg(player_key order by player_key) from (
                            select coalesce('player:'||(to_jsonb(r)->>'player_id'),lower(btrim(r.email)),r.id::text) player_key
                            from jsonb_array_elements($2->'players') p join included r on r.id::text = p->>'id'
                            where r.payment_status = 'paid' or nullif(btrim(c.review->'exceptions'->>r.id::text),'') is not null
                        ) saved_players
                    ) and jsonb_array_length($2->'players') = (
                        select count(*) from jsonb_array_elements($2->'players') p join included r on r.id::text = p->>'id'
                        where r.payment_status = 'paid' or nullif(btrim(c.review->'exceptions'->>r.id::text),'') is not null
                    )
                end
              )
        )
    $verify$ into valid using p_draw,rotation;
    return valid;
end $$;

create function private.guard_host_draft_roster(p_old public.draws,p_new public.draws,p_key text)
returns public.draws language plpgsql set search_path = '' as $$
declare
    digest_key text := p_key||'_digest';
    original_digest text := p_old.scoring_rules->>digest_key;
begin
    if p_old.scoring_rules->p_key = 'true'::jsonb and (p_new.status in ('published','in_progress','completed')
        or p_new.published_at is distinct from p_old.published_at) then
        if original_digest is null or private.host_draft_roster_current(p_old) is distinct from true
            or (p_key = 'host_division_move_roster_stale' and private.host_draft_has_current_confirmation(p_old) is distinct from true)
            or (p_key <> 'host_division_move_roster_stale' and private.host_draft_roster_digest(p_old) = original_digest
                and private.host_draft_has_current_confirmation(p_old) is distinct from true) then
            raise exception 'The entry list changed. Regenerate the draw before publishing.' using errcode = '40001';
        end if;
        p_new.scoring_rules := coalesce(p_new.scoring_rules,'{}')-array[p_key,digest_key];
    elsif p_old.scoring_rules->p_key = 'true'::jsonb or p_new.scoring_rules->p_key = 'true'::jsonb then
        p_new.scoring_rules := coalesce(p_new.scoring_rules,'{}')||jsonb_build_object(p_key,true,digest_key,
            coalesce(original_digest,private.host_draft_roster_digest(p_old)));
    end if;
    return p_new;
end $$;

create or replace function private.guard_host_division_move_draft()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
    return private.guard_host_draft_roster(old,new,'host_division_move_roster_stale');
end $$;

create function private.guard_host_registration_withdrawal_draft()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
    return private.guard_host_draft_roster(old,new,'host_registration_withdrawal_roster_stale');
end $$;
create trigger guard_host_registration_withdrawal_draft before update of status,published_at,scoring_rules,generated_at on public.draws
for each row execute function private.guard_host_registration_withdrawal_draft();

create function public.claim_host_registration_withdrawal_refunds(p_token text,p_actor uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    claim private.host_registration_withdrawals;
begin
    if private.worker_write() is distinct from true then raise insufficient_privilege; end if;
    update private.host_registration_withdrawals c set processing_at = clock_timestamp()
      where c.review_token = p_token and c.actor_id = p_actor and c.processing_at is null and c.response is null
        and c.withdrawn_at > clock_timestamp()-interval '5 minutes'
      returning * into claim;
    if not found then return null; end if;
    return jsonb_build_object('eventId',claim.event_id::text,'organisationId',claim.organisation_id::text,
        'entries',claim.reviewed_entries,'mode',claim.mode,'operationId',claim.operation_id);
end $$;

create function public.finish_host_registration_withdrawal_refunds(p_token text,p_actor uuid,p_state text,p_refunded numeric,p_warnings jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    claim private.host_registration_withdrawals;
begin
    if private.worker_write() is distinct from true then raise insufficient_privilege; end if;
    if p_state is null or p_state not in ('completed','processing','needs_review') or p_refunded is null
      or not (p_refunded between 0 and 999999999.99) or p_refunded <> round(p_refunded,2)
      or jsonb_typeof(p_warnings) is distinct from 'array' or octet_length(p_warnings::text) > 2000 then
        raise exception 'Invalid refund receipt.' using errcode = '22023';
    end if;
    update private.host_registration_withdrawals c set response = jsonb_build_object('eventId',c.event_id::text,
        'organisationId',c.organisation_id::text,'entries',c.registration_ids,'state',p_state,
        'totalRefunded',p_refunded,'warnings',p_warnings)
      where c.review_token = p_token and c.actor_id = p_actor and c.processing_at is not null and c.response is null
      returning * into claim;
    if found and p_state = 'needs_review' then
        insert into public.event_activity_log(event_id,actor_email,actor_role,action,category,summary,details)
          values(claim.event_id,'service-role','SYSTEM','admin.withdrawal_refund_review','FINANCE',
            'Finance needs to check a reviewed withdrawal refund.',jsonb_build_object('registration_ids',claim.registration_ids,
              'operation_id',claim.operation_id,'state',p_state,'mode',claim.mode));
    elsif not found then
        select * into claim from private.host_registration_withdrawals
          where review_token = p_token and actor_id = p_actor and response is not null;
    end if;
    if claim.review_token is null then return null; end if;
    return private.host_registration_withdrawal_response(claim);
end $$;

revoke all on function private.plan_host_registration_withdrawal(uuid,bigint,uuid[],text,bigint),
    private.host_draft_roster_digest(public.draws), private.host_draft_roster_current(public.draws),
    private.host_draft_has_current_confirmation(public.draws),
    private.guard_host_draft_roster(public.draws,public.draws,text),
    private.host_registration_withdrawal_response(private.host_registration_withdrawals), private.guard_host_registration_withdrawal_draft(),
    public.host_registration_withdrawal_available(bigint,uuid), public.review_host_registration_withdrawal(uuid,bigint,uuid[],text),
    public.confirm_host_registration_withdrawal(uuid,bigint,uuid[],text,text),
    public.claim_host_registration_withdrawal_refunds(text,uuid), public.finish_host_registration_withdrawal_refunds(text,uuid,text,numeric,jsonb)
    from public,anon,authenticated,service_role;
grant execute on function public.host_registration_withdrawal_available(bigint,uuid), public.review_host_registration_withdrawal(uuid,bigint,uuid[],text),
    public.confirm_host_registration_withdrawal(uuid,bigint,uuid[],text,text) to authenticated;
grant execute on function public.claim_host_registration_withdrawal_refunds(text,uuid),
    public.finish_host_registration_withdrawal_refunds(text,uuid,text,numeric,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
