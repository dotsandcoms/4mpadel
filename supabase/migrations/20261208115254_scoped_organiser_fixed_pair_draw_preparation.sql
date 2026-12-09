-- Exact fixed-pair preparation for an active host organisation.
-- Existing platform and delegated staff functions retain their definitions and grants.

create function private.tm_fixed_draw_scope(p_event bigint, p_host_organisation uuid, p_lock boolean)
returns public.calendar
language plpgsql set search_path = '' as $definition$
declare
  event public.calendar;
begin
  if p_host_organisation is null or private.permission_actor_active() is distinct from true then
    raise exception 'Sign in again to prepare this tournament' using errcode = '42501';
  end if;

  if p_lock then
    perform 1 from auth.users u join auth.sessions s on s.user_id=u.id
    where u.id=auth.uid() and s.id::text=auth.jwt()->>'session_id' for share of u,s nowait;
    if not found or private.permission_actor_active() is distinct from true then
      raise exception 'Sign in again to prepare this tournament' using errcode='42501';
    end if;
  end if;

  if p_lock then
    perform 1 from public.organisation_members m join public.organisations o on o.id = m.organisation_id
    where m.organisation_id = p_host_organisation and o.status = 'approved' and m.role in ('owner','admin')
      and lower(btrim(m.user_email)) = lower(btrim(auth.email())) for share of m,o nowait;
  else
    perform 1 from public.organisation_members m join public.organisations o on o.id = m.organisation_id
    where m.organisation_id = p_host_organisation and o.status = 'approved' and m.role in ('owner','admin')
      and lower(btrim(m.user_email)) = lower(btrim(auth.email()));
  end if;
  if not found then
    raise exception 'Current owner or admin access to the approved host organisation is required'
      using errcode = '42501';
  end if;

  if p_lock then
    select c.* into event from public.calendar c where c.id = p_event
      and c.organisation_id = p_host_organisation for share nowait;
  else
    select c.* into event from public.calendar c where c.id = p_event
      and c.organisation_id = p_host_organisation;
  end if;
  if not found or event.is_manual is distinct from true or event.cancelled_at is not null
    or lower(coalesce(event.event_status,'')) in ('cancelled','canceled','withdrawn','archived') then
    raise exception 'Choose an active 4M event in the reviewed scope' using errcode = '42501';
  end if;
  return event;
end;
$definition$;

create function private.tm_fixed_draw_lock_division(p_event bigint, p_division uuid) returns void
language plpgsql set search_path = '' as $definition$
declare
  participant_ids bigint[];
begin
  perform 1 from public.tournament_divisions v where v.id = p_division and v.event_id = p_event
    and v.is_active is distinct from false and v.cancelled_at is null for update nowait;
  if not found then
    raise exception 'Choose an active division in the reviewed event' using errcode = '42501';
  end if;

  perform 1 from public.event_registrations r where r.division_id = p_division order by r.id for share nowait;
  perform 1 from public.draws d where d.division_id = p_division order by d.id for update nowait;
  perform 1 from public.tournament_confirmations c where c.division_id = p_division for update nowait;
  select array_agg(p.id) into participant_ids from public.players p
  where exists (select from public.event_registrations r where r.event_id=p_event and r.division_id=p_division
    and btrim(lower(p.email)) in (btrim(lower(r.email)),btrim(lower(r.partner_email))));
  perform 1 from public.players p where p.id=any(participant_ids) order by p.id for share nowait;
  perform 1 from public.annual_licenses l where l.player_id=any(participant_ids) order by l.id for share nowait;
  perform 1 from public.temporary_licenses l where l.player_id=any(participant_ids) and l.event_id=p_event order by l.id for share nowait;
  if exists (select from public.event_registrations r where r.division_id = p_division
      and r.event_id is distinct from p_event)
    or exists (select from public.draws d where d.division_id = p_division
      and d.event_id is distinct from p_event)
    or exists (select from public.tournament_confirmations c where c.division_id = p_division
      and c.event_id is distinct from p_event) then
    raise exception 'This division has a registration, draw or confirmation from another event. Ask an administrator to review it'
      using errcode = '42501';
  end if;
end;
$definition$;

create function private.tm_fixed_draw_token(p_draw uuid) returns text
language sql stable set search_path = ''
as $$
    select md5(jsonb_build_array(
        to_jsonb(d),
        (select jsonb_agg(g order by g.id) from public.draw_groups g where g.draw_id = d.id),
        (select jsonb_agg(e order by e.id) from public.draw_entries e where e.draw_id = d.id),
        (select jsonb_agg(m order by m.id) from public.draw_matches m where m.draw_id = d.id)
    )::text)
    from public.draws d where d.id = p_draw;
