-- Apply only after the reviewed source of immutable 4M SAPA Main editions
-- and the exact organiser fixed-pair preparation predecessor are installed.
do $prerequisites$
begin
    if to_regclass('private.native_sapa_main_ranking_editions') is null
        or to_regclass('private.native_sapa_main_ranking_rows') is null
        or to_regclass('private.native_sapa_main_public_players') is null then
        raise exception 'Install the approved 4M SAPA Main edition source before enabling frozen seeding'
            using errcode='55000';
    end if;
    if exists (
        select from pg_catalog.pg_class table_contract
        cross join (values ('anon'),('authenticated'),('service_role')) api_role(name)
        where table_contract.oid in ('private.native_sapa_main_ranking_editions'::regclass,
            'private.native_sapa_main_ranking_rows'::regclass)
          and (table_contract.relkind<>'r' or not table_contract.relrowsecurity
               or has_table_privilege(api_role.name,table_contract.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    ) then
        raise exception 'Frozen seeding needs a private, append-only edition source' using errcode='55000';
    end if;
    if exists (
        select from (values
            ('private.tm_fixed_draw_save(bigint,uuid,uuid,integer,jsonb)','6ccf5bddf5e8b8ed655f6014fe87f6e5'),
            ('private.tm_fixed_draw_publish(public.calendar,public.draws,timestamptz)','20339a461fcc56a9f66a0b6d0d806d3c')
        ) expected(signature,body_hash)
        left join pg_catalog.pg_proc p on p.oid=to_regprocedure(expected.signature)
        where p.oid is null or p.prosecdef or p.provolatile<>'v' or p.proconfig is distinct from array['search_path=""']
          or md5(regexp_replace(p.prosrc,'[[:space:]]+','','g')) is distinct from expected.body_hash
          or has_function_privilege('anon',p.oid,'EXECUTE')
          or has_function_privilege('authenticated',p.oid,'EXECUTE')
          or has_function_privilege('service_role',p.oid,'EXECUTE')
    ) then
        raise exception 'Frozen 4M seeding requires the exact reviewed organiser draw-preparation predecessor'
            using errcode='55000';
    end if;
end;
$prerequisites$;

-- Read only an explicitly published, immutable 4M SAPA Main edition.
-- The ranked evidence is held with the exact host division confirmation.
create function private.tm_fixed_native_sapa_review(
    p_event bigint,p_division uuid,p_source text,p_expected integer,p_organisation uuid
)
returns jsonb language plpgsql set search_path='' as $$
declare
    category_name text:=case p_source
        when 'fourm:sapa-main:men' then 'men' when 'fourm:sapa-main:women' then 'women' end;
    reviewed_confirmation public.tournament_confirmations;
    latest private.native_sapa_main_ranking_editions;
    teams jsonb;
    incomplete boolean;
    duplicate_people boolean;
    review_token text;
begin
    if p_organisation is null then
        raise exception 'Open the hosted event in its organisation workspace to use 4M SAPA seeds' using errcode='42501';
    end if;
    if category_name is null then raise exception 'Choose a 4M SAPA Main ranking' using errcode='22023'; end if;

    perform private.tm_fixed_draw_scope(p_event,p_organisation,false);
    -- The edition publisher acquires its category lock before any tournament
    -- locks. Use that same order and check current authority again while locked.
    if not pg_try_advisory_xact_lock(hashtextextended('native-sapa-main-ranking:'||category_name,0))
        or not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0)) then
        raise exception 'The standings or division are changing. Review the seeds again' using errcode='40001';
    end if;
    perform private.tm_fixed_draw_scope(p_event,p_organisation,true);
    perform private.tm_fixed_draw_lock_division(p_event,p_division);
    if exists (select from public.draws d where d.event_id=p_event and d.division_id=p_division
        and (d.status in ('published','in_progress','completed')
             or (d.status='draft' and (d.published_at is not null or d.completed_at is not null)))) then
        raise exception 'Published preparation is locked';
    end if;
    select c.* into reviewed_confirmation from public.tournament_confirmations c
    where c.event_id=p_event and c.division_id=p_division;
    if not found or p_expected is null or reviewed_confirmation.revision is distinct from p_expected then
        raise exception 'Preparation changed. Reload the division and review the seeds again' using errcode='40001';
    end if;
    if reviewed_confirmation.players_confirmed_at is null
        or reviewed_confirmation.players_fingerprint is distinct from public.tm_player_fingerprint(p_division)
        or reviewed_confirmation.review->>'_host_licences' is distinct from private.tm_fixed_draw_licences(p_event,p_division) then
        raise exception 'Confirm the current players and licence checks before reviewing SAPA Main seeds' using errcode='40001';
    end if;

    select e.* into latest from private.native_sapa_main_ranking_editions e where e.category=category_name
    order by e.revision desc limit 1 for share;
    if not found or latest.revision is null then
        raise exception 'No 4M SAPA Main edition has been published for this category';
    end if;
    if latest.source_count is distinct from (select count(*) from private.native_sapa_main_ranking_rows r
        where r.category=latest.category and r.revision=latest.revision) then
        raise exception 'The published 4M SAPA Main edition is incomplete. Review the edition before seeding';
    end if;

    with registrations as materialized (
        select r.id, btrim(lower(coalesce(r.email,''))) player_email,btrim(lower(coalesce(r.partner_email,''))) partner_email,
            nullif(btrim(r.partner_name),'') partner_name,r.created_at
        from public.event_registrations r where r.event_id=p_event and r.division_id=p_division
          and r.status not in ('withdrawn','cancelled','canceled')
          and not reviewed_confirmation.review->'excluded' ? r.id::text
    ), pairs as materialized (
        select distinct on (least(r.player_email,r.partner_email),greatest(r.player_email,r.partner_email)) r.*
        from registrations r
        order by least(r.player_email,r.partner_email),greatest(r.player_email,r.partner_email),r.created_at nulls last,r.id
    ), emails as (
        select person.email from pairs r cross join lateral (values(r.player_email),(r.partner_email)) person(email)
    ), people as (
        select email,count(*) uses from emails where email<>'' group by email
    ), matches as (
        select person.email,count(p.id) candidate_count,
            case when count(p.id)=1 then min(p.id) filter(where p.approved is true) end player_id
        from people person left join public.players p on btrim(lower(p.email))=person.email and p.account_type='player'
        group by person.email
    ), evidence as (
        select m.email,coalesce(r.points,0) points,
            jsonb_build_object('playerId',m.player_id::text,'points',coalesce(r.points,0),'status',
              case when m.candidate_count>1 then 'ambiguous' when m.player_id is null then 'unmatched'
                   when r.player_id is null then 'unranked' else 'ranked' end) player
        from matches m left join private.native_sapa_main_public_players p on p.id=m.player_id
        left join private.native_sapa_main_ranking_rows r on r.category=latest.category and r.revision=latest.revision
            and r.player_id=p.id
    )
    select jsonb_agg(jsonb_build_object('registrationId',r.id::text,'points',a.points+b.points,
            'players',jsonb_build_array(a.player,b.player)) order by r.id),
        exists(select from registrations r where r.player_email='' or r.partner_email='' or r.partner_name is null),
        exists(select from people p where p.uses>1)
    into teams,incomplete,duplicate_people
    from pairs r left join evidence a on a.email=r.player_email left join evidence b on b.email=r.partner_email;

    if coalesce(jsonb_array_length(teams),0)<2 or incomplete or duplicate_people then
        raise exception 'The draw needs at least two complete pairs, with each player in one team';
    end if;
    if exists(select from jsonb_array_elements(teams) t
        where (t->>'points')::numeric not between 0 and '1.7976931348623157e308'::numeric) then
        raise exception 'A team ranking total exceeds the supported points range';
    end if;
    review_token:=encode(sha256(convert_to(jsonb_build_array(
        auth.uid(),auth.jwt()->>'session_id',p_event,p_division,p_organisation,p_source,reviewed_confirmation.revision,
        reviewed_confirmation.players_fingerprint,reviewed_confirmation.review->>'_host_licences',
        latest.edition,latest.revision,teams
    )::text,'UTF8')),'hex');
    return jsonb_build_object('category',latest.category,'edition',to_char(latest.edition,'YYYY-MM-DD'),
        'editionRevision',latest.revision,'reviewToken',review_token,'entries',teams);
