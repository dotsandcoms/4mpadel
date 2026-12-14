-- Keep the installed Event Manager ABI. Align the same player's display name
-- and the exact reciprocal partner label without rewriting registration
-- ownership, checkout carts, historical covers, receipts, or refunds.
-- Display labels do not change payment or inventory. Insert an exact
-- pure-name exception into the installed triggers after ordinary checks.
-- Keep separate account maintenance and any newer trigger logic intact.
do $preserve_name_alignment$
declare
    installed text;
    anchor text;
    preserve_names constant text := $guard$
 if tg_op='UPDATE' and (new.full_name,new.partner_name) is distinct from (old.full_name,old.partner_name)
    and (to_jsonb(new)-array['full_name','partner_name']) is not distinct from
        (to_jsonb(old)-array['full_name','partner_name']) then return new; end if;
$guard$;
begin
    installed:=pg_get_functiondef('private.guard_registration_integrity()'::regprocedure);
    anchor:=' -- Partner badges are derived from actual entries for all callers, including workers.';
    if cardinality(string_to_array(installed,anchor))<>2 then
        raise exception 'Registration integrity differs from the reviewed name alignment predecessor.' using errcode='55000';
    end if;
    execute replace(installed,anchor,preserve_names||anchor);

    if to_regprocedure('private.convert_saved_registration_hold()') is not null then
        installed:=pg_get_functiondef('private.convert_saved_registration_hold()'::regprocedure);
        anchor:=$match$ if new.status='registered' then
  update private.event_checkout_holds set state='converted'$match$;
        if cardinality(string_to_array(installed,anchor))<>2 then
            raise exception 'Checkout hold conversion differs from the reviewed name alignment predecessor.' using errcode='55000';
        end if;
        execute replace(installed,anchor,preserve_names||anchor);
    end if;
end
$preserve_name_alignment$;