$$;

create function private.tm_fixed_draw_validate(p_draw uuid, p_format text, p_groups integer) returns void
language plpgsql stable set search_path = ''
as $$
begin
    if p_format not in ('knockout', 'group_only', 'group_knockout') then
        raise exception 'Choose a supported fixed-pair format';
    end if;

    if exists (
        select 1 from public.draw_entries e
        left join public.draw_groups g on g.id = e.group_id and g.draw_id = p_draw
        where e.draw_id = p_draw and (
            (p_format = 'knockout' and e.group_id is not null)
            or (p_format <> 'knockout' and g.id is null)
        )
    ) or exists (
        select 1 from public.draw_matches m
        left join public.draw_groups g on g.id = m.group_id and g.draw_id = p_draw
        left join public.draw_entries one on one.id = m.entry_one_id and one.draw_id = p_draw
        left join public.draw_entries two on two.id = m.entry_two_id and two.draw_id = p_draw
        where m.draw_id = p_draw and (
            m.entry_one_id is not null and one.id is null
            or m.entry_two_id is not null and two.id is null
            or m.entry_one_id is not null and m.entry_one_id = m.entry_two_id
            or m.round_number is null or m.round_number < 1
            or (m.result_type is null and (m.winner_entry_id is not null or m.status <> 'pending'))
            or (m.result_type is not null and (
                m.result_type <> 'walkover' or m.status <> 'walkover' or m.stage <> 'knockout'
                or m.round_number <> 1 or (one.id is null) = (two.id is null)
                or m.winner_entry_id is distinct from coalesce(one.id,two.id)
            ))
            or (p_format = 'knockout' and (m.group_id is not null or m.stage not in ('knockout','placement')
                  or (m.stage='knockout' and m.round_number=1 and m.result_type is null
                      and (one.id is null or two.id is null))))
            or (p_format <> 'knockout' and (
                m.stage <> 'group' or g.id is null or one.id is null or two.id is null
                or one.group_id is distinct from m.group_id or two.group_id is distinct from m.group_id
            ))
        )
    ) then
        raise exception 'A fixture references a different draw or group, or has invalid entrants';
    end if;

    if p_format <> 'knockout' then
        if (select count(*) from public.draw_groups where draw_id = p_draw) is distinct from p_groups::bigint
            or exists (
                select 1 from public.draw_groups g
                cross join lateral (select count(*) n from public.draw_entries e where e.draw_id = p_draw and e.group_id = g.id) teams
                cross join lateral (select count(*) n from public.draw_matches m where m.draw_id = p_draw and m.group_id = g.id) fixtures
                where g.draw_id = p_draw and (teams.n < 2 or fixtures.n <> teams.n * (teams.n - 1) / 2)
            ) or exists (
                select 1 from public.draw_matches m where m.draw_id = p_draw
                group by m.group_id, least(m.entry_one_id,m.entry_two_id), greatest(m.entry_one_id,m.entry_two_id)
                having count(*) > 1
            ) then
            raise exception 'Every group must contain each pairing exactly once';
        end if;
    elsif exists (select 1 from public.draw_groups where draw_id = p_draw) then
        raise exception 'Knockout draws cannot contain groups';
    end if;

    -- A feeder must advance within the same bracket. Every destination slot
    -- has at most one feeder, and only a known opening-round bye may prefill it.
    if exists (
        select 1 from public.draw_matches source
        cross join lateral (values
            (source.winner_to_match_id,source.winner_to_slot,source.winner_entry_id,true),
            (source.loser_to_match_id,source.loser_to_slot,null::uuid,false)
        ) route(target_id,slot,known_entry,is_winner)
        left join public.draw_matches target on target.id = route.target_id and target.draw_id = p_draw
        where source.draw_id = p_draw and (
            (route.target_id is null and route.slot is not null)
            or (route.target_id is not null and (
                route.slot is null or route.slot not in (1,2) or target.id is null
                or source.stage = 'group' or target.stage = 'group' or target.round_number <= source.round_number
                or (target.stage = 'knockout' and (source.stage <> 'knockout' or not route.is_winner
                    or target.round_number <> source.round_number + 1))
                or (case route.slot when 1 then target.entry_one_id else target.entry_two_id end)
                   is distinct from case when source.result_type = 'walkover' and route.is_winner then route.known_entry end
            ))
        )
    ) or exists (
        select 1 from public.draw_matches m
        cross join lateral (values (m.winner_to_match_id,m.winner_to_slot), (m.loser_to_match_id,m.loser_to_slot)) route(target_id,slot)
        where m.draw_id = p_draw and route.target_id is not null
        group by route.target_id,route.slot having count(*) > 1
    ) then
        raise exception 'A match feeds a different draw or an invalid or already occupied slot';
    end if;

    if p_format = 'knockout' and (
        (select count(*) from public.draw_matches
         where draw_id = p_draw and stage = 'knockout' and winner_to_match_id is null) <> 1
        or exists (
            select 1 from public.draw_matches m
            left join lateral (
                select count(*) n from public.draw_matches source
                cross join lateral (values (source.winner_to_match_id),(source.loser_to_match_id)) route(target_id)
                where source.draw_id = p_draw and route.target_id = m.id
            ) feeds on true
            where m.draw_id = p_draw and (
                (m.stage = 'placement' or m.round_number > 1) and feeds.n <> 2
                or m.stage = 'knockout' and m.winner_to_match_id is not null and not exists (
                    select 1 from public.draw_matches target where target.id = m.winner_to_match_id and target.stage = 'knockout'
                )
            )
        ) or exists (
            select 1 from public.draw_entries e
            left join lateral (
                select count(*) n from public.draw_matches m
                where m.draw_id = p_draw and m.stage = 'knockout' and m.round_number = 1
                  and e.id in (m.entry_one_id,m.entry_two_id)
            ) opening on true
            where e.draw_id = p_draw and opening.n <> 1
        )
    ) then
        raise exception 'Every team needs one opening slot and every later match needs two feeders';
    end if;