exception when lock_not_available then
    raise exception 'The standings or division are changing. Review the seeds again' using errcode='40001';
end;
$$;

create function public.tm_review_native_sapa_seeding(
    p_event bigint,p_division uuid,p_source text,p_expected integer,p_organisation uuid default null
)
returns jsonb language sql security definer set search_path='' as $$
    select private.tm_fixed_native_sapa_review(p_event,p_division,p_source,p_expected,p_organisation)
$$;

create function public.tm_confirm_native_sapa_seeding(
    p_event bigint,p_division uuid,p_configuration jsonb,p_seeds jsonb,p_expected integer,p_review_token text,
    p_organisation uuid default null
)
returns void language plpgsql security definer set search_path='' as $$
declare
    reviewed jsonb;
    configuration_for_format jsonb;
    source text:=p_configuration->>'ranking_source';
    protected_count numeric;
begin
    reviewed:=private.tm_fixed_native_sapa_review(p_event,p_division,source,p_expected,p_organisation);
    if p_review_token is null or reviewed->>'reviewToken' is distinct from p_review_token then
        raise exception 'The edition, player list or session changed. Review the current seeds again' using errcode='40001';
    end if;
    if jsonb_typeof(p_configuration) is distinct from 'object'
        or p_configuration ?| array['native_seed_edition','native_seeding']
        or jsonb_typeof(p_configuration->'seeded_team_count') is distinct from 'number'
        or jsonb_typeof(p_seeds) is distinct from 'array' then
        raise exception 'Review the format, protected team count and complete seed order' using errcode='22023';
    end if;
    protected_count:=(p_configuration->>'seeded_team_count')::numeric;
    if protected_count not between 0 and least(32767,jsonb_array_length(reviewed->'entries'))
        or protected_count<>trunc(protected_count)
        or jsonb_array_length(p_seeds)<>jsonb_array_length(reviewed->'entries')
        or (select count(distinct seed) from jsonb_array_elements(p_seeds) seed)<>jsonb_array_length(p_seeds)
        or exists (
            select from jsonb_array_elements(p_seeds) seed
            where not exists (select from jsonb_array_elements(reviewed->'entries') team
                where team->'registrationId'=seed)
        ) then
        raise exception 'Include every reviewed team exactly once and choose a valid protected team count' using errcode='22023';
    end if;

    -- Reuse the exact existing host format and seeds validators. Only a
    -- successful edition review may add the native source and frozen evidence.
    configuration_for_format:=p_configuration||jsonb_build_object('ranking_source','active',
        'seeded_team_count',protected_count::integer);
    perform private.tm_fixed_draw_confirm(p_event,p_division,'format',configuration_for_format,p_expected);
    perform private.tm_fixed_draw_confirm(p_event,p_division,'seeds',
        jsonb_build_object('seeds',p_seeds),p_expected+1);
    update public.tournament_confirmations c set
        configuration=c.configuration||jsonb_build_object('ranking_source',source),
        review=c.review||jsonb_build_object('native_seeding',reviewed-'reviewToken')
    where c.event_id=p_event and c.division_id=p_division and c.revision=p_expected+2;
    if not found then raise exception 'Preparation changed. Review the current seeds again' using errcode='40001'; end if;
    perform public.tm_log(p_event,'seeds.native_edition_frozen',jsonb_build_object('division_id',p_division,
        'category',reviewed->'category','edition',reviewed->'edition','edition_revision',reviewed->'editionRevision'));