create function private.registration_alignment_payment_metadata(p_value jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
begin
    if jsonb_typeof(p_value)='string' then
        p_value:=(p_value#>>'{}')::jsonb;
    end if;
    return case when jsonb_typeof(p_value)='object' then p_value else '{}'::jsonb end;
exception when invalid_text_representation then
    return '{}'::jsonb;
end;
$$;

-- Historic multi-line receipts may have no immutable entry share. Mirror
-- the legacy fee fallback only to detect an old/new name-dependent change,
-- after excluding independently priced and otherwise stable receipts.
create function private.registration_alignment_legacy_price_changes(
    p_meta jsonb,p_nested jsonb,p_entry public.event_registrations,p_name text,p_total numeric
) returns boolean language sql stable set search_path = '' as $$
    with sources(data,priority) as (values (p_meta,1),(p_nested,2)),
    covers as (
        select c.value,row_number() over (order by s.priority,c.ordinality) as position
        from sources s cross join lateral jsonb_array_elements(case when jsonb_typeof(s.data->'covers')='array'
            then s.data->'covers' else '[]'::jsonb end) with ordinality c(value,ordinality)
        where c.value->>'type'='entry'
    ), direct_cover as (
        select c.* from covers c where lower(btrim(c.value->>'email'))=lower(btrim(p_entry.email))
            and coalesce(nullif(c.value->>'event_id',''),p_entry.event_id::text)=p_entry.event_id::text
            and (c.value->>'division_id' is null or c.value->>'division_id'=p_entry.division_id::text)
            and (c.value->>'registration_id' is null or c.value->>'registration_id'=p_entry.id::text)
            and (c.value->>'division' is null or c.value->>'division'=p_entry.division)
    ), entry_lines as (
        select l.value->>'label' as label,row_number() over (order by l.ordinality) as position,
            case when (l.value->>'amount') ~ '^[0-9]{1,10}([.][0-9]{1,10})?$'
                then (l.value->>'amount')::numeric end as amount
        from jsonb_array_elements(case when jsonb_typeof(p_meta->'line_items')='array'
            then p_meta->'line_items' else '[]'::jsonb end) with ordinality l(value,ordinality)
        where lower(coalesce(nullif(l.value->>'label',''),l.value->>'type','')) !~ '(license|sapa)'
    ), snapshot_names as (
        select distinct nullif(lower(btrim(r.value->>'full_name')),'') as name
        from sources s cross join lateral jsonb_array_elements(case when jsonb_typeof(s.data->'registration_rows')='array'
            then s.data->'registration_rows' else '[]'::jsonb end) r(value)
        where lower(btrim(r.value->>'email'))=lower(btrim(p_entry.email))
            and r.value->>'division'=p_entry.division
            and coalesce(nullif(r.value->>'event_id',''),p_entry.event_id::text)=p_entry.event_id::text
            and (r.value->>'division_id' is null or r.value->>'division_id'=p_entry.division_id::text)
            and (r.value->>'registration_id' is null or r.value->>'registration_id'=p_entry.id::text)
            and nullif(btrim(r.value->>'full_name'),'') is not null
    ), frozen_names as (
        select n.name from snapshot_names n
        union all
        select lower(btrim(p_meta->>'registrant_name'))
        where not exists(select from snapshot_names)
            and lower(btrim(p_meta->>'registrant_email'))=lower(btrim(p_entry.email))
            and nullif(btrim(p_meta->>'registrant_name'),'') is not null
    ), frozen_lines as (
        select l.amount from entry_lines l cross join frozen_names n
        cross join (values (' — '),(' - ')) delimiter(value)
        where lower(btrim(l.label)) in (
            n.name||delimiter.value||lower(btrim(p_entry.division)),
            lower(btrim(p_entry.division))||delimiter.value||n.name)
    ), division_fee as (
        select case when (p_meta->'division_entry_fees'->>p_entry.division) ~ '^[0-9]{1,10}([.][0-9]{1,10})?$'
            then (p_meta->'division_entry_fees'->>p_entry.division)::numeric end as amount
    ), shared_fallback as (
        select coalesce(
            (select l.amount from entry_lines l join direct_cover c on c.position=l.position
                order by c.position limit 1),
            (select d.amount from division_fee d),
            p_total/greatest((select count(*) from covers),1)
        ) as amount
    ), name_prices as (
        select n.version,coalesce((
            select l.amount from entry_lines l
            cross join lateral (select nullif(lower(btrim(split_part(split_part(l.label,'—',1),' - ',1))),'') as label_name) line
            where (starts_with(n.name,line.label_name) or starts_with(line.label_name,n.name))
                and (nullif(p_entry.division,'') is null or strpos(l.label,p_entry.division)>0)
            order by l.position limit 1
        ),fallback.amount) as amount
        from (values ('old',nullif(lower(btrim(p_entry.full_name)),'')),('new',lower(btrim(p_name)))) n(version,name)
        cross join shared_fallback fallback
    )
    select (p_meta->>'registration_id'=p_entry.id::text or exists(select from direct_cover))
        and (select count(distinct l.amount) from entry_lines l)>1
        and not (
            exists(select from direct_cover c where c.value->>'division'=p_entry.division)
            and (exists(select from division_fee d where d.amount is not null)
                or ((select count(*) from frozen_names)=1 and exists(select from frozen_lines)
                    and (select count(distinct amount)=1 and bool_and(amount is not null) from frozen_lines)))
        )
        and (select p.amount from name_prices p where p.version='old') is distinct from
            (select p.amount from name_prices p where p.version='new')
$$;

create or replace function private.admin_align_registration_profile_name(
    p_event bigint,p_registration uuid,p_player bigint,p_scope text,p_expected jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    event_row public.calendar;
    entry public.event_registrations;
    peer public.event_registrations;
    saved public.event_registrations;
    profile public.players;
    selected_division uuid;
    division_name text;
    division_count integer;
    entry_email text;
    partner_email text;
    team_emails text[];
    related_ids uuid[];
    related_id_text text[];
    team_rows uuid[];
    problem text;
begin
    if auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated'
        or private.permission_actor_active() is distinct from true
        or public.can_manage_event(p_event) is distinct from true then
        raise exception 'Current Event Manager access is required.' using errcode='42501';
    end if;

    -- Share the Tournament Manager and native court lock order, including
    -- on installations where the newer scheduler gateway is still staged.
    if p_event is null or not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0))
        or not pg_try_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0)) then
        raise exception 'The registration or tournament is being updated. Open it again.' using errcode='40001';
    end if;
    perform 1 from auth.users u join auth.sessions s on s.user_id=u.id
        where u.id=auth.uid() and s.id::text=auth.jwt()->>'session_id'
          and (s.not_after is null or s.not_after>clock_timestamp())
        for share of u,s nowait;
    if not found then
        raise exception 'Current Event Manager access is required.' using errcode='42501';
    end if;
    select c.* into event_row from public.calendar c where c.id=p_event and c.is_manual is true
        and (p_scope='all' or p_scope='org:'||c.organisation_id::text or p_scope='club:'||c.club_id::text)
        for update nowait;
    if event_row.id is null or event_row.cancelled_at is not null
        or lower(btrim(coalesce(event_row.event_status,''))) in ('cancelled','canceled','withdrawn','archived')
        or private.permission_actor_active() is distinct from true
        or public.can_manage_event(p_event) is distinct from true then
        raise exception 'Choose an active event in this workspace.' using errcode='42501';
    end if;

    select r.* into entry from public.event_registrations r
        where r.id=p_registration and r.event_id=p_event for update nowait;
    if entry.id is null or entry.status is distinct from 'registered' or entry.withdrawn_at is not null
        or entry.refunded_at is not null or coalesce(entry.refund_amount,0)<>0
        or entry.payment_status='refunded' then
        raise exception 'Choose an active registration in this event.' using errcode='22023';
    end if;
    select p.* into profile from public.players p where p.id=p_player for share nowait;
    entry_email:=nullif(lower(btrim(entry.email)),'');
    partner_email:=nullif(lower(btrim(entry.partner_email)),'');
    if profile.id is null or entry_email is null or nullif(btrim(profile.name),'') is null
        or entry_email is distinct from lower(btrim(profile.email))
        or exists (select from public.players p where p.id<>profile.id and lower(btrim(p.email))=entry_email) then
        raise exception 'A unique player profile with the same email is required.' using errcode='22023';
    end if;
    if jsonb_build_object('entry_name',entry.full_name,'entry_email',entry.email,'profile_name',profile.name,
        'profile_email',profile.email,'division',entry.division,'division_id',entry.division_id)
        is distinct from p_expected then
        raise exception 'The displayed registration or profile changed. Open it again.' using errcode='40001';
    end if;
    if entry.full_name is not distinct from profile.name then
        raise exception 'The registration already matches this profile.' using errcode='22023';
    end if;

    -- Historical manual events can still use a textual division. Resolve it
    -- only when the current tournament gives that label a single identity.
    select count(*),min(v.id::text)::uuid into division_count,selected_division
    from public.tournament_divisions v where v.event_id=p_event
        and (v.id=entry.division_id or (entry.division_id is null
            and nullif(lower(btrim(entry.division)),'')=lower(btrim(v.name))));
    if division_count>1 or (entry.division_id is not null and division_count<>1) then
        raise exception 'Choose an unambiguous division before aligning this registration.' using errcode='22023';
    end if;
    if selected_division is not null then
        select lower(btrim(v.name)) into division_name from public.tournament_divisions v
            where v.id=selected_division and v.event_id=p_event and v.is_active is distinct from false
                and v.cancelled_at is null for share nowait;
        if not found then
            raise exception 'This division is no longer active.' using errcode='22023';
        end if;
    else
        division_name:=nullif(lower(btrim(entry.division)),'');
    end if;
    if partner_email=entry_email then
        raise exception 'Review the linked team before aligning this registration.' using errcode='22023';
    end if;
    team_emails:=array_remove(array[entry_email,partner_email],null);

    select coalesce(array_agg(r.id order by r.id),'{}') into team_rows
    from (
        select r.id from public.event_registrations r
        where r.event_id=p_event and r.id<>entry.id and r.status='registered' and r.withdrawn_at is null
          and (r.division_id=selected_division or (r.division_id is null
                and nullif(lower(btrim(r.division)),'') is not distinct from division_name))
          and (lower(btrim(r.email))=any(team_emails) or lower(btrim(r.partner_email))=entry_email)
        order by r.id for update nowait
    ) r;
    if cardinality(team_rows)>1 then
        raise exception 'Review the linked team before aligning this registration.' using errcode='22023';
    elsif cardinality(team_rows)=1 then
        select r.* into strict peer from public.event_registrations r where r.id=team_rows[1];
        if partner_email is null or lower(btrim(peer.email)) is distinct from partner_email
            or lower(btrim(peer.partner_email)) is distinct from entry_email
            or coalesce(peer.is_test,false) is distinct from coalesce(entry.is_test,false)
            or peer.refunded_at is not null or coalesce(peer.refund_amount,0)<>0
            or peer.payment_status='refunded' then
            raise exception 'Review the linked team before aligning this registration.' using errcode='22023';
        end if;
    end if;
    related_ids:=array_remove(array[entry.id,peer.id],null);
    related_id_text:=array(select id::text from unnest(related_ids) x(id));

    -- Retain the installed restriction on saved draws. Both slots may be
    -- represented by only one draw entry, so check the source and its peer.
    if exists (select from public.draws d where d.event_id=p_event and d.status is distinct from 'archived'
        and (d.division_id=selected_division or exists (select from public.draw_entries de
            where de.draw_id=d.id and de.source_registration_id=any(related_ids)))) then
        raise exception 'This registration is in an active draw. Review the draw before changing its displayed name.' using errcode='22023';
    end if;
    if exists (
        select from private.event_checkout_holds h
        where h.event_id=p_event and h.state='active' and h.expires_at>clock_timestamp()
          and (h.division_id=selected_division or h.division in (entry.division,peer.division)
                or (h.division_id is null and nullif(lower(btrim(h.division)),'') is not distinct from division_name))
          and (lower(btrim(h.email))=any(team_emails) or lower(btrim(h.owner_email))=any(team_emails)
                or lower(btrim(h.payload->>'partner_email'))=any(team_emails))
    ) then
        raise exception 'Finish the team checkout before aligning this registration.' using errcode='40001';
    end if;
    if exists (
        select from public.payment_refunds f where f.event_registration_id=any(related_ids)
            and f.status in ('pending','processing','needs_attention')
    ) then
        raise exception 'Resolve the in-progress team refund before aligning this registration.' using errcode='40001';
    end if;

    with payments as materialized (
        select p.* from public.payments p
        where (p.event_id=p_event or (event_row.is_weekly is true and event_row.series_id is not null
            and exists (select from public.calendar c where c.id=p.event_id
                and c.series_id=event_row.series_id and c.organisation_id is not distinct from event_row.organisation_id)))
          and p.payment_type='event_entry_fee' and p.status in ('pending','processing','success')
          and coalesce(p.is_test,false)=coalesce(entry.is_test,false)
    ), layers as materialized (
        select p.id,p.event_id,p.status,p.payment_method,p.amount,meta.data as top_data,nested.data as nested_data,layer.data
        from payments p
        cross join lateral (select private.registration_alignment_payment_metadata(p.metadata) as data) meta
        cross join lateral (select private.registration_alignment_payment_metadata(meta.data#>'{original_trx,metadata}') as data) nested
        cross join lateral (values (meta.data),(nested.data)) layer(data)
    ), unfinished as (
        select from layers l
        where (l.status in ('pending','processing') or (l.status='success' and l.payment_method='paystack'
            and l.top_data->>'source'='manual_event' and l.top_data->>'registrations_persisted' is distinct from 'true'
            and exists (select from private.event_checkout_security_quotes q where q.payment_id=l.id)))
          and (
            l.data->>'registration_id'=any(related_id_text)
            or (l.event_id=p_event
                and (lower(btrim(l.data->>'email'))=any(team_emails)
                    or lower(btrim(l.data->>'registrant_email'))=any(team_emails))
                and (l.data->>'division_id'=selected_division::text or (nullif(l.data->>'division_id','') is null
                    and nullif(lower(btrim(l.data->>'division')),'')=division_name)))
            or exists (
                select from (
                    select value as item from jsonb_array_elements(case when jsonb_typeof(l.data->'registration_rows')='array'
                        then l.data->'registration_rows' else '[]'::jsonb end)
                    union all
                    select value from jsonb_array_elements(case when jsonb_typeof(l.data->'covers')='array'
                        then l.data->'covers' else '[]'::jsonb end) where value->>'type'='entry'
                ) contact
                where coalesce(nullif(contact.item->>'event_id',''),l.event_id::text)=p_event::text
                  and (contact.item->>'registration_id'=any(related_id_text)
                    or contact.item->>'payer_registration_id'=any(related_id_text)
                    or (lower(btrim(contact.item->>'email'))=any(team_emails)
                        and (nullif(contact.item->>'division_id','')=selected_division::text
                            or (nullif(contact.item->>'division_id','') is null
                                and (lower(btrim(contact.item->>'division'))=division_name
                                    or nullif(btrim(contact.item->>'division'),'') is null)))))
            )
          )
    ), unclear as (
        -- Older covers can be matched by name + division in reporting. A
        -- display name edit must not move a settled name-only allocation.
        select from layers l
        cross join lateral (
            select v.value as cover,row_number() over(order by v.ordinality) as cover_position
            from jsonb_array_elements(case when jsonb_typeof(l.data->'covers')='array'
                then l.data->'covers' else '[]'::jsonb end) with ordinality v(value,ordinality)
            where v.value->>'type'='entry'
        ) cover
        cross join lateral (
            select value as row from (values (l.top_data),(l.nested_data)) source(data)
            cross join lateral jsonb_array_elements(case when jsonb_typeof(source.data->'registration_rows')='array'
                then source.data->'registration_rows' else '[]'::jsonb end)
        ) snapshot
        cross join lateral (select lower(btrim(cover.cover->>'email')) as email,
            nullif(lower(btrim(snapshot.row->>'full_name')),'') as name) original
        where l.status='success'
          and coalesce(nullif(cover.cover->>'event_id',''),l.event_id::text)=p_event::text
          and (nullif(cover.cover->>'division_id','')=selected_division::text or (nullif(cover.cover->>'division_id','') is null
            and coalesce(nullif(lower(btrim(cover.cover->>'division')),''),division_name) is not distinct from division_name))
          and original.email is distinct from entry_email
          and lower(btrim(snapshot.row->>'email'))=original.email
          and coalesce(nullif(snapshot.row->>'event_id',''),l.event_id::text)=p_event::text
          and (nullif(snapshot.row->>'division_id','')=selected_division::text or (nullif(snapshot.row->>'division_id','') is null
            and coalesce(nullif(lower(btrim(snapshot.row->>'division')),''),division_name) is not distinct from division_name))
          and original.name is not null
          and exists (select from (values (nullif(lower(btrim(entry.full_name)),'')),(lower(btrim(profile.name)))) n(name)
            where starts_with(n.name,original.name) or starts_with(original.name,n.name))
          and l.top_data->>'registration_id' is distinct from entry.id::text
          and not exists (select from public.event_registrations attributed
            where attributed.event_id=p_event
              and (attributed.division_id=selected_division or (attributed.division_id is null
                and nullif(lower(btrim(attributed.division)),'') is not distinct from division_name))
              and (attributed.id::text in (cover.cover->>'registration_id',snapshot.row->>'id')
                or (attributed.id<>entry.id and attributed.status='registered'
                    and lower(btrim(attributed.email))=original.email)))
          and not exists (select from private.verified_payment_entry_transfers t
            where t.payment_id=l.id and t.cover_position=cover.cover_position and t.event_id=p_event
              and t.registration_id=entry.id and lower(btrim(t.email))=original.email and t.division_id=selected_division)
    )
    select case when exists(select from unfinished) then 'checkout'
        when exists(select from unclear) or exists (
            select from layers l where l.event_id=p_event and l.status='success' and l.data=l.top_data
                and not exists (select from private.verified_payment_entry_transfers t where t.payment_id=l.id
                    and t.registration_id=entry.id and t.event_id=p_event and t.division_id=selected_division
                    and lower(btrim(t.email))=entry_email)
                and private.registration_alignment_legacy_price_changes(l.top_data,l.nested_data,entry,profile.name,l.amount)
        ) then 'receipt' end into problem;
    if problem='checkout' then
        raise exception 'Finish the team checkout before aligning this registration.' using errcode='40001';
    elsif problem='receipt' then
        raise exception 'Review the existing payment receipt before changing the displayed name.' using errcode='40001';
    end if;

    update public.event_registrations r set full_name=profile.name
        where r.id=entry.id and r.event_id=p_event returning r.* into strict saved;
    if (to_jsonb(saved)-'full_name') is distinct from (to_jsonb(entry)-'full_name')
        or saved.full_name is distinct from profile.name then
        raise exception 'The name update would also change unreviewed registration information.' using errcode='40001';
    end if;
    if peer.id is not null and peer.partner_name is distinct from profile.name then
        update public.event_registrations r set partner_name=profile.name
            where r.id=peer.id and r.event_id=p_event returning r.* into strict saved;
        if (to_jsonb(saved)-'partner_name') is distinct from (to_jsonb(peer)-'partner_name')
            or saved.partner_name is distinct from profile.name then
            raise exception 'The name update would also change unreviewed partner information.' using errcode='40001';
        end if;
    end if;

    perform public._insert_event_activity(p_event,auth.email(),
        case when public.is_super_admin(auth.email()) then 'SUPER_ADMIN' else 'ADMIN' end,
        'admin.linked_profile','ADMIN','Matched the registration name to its existing player profile',
        jsonb_build_object('registration_id',entry.id,'player_id',profile.id,'from_name',entry.full_name,
            'to_name',profile.name,'reciprocal_registration_id',peer.id));
    return jsonb_build_object('event_id',p_event,'registration_id',entry.id,'player_id',profile.id,'full_name',profile.name);
exception when lock_not_available then
    raise exception 'The registration or tournament is being updated. Open it again.' using errcode='40001';
end;
$$;

create or replace function public.admin_align_registration_profile_name(
    p_event bigint,p_registration uuid,p_player bigint,p_scope text,p_expected jsonb
) returns jsonb language sql security invoker set search_path = '' as $$
    select private.admin_align_registration_profile_name(p_event,p_registration,p_player,p_scope,p_expected);
$$;
revoke all on function private.registration_alignment_payment_metadata(jsonb),
    private.registration_alignment_legacy_price_changes(jsonb,jsonb,public.event_registrations,text,numeric),
    private.admin_align_registration_profile_name(bigint,uuid,bigint,text,jsonb),
    public.admin_align_registration_profile_name(bigint,uuid,bigint,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function private.admin_align_registration_profile_name(bigint,uuid,bigint,text,jsonb),
    public.admin_align_registration_profile_name(bigint,uuid,bigint,text,jsonb) to authenticated;

notify pgrst,'reload schema';