end;
$$;

-- Capture only eligibility evidence used in a player list review. Keep the
-- canonical tournament fingerprint as the shared platform compatibility key.
create function private.tm_fixed_draw_licences(p_event bigint, p_division uuid) returns text
language sql stable set search_path = '' as $$
    with emails as (
        select btrim(lower(person.email)) email
        from public.event_registrations r
        cross join lateral (values (r.email), (r.partner_email)) person(email)
        where r.event_id=p_event and r.division_id=p_division
            and r.status not in ('withdrawn','cancelled','canceled')
            and nullif(btrim(person.email),'') is not null
    ), players as (
        select p.id, status.details
        from public.players p
        cross join lateral (select public.player_license_eligibility(p.id,p_event) details) status
        where exists (select from emails e where e.email=btrim(lower(p.email)))
    )
    select md5(coalesce(jsonb_agg(jsonb_build_array(id,details->'full',details->'temporary') order by id)::text,'[]'))
    from players;
$$;

create function private.tm_fixed_draw_confirm(
    p_event bigint, p_division uuid, p_kind text, p_payload jsonb, p_expected integer
) returns void
language plpgsql set search_path = '' as $$
declare
    confirmation public.tournament_confirmations;
    registration public.event_registrations;
    confirmed_configuration jsonb;
    qualification jsonb;
    current_review jsonb;
    participant text;
    licences text;