end;
$$;

-- Seeds and scoreboard readers can retain the historical numeric(12,2) column
-- unchanged. Never round the authority used in the private reviewed seed order.
create function private.tm_fixed_native_sapa_entry_points(p_points numeric)
returns numeric language sql immutable strict set search_path='' as $$
    select case when p_points between 0 and 9999999999.99 and trunc(p_points,2)=p_points then p_points end
$$;

create function private.tm_fixed_native_sapa_metadata(p_confirmation public.tournament_confirmations)
returns jsonb language plpgsql immutable set search_path='' as $$
declare
    evidence jsonb:=p_confirmation.review->'native_seeding';
begin
    if coalesce(p_confirmation.configuration->>'ranking_source','') not like 'fourm:sapa-main:%' then
        return null;
    end if;
    if jsonb_typeof(evidence->'entries') is distinct from 'array'
        or p_confirmation.configuration->>'ranking_source' is distinct from 'fourm:sapa-main:'||(evidence->>'category')
        or evidence->>'edition' is null or evidence->>'editionRevision' is null
        or p_confirmation.review->'seeds' is null then
        raise exception 'Review the frozen 4M SAPA seeds before saving or publishing the draw' using errcode='40001';
    end if;
    return jsonb_build_object('category',evidence->'category','edition',evidence->'edition',
        'editionRevision',evidence->'editionRevision');