begin
    if p_kind is null or p_kind not in ('players','seeds','format')
        or jsonb_typeof(p_payload) is distinct from 'object' then
        raise exception 'Choose the current preparation review' using errcode='22023';
    end if;
    if exists (
        select from public.draws d where d.event_id=p_event and d.division_id=p_division
            and d.status in ('published','in_progress','completed')
    ) then raise exception 'Published preparation is locked'; end if;
    insert into public.tournament_confirmations(division_id,event_id)
    values(p_division,p_event) on conflict do nothing;
    select c.* into strict confirmation from public.tournament_confirmations c
    where c.division_id=p_division and c.event_id=p_event;
    if confirmation.revision is distinct from p_expected then
        raise exception 'Preparation changed elsewhere. Reload the division' using errcode='40001';
    end if;

    if p_kind='players' then
        current_review:=jsonb_build_object('excluded',coalesce(p_payload->'excluded','[]'),
            'exceptions',coalesce(p_payload->'exceptions','{}'),'seeds','[]'::jsonb);
        if jsonb_typeof(current_review->'excluded') is distinct from 'array'
            or jsonb_typeof(current_review->'exceptions') is distinct from 'object' then
            raise exception 'Review exclusions and participation exceptions' using errcode='22023';
        end if;
        if exists (
            select from (
                select jsonb_array_elements_text(current_review->'excluded') id
                union all select jsonb_object_keys(current_review->'exceptions')
            ) reviewed
            where not exists (select from public.event_registrations r
                where r.id::text=reviewed.id and r.event_id=p_event and r.division_id=p_division)
        ) then raise exception 'Review only entries in this division' using errcode='42501'; end if;
        if not exists (
            select from public.event_registrations r where r.event_id=p_event and r.division_id=p_division
                and r.status not in ('withdrawn','cancelled','canceled') and not current_review->'excluded' ? r.id::text
        ) then raise exception 'Include at least one registration'; end if;
        for registration in
            select r.* from public.event_registrations r where r.event_id=p_event and r.division_id=p_division
                and r.status not in ('withdrawn','cancelled','canceled') and not current_review->'excluded' ? r.id::text
        loop
            if jsonb_typeof(current_review->'exceptions'->registration.id::text)='string'
                and nullif(btrim(current_review->'exceptions'->>registration.id::text),'') is not null then
                continue;
            end if;
            if lower(coalesce(registration.payment_status,'')) not in ('paid','comped') then
                raise exception 'Payment check needs an exception: %',registration.full_name;
            end if;
            foreach participant in array array[registration.email,registration.partner_email] loop
                if nullif(btrim(participant),'') is not null and not exists (
                    select from public.players p
                    cross join lateral (select public.player_license_eligibility(p.id,p_event) details) status
                    where btrim(lower(p.email))=btrim(lower(participant)) and (
                        status.details->'full'='true'::jsonb or status.details->'temporary'='true'::jsonb)
                ) then raise exception 'Licence check needs an exception: %',participant; end if;
            end loop;
        end loop;
        licences:=private.tm_fixed_draw_licences(p_event,p_division);
        update public.tournament_confirmations c
        set review=current_review||jsonb_build_object('_host_licences',licences),
            players_fingerprint=public.tm_player_fingerprint(p_division),
            players_confirmed_at=clock_timestamp(), seeds_confirmed_at=null
        where c.event_id=p_event and c.division_id=p_division;
    elsif p_kind='seeds' then
        if confirmation.players_confirmed_at is null
            or confirmation.players_fingerprint is distinct from public.tm_player_fingerprint(p_division)
            or confirmation.review->>'_host_licences' is distinct from private.tm_fixed_draw_licences(p_event,p_division) then
            raise exception 'Confirm the current players first' using errcode='40001';
        end if;
        if confirmation.configuration->>'ranking_source' like 'fourm:sapa-main:%' or p_payload ? 'native_seeding' then
            raise exception 'Review the 4M edition to confirm native SAPA Main seeding';
        end if;
        if jsonb_typeof(p_payload->'seeds') is distinct from 'array' then raise exception 'Seed order is required'; end if;
        if (confirmation.configuration->>'seeded_team_count')::integer
            not between 0 and jsonb_array_length(p_payload->'seeds') then
            raise exception 'Check the number of seeded teams' using errcode='22023';
        end if;
        if exists (select seed from jsonb_array_elements_text(p_payload->'seeds') seed
            group by seed having count(*)>1) or exists (
            select from jsonb_array_elements_text(p_payload->'seeds') seed
            where not exists (select from public.event_registrations r
                where r.id::text=seed and r.event_id=p_event and r.division_id=p_division
                  and r.status not in ('withdrawn','cancelled','canceled') and not confirmation.review->'excluded' ? r.id::text)
        ) then raise exception 'Seed order contains duplicate or ineligible registrations'; end if;
        update public.tournament_confirmations c
        set review=jsonb_set(c.review,'{seeds}',p_payload->'seeds'), seeds_confirmed_at=clock_timestamp()
        where c.event_id=p_event and c.division_id=p_division;
    else
        select jsonb_object_agg(key,value) into confirmed_configuration from jsonb_each(p_payload)
        where key in ('format','groups','group_seeding','advancers','ranking_source','sets_to_win',
            'match_tiebreak','seeded_team_count','plate_mode','playoff_mode','qualification');
        if coalesce(confirmed_configuration->>'format','') not in ('knockout','group_only','group_knockout')
            or coalesce((confirmed_configuration->>'sets_to_win')::integer,2) not in (1,2)
            or (confirmed_configuration->>'format' in ('group_only','group_knockout')
                and coalesce((confirmed_configuration->>'groups')::integer,0)<1)
            or (confirmed_configuration->>'format'='group_knockout' and (
                coalesce(confirmed_configuration#>>'{qualification,mode}','fixed') not in ('fixed','all','best_placed')
                or coalesce((confirmed_configuration->>'advancers')::integer,0)<1))
            or p_payload ?| array['native_seed_edition','native_seeding']
            or confirmed_configuration->>'ranking_source' like 'fourm:sapa-main:%' then
            raise exception 'Check the fixed-pair format and seeding settings' using errcode='22023';
        end if;
        if confirmed_configuration ? 'qualification' then
            qualification:=confirmed_configuration->'qualification';
            if jsonb_typeof(qualification) is distinct from 'object'
                or (qualification ? 'rules' and jsonb_typeof(qualification->'rules') is distinct from 'array')
                or exists (select from jsonb_array_elements(
                    case when jsonb_typeof(qualification->'rules')='array' then qualification->'rules' else '[]' end
                ) rule where rule not in ('"won"','"set_difference"','"game_difference"','"games_for"','"draw"')) then
                raise exception 'Review the group qualification rules' using errcode='22023';
            end if;
            select coalesce(jsonb_object_agg(key,value),'{}') into qualification from jsonb_each(qualification)
            where key in ('mode','extras','rules');
            confirmed_configuration:=jsonb_set(confirmed_configuration,'{qualification}',qualification);
        end if;
        update public.tournament_confirmations c
        set configuration=confirmed_configuration, format_confirmed_at=clock_timestamp(),
            review=c.review-'native_seeding',
            seeds_confirmed_at=case when c.configuration is distinct from confirmed_configuration then null
                else c.seeds_confirmed_at end
        where c.event_id=p_event and c.division_id=p_division;
    end if;

    update public.tournament_confirmations c set revision=c.revision+1,updated_by=auth.uid()
    where c.event_id=p_event and c.division_id=p_division;
    perform public.tm_log(p_event,p_kind||'.confirmed',jsonb_build_object('division_id',p_division));
end;
$$;

create function private.tm_fixed_draw_confirmation(p_event bigint,p_division uuid) returns public.tournament_confirmations
language plpgsql set search_path = '' as $$
declare
    confirmation public.tournament_confirmations;
begin
    select c.* into confirmation from public.tournament_confirmations c
    where c.event_id=p_event and c.division_id=p_division;
    if not found or confirmation.players_confirmed_at is null or confirmation.format_confirmed_at is null
        or confirmation.seeds_confirmed_at is null
        or confirmation.players_fingerprint is distinct from public.tm_player_fingerprint(p_division)
        or confirmation.review->>'_host_licences' is distinct from private.tm_fixed_draw_licences(p_event,p_division) then
        raise exception 'Confirm the current players, seeds and format first' using errcode='40001';
    end if;
    return confirmation;
end;
$$;

-- An existing draft can be regenerated only while it has no independent
-- court or result state and replacing children cannot modify another draw.
create function private.tm_fixed_draw_lock_draft(p_event bigint,p_draw uuid,p_expected_token text,p_replacing boolean) returns void
language plpgsql set search_path = '' as $$
begin
    if p_draw is not null then
        perform 1 from public.draw_groups g where g.draw_id=p_draw order by g.id for update nowait;
        perform 1 from public.draw_entries e where e.draw_id=p_draw order by e.id for update nowait;
        perform 1 from public.draw_matches m where m.draw_id=p_draw order by m.id for update nowait;
    end if;
    if private.tm_fixed_draw_token(p_draw) is distinct from p_expected_token then
        raise exception 'The saved draw changed. Reload and review the draft again' using errcode='40001';
    end if;
    if p_draw is null then return; end if;
    if exists (
        select from public.draw_matches m where m.draw_id=p_draw and (
            m.scheduled_start is not null or m.scheduled_end is not null
            or to_jsonb(m)->>'court_name' is not null or to_jsonb(m)->>'actual_start' is not null
            or to_jsonb(m)->>'actual_finish' is not null or to_jsonb(m)->>'result_summary' is not null
            or m.status not in ('pending','walkover')
            or exists (select from public.draw_match_sets s where s.match_id=m.id))
    ) or (p_replacing and exists (
        select from public.tournament_schedules s
        cross join lateral jsonb_object_keys(coalesce(s.assignments,'{}')||coalesce(s.published_assignments,'{}')) booking(id)
        where s.event_id=p_event and (starts_with(booking.id,p_draw::text||':future:')
            or exists (select from public.draw_matches m where m.draw_id=p_draw and m.id::text=booking.id))
    )) then raise exception 'Review the saved court plan or results before changing this draw'; end if;
    if p_replacing and (exists (
        select from public.draw_matches m where m.draw_id<>p_draw and (
            m.winner_to_match_id in (select id from public.draw_matches where draw_id=p_draw)
            or m.loser_to_match_id in (select id from public.draw_matches where draw_id=p_draw)
            or m.group_id in (select id from public.draw_groups where draw_id=p_draw)
            or exists (select from public.draw_entries e where e.draw_id=p_draw
                and e.id in (m.entry_one_id,m.entry_two_id,m.winner_entry_id,m.loser_entry_id)))
    ) or exists (
        select from public.draw_entries e join public.draw_groups g on g.id=e.group_id
        where e.draw_id<>p_draw and g.draw_id=p_draw
    ) or exists (
        select from public.draw_standings s where s.draw_id<>p_draw and (
            s.entry_id in (select id from public.draw_entries where draw_id=p_draw)
            or s.group_id in (select id from public.draw_groups where draw_id=p_draw))
    )) then raise exception 'This draft has linked records in another draw' using errcode='42501'; end if;
end;
$$;

create function private.tm_fixed_draw_save(
    p_event bigint,p_division uuid,p_current_draw uuid,p_expected integer,p_draw jsonb
) returns uuid
language plpgsql set search_path = '' as $$
declare
    confirmation public.tournament_confirmations:=private.tm_fixed_draw_confirmation(p_event,p_division);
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
        or jsonb_typeof(p_draw->'matches') is distinct from 'array'
        or confirmation.configuration->>'ranking_source' like 'fourm:sapa-main:%' then
        raise exception 'Generate a complete preview for the confirmed format' using errcode='22023';
    end if;
    select count(distinct array[least(btrim(lower(r.email)),btrim(lower(r.partner_email))),
        greatest(btrim(lower(r.email)),btrim(lower(r.partner_email)))]) into roster_size
    from public.event_registrations r where r.event_id=p_event and r.division_id=p_division
        and r.status not in ('withdrawn','cancelled','canceled') and not confirmation.review->'excluded' ? r.id::text;
    if jsonb_array_length(p_draw->'entries')<>roster_size or roster_size<2 or jsonb_array_length(p_draw->'matches')<1 then
        raise exception 'Every included team must appear once';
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
            confirmation.configuration||jsonb_build_object('preparation_revision',confirmation.revision),
            confirmed_group_count,advancers,clock_timestamp());
    else
        update public.draws d set format=format_name,group_count=confirmed_group_count,
            advancers_per_group=advancers,generated_at=clock_timestamp(),updated_at=clock_timestamp(),
            scoring_rules=confirmation.configuration||jsonb_build_object('preparation_revision',confirmation.revision)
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
        -- Published draw entries are publicly readable. Participant contact
        -- details stay with the exact registration.
        insert into public.draw_entries(id,draw_id,source_registration_id,player_one_id,player_two_id,
            team_name,player_one_name,player_two_name,seed_number,group_id,snapshot)
        values((item->>'id')::uuid,working_draw_id,registration.id,
            (select case when count(*)=1 then min(p.id) end from public.players p
                where btrim(lower(p.email))=btrim(lower(registration.email))),
            (select case when count(*)=1 then min(p.id) end from public.players p
                where btrim(lower(p.email))=btrim(lower(registration.partner_email))),
            registration.full_name||' / '||registration.partner_name,registration.full_name,registration.partner_name,
            (select ord::integer from jsonb_array_elements_text(confirmation.review->'seeds') with ordinality seed(id,ord)
                where seed.id=registration.id::text and ord<=seed_limit),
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

create function private.tm_fixed_draw_snapshot(p_event public.calendar,p_organisation uuid) returns jsonb
language sql stable set search_path = '' as $$
    with divisions as materialized (
        select v.* from public.tournament_divisions v where v.event_id=p_event.id
            and v.is_active is distinct from false and v.cancelled_at is null
    ), draws as materialized (
        select d.* from public.draws d join divisions v on v.id=d.division_id
        where d.event_id=p_event.id and d.status<>'archived'
    ), registrations as materialized (
        select r.id,r.event_id,r.division_id,r.status,r.full_name,r.email,r.partner_name,r.partner_email,r.payment_status
        from public.event_registrations r join divisions v on v.id=r.division_id where r.event_id=p_event.id
    ), players as (
        select p.id,p.name,p.email,case when eligibility.details->'full'='true'::jsonb then 'full' else 'none' end licence_type,
            (eligibility.details||jsonb_build_object('event_id',p_event.id)) event_license,to_jsonb(p)->'points' points,to_jsonb(p)->'rankings' rankings,
            to_jsonb(p)->'preferred_ranking' preferred_ranking,to_jsonb(p)->'active_ranking_label' active_ranking_label,
            to_jsonb(p)->'rank_label' rank_label,to_jsonb(p)->'gender' gender,to_jsonb(p)->'category' category
        from public.players p cross join lateral (select public.player_license_eligibility(p.id,p_event.id) details) eligibility
        where exists (select from registrations r where btrim(lower(p.email)) in (btrim(lower(r.email)),btrim(lower(r.partner_email))))
    ), confirmations as (
        select c.*, c.players_fingerprint=public.tm_player_fingerprint(c.division_id)
            and coalesce(c.review->>'_host_licences'=private.tm_fixed_draw_licences(p_event.id,c.division_id),false) players_valid
        from public.tournament_confirmations c join divisions v on v.id=c.division_id where c.event_id=p_event.id
    )
    select jsonb_build_object(
        'organisationId',p_organisation,'hostDrawPreparation',true,'capabilities',jsonb_build_array('host_players_review','seeds','draws'),
        'event',jsonb_build_object('id',p_event.id,'event_name',p_event.event_name,'start_date',p_event.start_date,
            'end_date',p_event.end_date,'venue',p_event.venue,'slug',p_event.slug,'is_visible',p_event.is_visible,
            'is_manual',p_event.is_manual,'event_status',p_event.event_status,'sapa_status',p_event.sapa_status),
        'divisions',coalesce((select jsonb_agg(v order by v.sort_order,v.id) from divisions v),'[]'),
        'draws',coalesce((select jsonb_agg(to_jsonb(d)||jsonb_build_object(
            '_review_token',case when d.status='draft' then private.tm_fixed_draw_token(d.id) end
        ) order by d.id) from draws d),'[]'),
        'entries',coalesce((select jsonb_agg((to_jsonb(e)-'snapshot')||jsonb_build_object('snapshot',
            case when r.id is not null then jsonb_build_object('registration_email',r.email,'partner_email',r.partner_email)
                else '{}'::jsonb end) order by e.id)
            from public.draw_entries e join draws d on d.id=e.draw_id
            left join registrations r on r.id=e.source_registration_id and r.division_id=d.division_id),'[]'),
        'matches',coalesce((select jsonb_agg(m order by m.id) from public.draw_matches m join draws d on d.id=m.draw_id),'[]'),
        'sets',coalesce((select jsonb_agg(s order by s.match_id,s.set_number)
            from public.draw_match_sets s join public.draw_matches m on m.id=s.match_id join draws d on d.id=m.draw_id),'[]'),
        'standings',coalesce((select jsonb_agg(s order by s.group_id,s.position)
            from public.draw_standings s join draws d on d.id=s.draw_id),'[]'),
        'registrations',coalesce((select jsonb_agg(r order by r.id) from registrations r),'[]'),
        'players',coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('license_type',p.licence_type)
            order by p.id) from players p),'[]'),
        'confirmations',coalesce((select jsonb_agg(to_jsonb(c)||jsonb_build_object('seeds_valid',c.players_valid)
            order by c.division_id) from confirmations c),'[]'),
        'settings',jsonb_build_object('divisionColors',coalesce((
            select w.settings->'divisionColors' from public.tournament_workspace w where w.event_id=p_event.id),'{}')),
        'playDays','[]'::jsonb,'finalisations','[]'::jsonb,'audit','[]'::jsonb,'access','[]'::jsonb
    );
$$;

create function private.tm_fixed_draw_publication_inputs(p_event bigint,p_draw uuid) returns text
language sql stable set search_path = '' as $$
    select md5(jsonb_build_array(
        (select jsonb_agg(case when d.id=p_draw then to_jsonb(d)-array['status','published_at','updated_at']
            else to_jsonb(d) end order by d.id) from public.draws d where d.event_id=p_event),
        (select jsonb_agg(to_jsonb(m) order by m.id) from public.draw_matches m join public.draws d on d.id=m.draw_id where d.event_id=p_event),
        (select jsonb_agg(to_jsonb(e) order by e.id) from public.draw_entries e join public.draws d on d.id=e.draw_id where d.event_id=p_event),
        (select jsonb_agg(to_jsonb(g) order by g.id) from public.draw_groups g join public.draws d on d.id=g.draw_id where d.event_id=p_event),
        (select jsonb_agg(to_jsonb(r) order by r.id) from public.event_registrations r where r.event_id=p_event),
        (select jsonb_agg(to_jsonb(c) order by c.division_id) from public.tournament_confirmations c where c.event_id=p_event),
        (select jsonb_agg(to_jsonb(v) order by v.id) from public.tournament_divisions v where v.event_id=p_event),
        (select jsonb_agg(to_jsonb(p) order by p.play_date) from public.event_play_days p where p.event_id=p_event),
        (select settings from public.tournament_workspace where event_id=p_event)
    )::text);