end;
$$;

create or replace function private.tm_fixed_draw_save(
    p_event bigint,p_division uuid,p_current_draw uuid,p_expected integer,p_draw jsonb
) returns uuid
language plpgsql set search_path = '' as $$
declare
    confirmation public.tournament_confirmations:=private.tm_fixed_draw_confirmation(p_event,p_division);
    native_metadata jsonb:=private.tm_fixed_native_sapa_metadata(confirmation);
    native_entries jsonb:=confirmation.review->'native_seeding'->'entries';
    rules jsonb:=confirmation.configuration||jsonb_build_object('preparation_revision',confirmation.revision);
    frozen_team jsonb;
    working_draw_id uuid:=coalesce(p_current_draw,gen_random_uuid());
    format_name text:=confirmation.configuration->>'format';
    registration public.event_registrations;
    item jsonb;
    roster_size integer;
    seed_limit integer;
    smallest_group integer;
    extra_group_count integer;
    confirmed_group_count integer;
    advancers integer;
    extra integer;
    is_bye boolean;
begin
    if confirmation.revision is distinct from p_expected then
        raise exception 'Preparation changed elsewhere. Reload the division' using errcode='40001';
    end if;
    if p_draw->>'format' is distinct from format_name
        or coalesce(format_name,'') not in ('knockout','group_only','group_knockout')
        or jsonb_typeof(p_draw->'groups') is distinct from 'array'
        or jsonb_typeof(p_draw->'entries') is distinct from 'array'
        or jsonb_typeof(p_draw->'matches') is distinct from 'array' then
        raise exception 'Generate a complete preview for the confirmed format' using errcode='22023';
    end if;
    select count(distinct array[least(btrim(lower(r.email)),btrim(lower(r.partner_email))),
        greatest(btrim(lower(r.email)),btrim(lower(r.partner_email)))]) into roster_size
    from public.event_registrations r where r.event_id=p_event and r.division_id=p_division
        and r.status not in ('withdrawn','cancelled','canceled') and not confirmation.review->'excluded' ? r.id::text;
    if jsonb_array_length(p_draw->'entries')<>roster_size or roster_size<2 or jsonb_array_length(p_draw->'matches')<1 then
        raise exception 'Every included team must appear once';
    end if;

    if native_metadata is not null then
        if jsonb_array_length(native_entries)<>roster_size
            or jsonb_array_length(confirmation.review->'seeds')<>roster_size
            or exists (
                select from jsonb_array_elements(p_draw->'entries') submitted
                where not exists(select from jsonb_array_elements(native_entries) frozen
                    where frozen->'registrationId'=submitted->'source_registration_id')
            ) then
            raise exception 'Every team in the frozen ranking review must appear once' using errcode='40001';
        end if;
        rules:=rules||jsonb_build_object('native_seed_edition',native_metadata);
    end if;

    seed_limit:=coalesce((confirmation.configuration->>'seeded_team_count')::integer,least(8,roster_size));
    if seed_limit<0 or seed_limit>roster_size or seed_limit>jsonb_array_length(confirmation.review->'seeds') then
        raise exception 'Check the number of seeded teams';
    end if;
    confirmed_group_count:=nullif(confirmation.configuration->>'groups','')::integer;
    advancers:=nullif(confirmation.configuration->>'advancers','')::integer;
    if p_current_draw is null then
        insert into public.draws(id,event_id,division_id,draw_kind,format,status,seeding_method,scoring_rules,
            group_count,advancers_per_group,generated_at)
        values(working_draw_id,p_event,p_division,'main',format_name,'draft','manual',
            rules,
            confirmed_group_count,advancers,clock_timestamp());
    else
        update public.draws d set format=format_name,group_count=confirmed_group_count,
            advancers_per_group=advancers,generated_at=clock_timestamp(),updated_at=clock_timestamp(),
            scoring_rules=rules
        where d.id=p_current_draw and d.division_id=p_division and d.event_id=p_event
            and d.draw_kind='main' and d.status='draft' and d.published_at is null and d.completed_at is null;
        if not found then raise exception 'Published draws cannot be regenerated'; end if;
        delete from public.draw_matches m where m.draw_id=working_draw_id;
        delete from public.draw_entries e where e.draw_id=working_draw_id;
        delete from public.draw_groups g where g.draw_id=working_draw_id;
    end if;

    for item in select value from jsonb_array_elements(p_draw->'groups') loop
        insert into public.draw_groups(id,draw_id,name,display_order)
        values((item->>'id')::uuid,working_draw_id,item->>'name',(item->>'display_order')::integer);
    end loop;
    for item in select value from jsonb_array_elements(p_draw->'entries') loop
        select r.* into registration from public.event_registrations r
        where r.id=(item->>'source_registration_id')::uuid and r.event_id=p_event and r.division_id=p_division
            and r.status not in ('withdrawn','cancelled','canceled') and not confirmation.review->'excluded' ? r.id::text;
        if not found or nullif(btrim(registration.email),'') is null
            or nullif(btrim(registration.partner_email),'') is null
            or nullif(btrim(registration.partner_name),'') is null then
            raise exception 'Each team needs an included registration and partner';
        end if;
        frozen_team:=null;
        if native_metadata is not null then
            select t into strict frozen_team from jsonb_array_elements(native_entries) t
            where t->>'registrationId'=registration.id::text;
        end if;
        -- Published draw entries are publicly readable. Participant contacts
        -- and the full team evidence remain with the scoped confirmation.
        insert into public.draw_entries(id,draw_id,source_registration_id,player_one_id,player_two_id,
            team_name,player_one_name,player_two_name,seed_number,seeding_value,group_id,snapshot)
        values((item->>'id')::uuid,working_draw_id,registration.id,
            case when native_metadata is not null then (frozen_team#>>'{players,0,playerId}')::bigint
                 else (select case when count(*)=1 then min(p.id) end from public.players p
                       where btrim(lower(p.email))=btrim(lower(registration.email))) end,
            case when native_metadata is not null then (frozen_team#>>'{players,1,playerId}')::bigint
                 else (select case when count(*)=1 then min(p.id) end from public.players p
                       where btrim(lower(p.email))=btrim(lower(registration.partner_email))) end,
            registration.full_name||' / '||registration.partner_name,registration.full_name,registration.partner_name,
            (select ord::integer from jsonb_array_elements_text(confirmation.review->'seeds') with ordinality seed(id,ord)
                where seed.id=registration.id::text and ord<=seed_limit),
            private.tm_fixed_native_sapa_entry_points((frozen_team->>'points')::numeric),
            (item->>'group_id')::uuid,'{}'::jsonb);
    end loop;
    if exists (
        select from public.draw_entries e join public.event_registrations r on r.id=e.source_registration_id
        cross join lateral (values (r.email),(r.partner_email)) person(email)
        where e.draw_id=working_draw_id group by btrim(lower(person.email)) having count(*)>1
    ) then raise exception 'Each player must belong to one team only'; end if;

    for item in select value from jsonb_array_elements(p_draw->'matches') loop
        is_bye:=coalesce(item->>'result_type'='walkover',false)
            and (item->>'entry_one_id' is null or item->>'entry_two_id' is null);
        insert into public.draw_matches(id,draw_id,group_id,stage,round_code,round_label,round_number,bracket_position,
            entry_one_id,entry_two_id,winner_entry_id,status,result_type)
        values((item->>'id')::uuid,working_draw_id,(item->>'group_id')::uuid,item->>'stage',item->>'round_code',item->>'round_label',
            (item->>'round_number')::integer,(item->>'bracket_position')::integer,(item->>'entry_one_id')::uuid,
            (item->>'entry_two_id')::uuid,case when is_bye then (item->>'winner_entry_id')::uuid end,
            case when is_bye then 'walkover' else 'pending' end,case when is_bye then 'walkover' end);
    end loop;
    for item in select value from jsonb_array_elements(p_draw->'matches') loop
        update public.draw_matches m set winner_to_match_id=(item->>'winner_to_match_id')::uuid,
            winner_to_slot=(item->>'winner_to_slot')::integer,loser_to_match_id=(item->>'loser_to_match_id')::uuid,
            loser_to_slot=(item->>'loser_to_slot')::integer
        where m.id=(item->>'id')::uuid and m.draw_id=working_draw_id;
    end loop;
    perform private.tm_fixed_draw_validate(working_draw_id,format_name,confirmed_group_count);

    if format_name='group_knockout' and coalesce(confirmation.configuration#>>'{qualification,mode}','fixed')<>'all' then
        select min(group_size),count(*) filter(where group_size>advancers)
        into smallest_group,extra_group_count from (
            select count(*) group_size from public.draw_entries e where e.draw_id=working_draw_id group by e.group_id
        ) group_sizes;
        extra:=coalesce((confirmation.configuration#>>'{qualification,extras}')::integer,0);
        if advancers is null or advancers>smallest_group or advancers*confirmed_group_count<2
            or (confirmation.configuration#>>'{qualification,mode}'='best_placed'
                and (extra<1 or extra>extra_group_count)) then
            raise exception 'The qualifier count must fit the saved groups';
        end if;
    end if;
    perform public.tm_log(p_event,'draw.saved',jsonb_build_object('division_id',p_division,'draw_id',working_draw_id));
    return working_draw_id;
end;
$$;

create or replace function private.tm_fixed_draw_publish(
    p_event public.calendar,p_draw public.draws,p_expected timestamptz
) returns void
language plpgsql set search_path = '' as $$
declare
    confirmation public.tournament_confirmations:=private.tm_fixed_draw_confirmation(p_event.id,p_draw.division_id);
    native_metadata jsonb:=private.tm_fixed_native_sapa_metadata(confirmation);
    previous_source text;
    previous_inputs text;
begin
    if p_event.is_visible is distinct from true or p_event.cancelled_at is not null
        or lower(coalesce(p_event.event_status,'')) in ('draft','pending','private','withdrawn','cancelled','canceled','archived')
        or coalesce(nullif(p_event.registration_access,''),'public')<>'public'
        or coalesce(nullif(p_event.sanction_status,''),'approved')<>'approved' then
        raise exception 'Make the active event public and confirm its sanction before publishing a draw';
    end if;
    if p_draw.id is null or p_draw.status<>'draft' or p_draw.updated_at is distinct from p_expected
        or p_draw.published_at is not null or p_draw.completed_at is not null then
        raise exception 'Draw changed. Reload and preview again' using errcode='40001';
    end if;
    if p_draw.scoring_rules->>'preparation_revision' is distinct from confirmation.revision::text
        or p_draw.format is distinct from confirmation.configuration->>'format' then
        raise exception 'Preparation changed. Generate and save a fresh preview' using errcode='40001';
    end if;
    if not exists (select from public.draw_matches m where m.draw_id=p_draw.id) then
        raise exception 'Generate a draw first';
    end if;
    -- The existing live public RLS exposes draw entry snapshots on publication.
    if exists (select from public.draw_entries e where e.draw_id=p_draw.id and e.snapshot<>'{}'::jsonb) then
        raise exception 'Generate a fresh private preview before publishing';
    end if;
    if p_draw.scoring_rules->'native_seed_edition' is distinct from native_metadata
        or (native_metadata is not null and (
            (select count(*) from public.draw_entries e where e.draw_id=p_draw.id)
                <>jsonb_array_length(confirmation.review->'native_seeding'->'entries')
            or exists (
                select from public.draw_entries e
                left join lateral (
                    select f.item from jsonb_array_elements(confirmation.review->'native_seeding'->'entries') f(item)
                    where f.item->>'registrationId'=e.source_registration_id::text
                ) evidence on true
                left join lateral (
                    select seed.ord from jsonb_array_elements_text(confirmation.review->'seeds') with ordinality seed(id,ord)
                    where seed.id=e.source_registration_id::text
                      and seed.ord<=(confirmation.configuration->>'seeded_team_count')::integer
                ) protected on true
                where e.draw_id=p_draw.id and (evidence.item is null or
                    (e.player_one_id,e.player_two_id,e.seed_number,e.seeding_value) is distinct from (
                        (evidence.item#>>'{players,0,playerId}')::bigint,
                        (evidence.item#>>'{players,1,playerId}')::bigint,
                        protected.ord::integer,
                        private.tm_fixed_native_sapa_entry_points((evidence.item->>'points')::numeric)
                    ))
            )
        )) then
        raise exception 'The draw no longer matches the frozen ranking review. Save a fresh preview' using errcode='40001';
    end if;
    perform private.tm_fixed_draw_validate(p_draw.id,p_draw.format,p_draw.group_count);
    select s.source_fingerprint,private.tm_fixed_draw_publication_inputs(p_event.id,p_draw.id)
    into previous_source,previous_inputs from public.tournament_schedules s
    where s.event_id=p_event.id and s.status='draft'
        and s.source_fingerprint=public.tm_source_fingerprint(p_event.id)
    for update nowait;
    update public.draws d set status='published',published_at=clock_timestamp(),updated_at=clock_timestamp()
    where d.id=p_draw.id and d.event_id=p_event.id and d.division_id=p_draw.division_id and d.status='draft';
    -- Keep an already reviewed private timetable valid when only the draw's
    -- publication fields changed. Its bookings and revision stay private.
    if previous_source is not null
        and previous_inputs=private.tm_fixed_draw_publication_inputs(p_event.id,p_draw.id) then
        update public.tournament_schedules s
        set source_fingerprint=public.tm_source_fingerprint(p_event.id),updated_at=clock_timestamp()
        where s.event_id=p_event.id and s.status='draft' and s.source_fingerprint=previous_source;
    end if;
    perform public.tm_log(p_event.id,'draw.published',jsonb_build_object('division_id',p_draw.division_id,'draw_id',p_draw.id));
end;
$$;

revoke all on function private.tm_fixed_native_sapa_review(bigint,uuid,text,integer,uuid),
    private.tm_fixed_native_sapa_entry_points(numeric),private.tm_fixed_native_sapa_metadata(public.tournament_confirmations),
    public.tm_review_native_sapa_seeding(bigint,uuid,text,integer,uuid),
    public.tm_confirm_native_sapa_seeding(bigint,uuid,jsonb,jsonb,integer,text,uuid)
from public,anon,authenticated,service_role;
grant execute on function public.tm_review_native_sapa_seeding(bigint,uuid,text,integer,uuid),
    public.tm_confirm_native_sapa_seeding(bigint,uuid,jsonb,jsonb,integer,text,uuid) to authenticated;
notify pgrst,'reload schema';