$$;

create function private.tm_fixed_draw_publish(
    p_event public.calendar,p_draw public.draws,p_expected timestamptz
) returns void
language plpgsql set search_path = '' as $$
declare
    confirmation public.tournament_confirmations:=private.tm_fixed_draw_confirmation(p_event.id,p_draw.division_id);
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

create function public.tm_host_draw_preparation(
    p_organisation uuid,p_event bigint,p_action text,p_payload jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    event public.calendar;
    draft public.draws;
    division uuid;
    saved_draw uuid;
    kind text:=p_payload->>'p_kind';
    details jsonb:=p_payload->'p_payload';
    expected integer;
begin
    if p_event is null or p_organisation is null or p_action is null
        or p_action not in ('snapshot','confirm','save_draw','publish_draw')
        or jsonb_typeof(p_payload) is distinct from 'object' then
        raise exception 'Choose the exact organisation tournament and preparation action' using errcode='42501';
    end if;
    event:=private.tm_fixed_draw_scope(p_event,p_organisation,false);
    if p_action='snapshot' then
        return private.tm_fixed_draw_snapshot(event,p_organisation);
    end if;
    if not pg_try_advisory_xact_lock(hashtextextended('tm:'||p_event,0)) then
        raise exception 'Preparation is changing. Reload the tournament' using errcode='40001';
    end if;
    event:=private.tm_fixed_draw_scope(p_event,p_organisation,true);
    if p_action='publish_draw' then
        select d.division_id into division from public.draws d
        where d.id=(p_payload->>'p_draw')::uuid and d.event_id=p_event and d.draw_kind='main';
    else
        division:=(p_payload->>'p_division')::uuid;
    end if;
    perform private.tm_fixed_draw_lock_division(p_event,division);

    if p_action='confirm' then
        expected:=(p_payload->>'p_expected')::integer;
        if kind='format_and_seeds' then
            perform private.tm_fixed_draw_confirm(p_event,division,'format',details->'configuration',expected);
            perform private.tm_fixed_draw_confirm(p_event,division,'seeds',jsonb_build_object('seeds',details->'seeds'),expected+1);
        else
            perform private.tm_fixed_draw_confirm(p_event,division,kind,details,expected);
        end if;
    else
        select d.* into draft from public.draws d
        where d.event_id=p_event and d.division_id=division and d.draw_kind='main';
        perform private.tm_fixed_draw_lock_draft(p_event,draft.id,p_payload->>'p_draw_token',p_action='save_draw');
        if p_action='save_draw' then
            saved_draw:=private.tm_fixed_draw_save(p_event,division,draft.id,(p_payload->>'p_expected')::integer,p_payload->'p_draw');
        else
            if draft.id is distinct from (p_payload->>'p_draw')::uuid then
                raise exception 'Choose the reviewed main draw' using errcode='42501';
            end if;
            perform private.tm_fixed_draw_publish(event,draft,(p_payload->>'p_expected')::timestamptz);
            saved_draw:=draft.id;
        end if;
    end if;
    return jsonb_build_object('organisationId',p_organisation,'eventId',p_event,'action',p_action,
        'divisionId',division,'drawId',saved_draw);
exception when lock_not_available then
    raise exception 'Preparation is changing. Reload the tournament' using errcode='40001';
end;
$$;

revoke all on function private.tm_fixed_draw_scope(bigint,uuid,boolean),
    private.tm_fixed_draw_lock_division(bigint,uuid),private.tm_fixed_draw_token(uuid),
    private.tm_fixed_draw_validate(uuid,text,integer),private.tm_fixed_draw_licences(bigint,uuid),
    private.tm_fixed_draw_confirm(bigint,uuid,text,jsonb,integer),private.tm_fixed_draw_confirmation(bigint,uuid),
    private.tm_fixed_draw_lock_draft(bigint,uuid,text,boolean),private.tm_fixed_draw_save(bigint,uuid,uuid,integer,jsonb),
    private.tm_fixed_draw_snapshot(public.calendar,uuid),private.tm_fixed_draw_publication_inputs(bigint,uuid),
    private.tm_fixed_draw_publish(public.calendar,public.draws,timestamptz),
    public.tm_host_draw_preparation(uuid,bigint,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.tm_host_draw_preparation(uuid,bigint,text,jsonb) to authenticated;
notify pgrst,'reload schema';
