-- Add reviewed completion to the existing Tournament Manager. The legacy
-- finalise RPC, stored ranking points and Calendar status are independent.
create table private.tournament_finishes (
    event_id bigint primary key references public.calendar(id) on delete cascade,
    organisation_id uuid,
    actor_id uuid not null,
    session_id uuid not null,
    review_token text not null check (review_token ~ '^[a-f0-9]{64}$'),
    finished_at timestamptz not null default clock_timestamp()
);

alter table private.tournament_finishes enable row level security;
revoke all on table private.tournament_finishes from public, anon, authenticated, service_role;

create function private.tm_tournament_finished_at(p_event bigint) returns timestamptz
language sql stable set search_path = '' as $$
    select f.finished_at from private.tournament_finishes f where f.event_id = p_event
$$;

create function private.tm_finish_public_tournament(event public.calendar) returns boolean
language sql stable set search_path = '' as $$
    select event.id is not null and event.is_manual is true and event.is_visible is true
        and event.cancelled_at is null
        and lower(btrim(coalesce(event.event_status, ''))) not in (
            'draft', 'pending', 'private', 'cancelled', 'canceled', 'withdrawn', 'archived'
        )
        and coalesce(nullif(btrim(event.registration_access), ''), 'public') = 'public'
        and coalesce(nullif(btrim(event.sanction_status), ''), 'approved') = 'approved'
        and event.is_league is not true and event.is_weekly is not true and event.is_quick_event is not true
$$;

create function private.tm_finish_platform_allowed(p_event bigint) returns boolean
language sql stable set search_path = '' as $$
    select exists (
        select from public.admin_sidebar_permissions p
        where lower(p.email) = lower(auth.jwt()->>'email') and p.role = 'super_admin'
    ) or exists (
        select from public.tournament_access a
        where a.event_id = p_event and a.user_id = auth.uid() and 'corrections' = any(a.capabilities)
    )
$$;

create function private.tm_finish_event_scope(p_event bigint, p_organisation uuid) returns public.calendar
language plpgsql stable set search_path = '' as $$
declare
    event public.calendar;
begin
    if auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated'
        or private.permission_actor_active() is distinct from true then
        raise exception 'An active tournament operator is required' using errcode = '42501';
    end if;

    select c.* into event from public.calendar c where c.id = p_event;
    if private.tm_finish_public_tournament(event) is distinct from true then
        raise exception 'Choose the exact public 4M tournament' using errcode = '42501';
    end if;

    if p_organisation is null then
        if not private.tm_finish_platform_allowed(p_event) then
            raise exception 'Tournament corrections access is required' using errcode = '42501';
        end if;
    elsif event.organisation_id is distinct from p_organisation or not exists (
        select from public.organisations o
        join public.organisation_members m on m.organisation_id = o.id
        where o.id = p_organisation and o.status = 'approved' and m.role in ('owner', 'admin')
            and lower(m.user_email) = lower(auth.jwt()->>'email')
    ) then
        raise exception 'Current owner or admin access to this tournament is required' using errcode = '42501';
    end if;

    return event;
end;
$$;

create function private.tm_finish_event_lock(p_event bigint, p_organisation uuid) returns public.calendar
language plpgsql set search_path = '' as $$
begin
    perform private.tm_finish_event_scope(p_event, p_organisation);
    perform pg_advisory_xact_lock(hashtextextended('tm:' || p_event, 0));

    -- Hold the same account, session and grants checked by the read until commit.
    perform 1 from auth.users u join auth.sessions s on s.user_id = u.id
    where u.id = auth.uid() and s.id::text = auth.jwt()->>'session_id'
        and (s.not_after is null or s.not_after > clock_timestamp())
    for share of u, s nowait;
    if not found then
        raise exception 'An active tournament operator is required' using errcode = '42501';
    end if;

    if p_organisation is null then
        perform 1 from public.admin_sidebar_permissions p
        where lower(p.email) = lower(auth.jwt()->>'email') and p.role = 'super_admin'
        order by p.email for share nowait;
        perform 1 from public.tournament_access a
        where a.event_id = p_event and a.user_id = auth.uid() for share nowait;
    else
        perform 1 from public.organisations o
        join public.organisation_members m on m.organisation_id = o.id
        where o.id = p_organisation and lower(m.user_email) = lower(auth.jwt()->>'email')
        order by m.user_email for share of o, m nowait;
    end if;

    perform 1 from public.calendar c where c.id = p_event for update nowait;
    return private.tm_finish_event_scope(p_event, p_organisation);
end;
$$;

create function private.tm_tournament_finish_status(p_event bigint) returns jsonb
language sql stable set search_path = '' as $$
    select jsonb_build_object('finishedAt', private.tm_tournament_finished_at(c.id))
    from public.calendar c where c.id = p_event and private.tm_finish_public_tournament(c)
$$;

create function private.tm_tournament_finish_review(event public.calendar, p_organisation uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
    divisions jsonb;
    evidence jsonb;
    end_day date := coalesce(event.end_date, event.start_date);
    finished timestamptz := private.tm_tournament_finished_at(event.id);
    state text;
    token text;
begin
    with populated as (
        select v.id, v.name, v.sort_order
        from public.tournament_divisions v
        where v.event_id = event.id and v.is_active is true and v.cancelled_at is null
            and (
                exists (
                    select from public.event_registrations r
                    where r.event_id = event.id and r.division_id = v.id
                        and lower(btrim(coalesce(r.status, ''))) not in ('withdrawn', 'cancelled', 'canceled')
                ) or exists (
                    select from public.draws d
                    where d.event_id = event.id and d.division_id = v.id and d.status <> 'archived'
                )
            )
    ), reviewed as (
        select v.*, f.fingerprint, f.finalised_at, active_draws.evidence as draw_evidence,
            f.fingerprint is not null and f.fingerprint = public.tm_result_fingerprint(v.id)
                and coalesce(active_draws.main_complete, false)
                and coalesce(active_draws.all_complete, false) as finalised
        from populated v
        left join public.tournament_finalisations f on f.division_id = v.id and f.event_id = event.id
        cross join lateral (
            select
                bool_or(d.draw_kind = 'main' and d.status = 'completed' and d.completed_at is not null) as main_complete,
                bool_and(d.status = 'completed' and d.completed_at is not null) as all_complete,
                jsonb_agg(jsonb_build_array(d.id, d.draw_kind, d.format, d.status, d.completed_at) order by d.id) as evidence
            from public.draws d
            where d.event_id = event.id and d.division_id = v.id and d.status <> 'archived'
        ) active_draws
    )
    select coalesce(jsonb_agg(jsonb_build_object('divisionId', r.id, 'name', r.name, 'finalised', r.finalised)
               order by r.sort_order, r.id), '[]'::jsonb),
        jsonb_agg(jsonb_build_array(r.id, r.name, r.fingerprint, r.finalised_at, r.draw_evidence) order by r.sort_order, r.id)
    into divisions, evidence
    from reviewed r;

    state := case
        when finished is not null then 'finished'
        when end_day is null or end_day > (statement_timestamp() at time zone 'Africa/Johannesburg')::date then 'before-end-date'
        when jsonb_array_length(divisions) = 0 then 'no-divisions'
        when exists (select from jsonb_array_elements(divisions) v where (v->>'finalised')::boolean is not true) then 'needs-finalisation'
        else 'ready'
    end;

    if state = 'ready' then
        token := encode(sha256(convert_to(jsonb_build_array(
            event.id, event.organisation_id, event.event_name, event.start_date, event.end_date, event.event_status,
            event.is_visible, event.registration_access, event.sanction_status,
            p_organisation, auth.uid(), auth.jwt()->>'session_id', evidence
        )::text, 'UTF8')), 'hex');
    end if;

    return jsonb_build_object('eventId', event.id::text, 'organisationId', p_organisation, 'state', state,
        'divisions', divisions, 'endDate', end_day, 'reviewToken', token, 'finishedAt', finished);
end;
$$;

create function public.tm_review_tournament_finish(p_event bigint, p_organisation uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    event public.calendar := private.tm_finish_event_scope(p_event, p_organisation);
begin
    return private.tm_tournament_finish_review(event, p_organisation);
end;
$$;

create function public.tm_finish_reviewed_tournament(p_event bigint, p_organisation uuid, p_expected text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    event public.calendar;
    review jsonb;
    saved private.tournament_finishes;
    actor uuid := auth.uid();
    actor_session uuid;
begin
    if p_expected is null or p_expected !~ '^[a-f0-9]{64}$' then
        raise exception 'Review the exact tournament before finishing' using errcode = '22023';
    end if;

    event := private.tm_finish_event_lock(p_event, p_organisation);
    actor_session := (auth.jwt()->>'session_id')::uuid;

    select f.* into saved from private.tournament_finishes f where f.event_id = p_event;
    if found then
        if (saved.review_token, saved.actor_id, saved.session_id, saved.organisation_id)
            is distinct from (p_expected, actor, actor_session, p_organisation) then
            raise exception 'This tournament has already been finished. Refresh its results.' using errcode = '40001';
        end if;
    else
        -- Also pin the rows used by existing writers that do not take the
        -- Tournament Manager advisory lock. Parent locks block new fixtures.
        perform 1 from public.tournament_divisions v where v.event_id = p_event order by v.id for update nowait;
        perform 1 from public.event_registrations r where r.event_id = p_event order by r.id for share nowait;
        perform 1 from public.draws d where d.event_id = p_event order by d.id for update nowait;
        perform 1 from public.draw_matches m join public.draws d on d.id = m.draw_id
            where d.event_id = p_event order by m.id for update of m nowait;
        perform 1 from public.draw_match_sets s join public.draw_matches m on m.id = s.match_id
            join public.draws d on d.id = m.draw_id where d.event_id = p_event order by s.id for share of s nowait;
        perform 1 from public.tournament_finalisations f
            where f.event_id = p_event order by f.division_id for share nowait;

        review := private.tm_tournament_finish_review(event, p_organisation);
        if review->>'state' is distinct from 'ready' or review->>'reviewToken' is distinct from p_expected then
            raise exception 'The tournament changed. Review its finalised divisions again before finishing.' using errcode = '40001';
        end if;

        insert into private.tournament_finishes(event_id, organisation_id, actor_id, session_id, review_token)
        values (p_event, p_organisation, actor, actor_session, p_expected) returning * into saved;
        perform public.tm_log(p_event, 'tournament.finished', jsonb_build_object('divisionCount', jsonb_array_length(review->'divisions')));
    end if;

    return jsonb_build_object('eventId', event.id::text, 'organisationId', p_organisation, 'state', 'finished',
        'reviewToken', saved.review_token, 'finishedAt', saved.finished_at);
end;
$$;

revoke execute on function
    private.tm_tournament_finished_at(bigint), private.tm_finish_public_tournament(public.calendar),
    private.tm_finish_platform_allowed(bigint), private.tm_finish_event_scope(bigint, uuid),
    private.tm_finish_event_lock(bigint, uuid), private.tm_tournament_finish_status(bigint),
    private.tm_tournament_finish_review(public.calendar, uuid)
    from public, anon, authenticated, service_role;
revoke execute on function public.tm_review_tournament_finish(bigint, uuid), public.tm_finish_reviewed_tournament(bigint, uuid, text)
    from public, anon, authenticated, service_role;
grant execute on function public.tm_review_tournament_finish(bigint, uuid), public.tm_finish_reviewed_tournament(bigint, uuid, text)
    to authenticated;

-- Shared finish scope functions must be installed first. Keep the historical
-- finalisation fingerprint for the public points reader and legacy callers.
create function private.tm_review_or_finalise_division(
    p_event bigint, p_division uuid, p_organisation uuid, p_expected text
) returns jsonb
language plpgsql set search_path = '' as $$
declare
    current_result_fingerprint text;
    review_fingerprint text;
    reviewed_draw_id uuid;
begin
    if p_expected is null then
        perform private.tm_finish_event_scope(p_event, p_organisation);
    else
        if p_expected !~ '^[a-f0-9]{32}$' then
            raise exception 'Review the division before finalising' using errcode = '22023';
        end if;
        perform private.tm_finish_event_lock(p_event, p_organisation);
        -- Use write locks on parents so new child matches or scores cannot
        -- enter this review while existing rows are being rechecked.
        perform 1 from public.tournament_divisions v
        where v.id = p_division and v.event_id = p_event for update nowait;
        perform 1 from public.draws d
        where d.division_id = p_division and d.event_id = p_event order by d.id for update nowait;
        perform 1 from public.draw_matches m join public.draws d on d.id = m.draw_id
        where d.division_id = p_division and d.event_id = p_event order by m.id for update of m nowait;
        perform 1 from public.draw_match_sets s
        join public.draw_matches m on m.id = s.match_id join public.draws d on d.id = m.draw_id
        where d.division_id = p_division and d.event_id = p_event order by s.id for share of s nowait;
        perform 1 from public.draw_entries e join public.draws d on d.id = e.draw_id
        where d.division_id = p_division and d.event_id = p_event order by e.id for share of e nowait;
        perform 1 from public.draw_groups g join public.draws d on d.id = g.draw_id
        where d.division_id = p_division and d.event_id = p_event order by g.id for share of g nowait;
        perform 1 from public.draw_standings s join public.draws d on d.id = s.draw_id
        where d.division_id = p_division and d.event_id = p_event order by s.id for share of s nowait;
        perform 1 from public.tournament_finalisations f
        where f.division_id = p_division for update nowait;
    end if;

    if not exists (
        select from public.tournament_divisions v
        where v.id = p_division and v.event_id = p_event and v.is_active is true
            and v.cancelled_at is null
    ) or exists (
        select from public.tournament_finalisations f
        where f.division_id = p_division and f.event_id <> p_event
    ) then
        raise exception 'Choose an active division in the reviewed event' using errcode = '42501';
    end if;

    if p_organisation is not null and exists (
        select from public.draws d
        where d.division_id = p_division and d.event_id = p_event and d.format = 'americano'
            and d.status <> 'archived' and (d.status <> 'completed' or d.completed_at is null)
    ) then
        raise exception 'Complete the rotation before finalising this division';
    end if;

    if not exists (
        select from public.draws d
        where d.division_id = p_division and d.event_id = p_event and d.status <> 'archived' and d.draw_kind = 'main'
    ) or exists (
        select from public.draws d where d.division_id = p_division and d.event_id = p_event and d.status <> 'archived' and (
            d.status not in ('published', 'in_progress', 'completed')
            or (d.format = 'group_knockout' and not exists (
                select from public.draw_matches m where m.draw_id = d.id and m.stage = 'knockout'
            ))
            or not exists (
                select from public.draw_matches m where m.draw_id = d.id and (
                    (d.format = 'americano' and m.americano_fixture_key is not null)
                    or exists (
                        select from public.draw_entries one join public.draw_entries two on two.draw_id = one.draw_id
                        where one.draw_id = d.id and one.id = m.entry_one_id and two.id = m.entry_two_id
                    )
                )
            )
        )
    ) or exists (
        select from public.draw_matches m join public.draws d on d.id = m.draw_id
        where d.division_id = p_division and d.event_id = p_event and d.status <> 'archived'
            and m.status not in ('completed', 'walkover', 'retired', 'cancelled')
    ) then
        raise exception 'Resolve every match, including placement and elimination rounds, first';
    end if;

    if exists (
        select from public.draw_standings s join public.draws d on d.id = s.draw_id
        where d.division_id = p_division and d.event_id = p_event and d.status <> 'archived'
            and s.requires_manual_resolution
    ) then
        raise exception 'Resolve tied group standings before finalising';
    end if;

    for reviewed_draw_id in
        select d.id from public.draws d
        where d.division_id = p_division and d.event_id = p_event and d.status <> 'archived'
    loop
        if exists (
            select from public.draw_matches m
            join public.draws source on source.id = m.draw_id and source.status <> 'archived'
            left join public.draw_matches winner on winner.id = m.winner_to_match_id
            left join public.draw_matches loser on loser.id = m.loser_to_match_id
            where (m.draw_id = reviewed_draw_id and (
                (m.winner_to_match_id is not null and (winner.draw_id is distinct from reviewed_draw_id
                    or m.winner_to_slot is null or winner.round_number <= m.round_number))
                or (m.loser_to_match_id is not null and (loser.draw_id is distinct from reviewed_draw_id
                    or m.loser_to_slot is null or loser.round_number <= m.round_number))
            )) or (m.draw_id <> reviewed_draw_id and (
                winner.draw_id = reviewed_draw_id or loser.draw_id = reviewed_draw_id
            ))
        ) or exists (
            select from public.draw_matches m cross join lateral
                (values (m.winner_to_match_id, m.winner_to_slot), (m.loser_to_match_id, m.loser_to_slot)) feed(target, slot)
            where m.draw_id = reviewed_draw_id and feed.target is not null
            group by feed.target, feed.slot having count(*) > 1
        ) or exists (
            select from public.draw_matches m where m.draw_id = reviewed_draw_id and (
                (m.group_id is not null and not exists (
                    select from public.draw_groups g where g.id = m.group_id and g.draw_id = reviewed_draw_id
                )) or exists (
                    select from unnest(array[m.entry_one_id, m.entry_two_id, m.winner_entry_id, m.loser_entry_id]) entrant(id)
                    where entrant.id is not null and not exists (
                        select from public.draw_entries e where e.id = entrant.id and e.draw_id = reviewed_draw_id
                    )
                )
            )
        ) then
            raise exception 'This draw has invalid result routes. Review the bracket before finalising' using errcode = '42501';
        end if;
    end loop;

    current_result_fingerprint := public.tm_result_fingerprint(p_division);
    -- Exclude fields written by finalisation so a successful request can be
    -- safely retried within the same session.
    with division_draws as materialized (
        select d.* from public.draws d
        where d.division_id = p_division and d.event_id = p_event and d.status <> 'archived'
    )
    select left(encode(sha256(convert_to(jsonb_build_array(
        p_event, p_division, p_organisation, auth.uid(), auth.jwt()->>'session_id', current_result_fingerprint,
        (select jsonb_agg(to_jsonb(d) - array['status', 'completed_at', 'updated_at'] order by d.id)
            from division_draws d),
        (select jsonb_agg(to_jsonb(m) order by m.id)
            from public.draw_matches m join division_draws d on d.id = m.draw_id),
        (select jsonb_agg(jsonb_build_array(e.id, e.team_name, e.player_one_id, e.player_two_id) order by e.id)
            from public.draw_entries e join division_draws d on d.id = e.draw_id),
        (select jsonb_agg(to_jsonb(s) order by s.id)
            from public.draw_standings s join division_draws d on d.id = s.draw_id)
    )::text, 'UTF8')), 'hex'), 32) into review_fingerprint;

    if p_expected is not null then
        if p_expected is distinct from review_fingerprint then
            raise exception 'The reviewed division results changed. Review them again before finalising' using errcode = '40001';
        end if;
        if not exists (
            select from public.tournament_finalisations f where f.division_id = p_division
                and f.event_id = p_event and f.fingerprint = current_result_fingerprint
        ) or exists (
            select from public.draws d where d.division_id = p_division and d.event_id = p_event
                and d.status <> 'archived' and (d.status <> 'completed' or d.completed_at is null)
        ) then
            update public.draws d
            set status = 'completed', completed_at = coalesce(d.completed_at, clock_timestamp()), updated_at = clock_timestamp()
            where d.division_id = p_division and d.event_id = p_event
                and d.status <> 'archived' and (d.status <> 'completed' or d.completed_at is null);
            insert into public.tournament_finalisations(division_id, event_id, fingerprint, finalised_by)
            values (p_division, p_event, current_result_fingerprint, auth.uid())
            on conflict (division_id) do update
            set fingerprint = excluded.fingerprint, finalised_by = excluded.finalised_by, finalised_at = clock_timestamp()
            where tournament_finalisations.event_id = excluded.event_id;
            if not found then
                raise exception 'The division finalisation changed' using errcode = '40001';
            end if;
            perform public.tm_log(p_event, 'division.finalised', jsonb_build_object(
                'division_id', p_division, 'fingerprint', current_result_fingerprint
            ));
        end if;
    end if;

    return jsonb_build_object('eventId', p_event::text, 'divisionId', p_division,
        'organisationId', p_organisation, 'fingerprint', review_fingerprint);
end;
$$;

create function public.tm_review_division_finalisation(p_event bigint, p_division uuid) returns jsonb
language sql security definer set search_path = '' as $$
    select private.tm_review_or_finalise_division(p_event, p_division, null, null);
$$;

create function public.tm_finalise_reviewed_division(p_event bigint, p_division uuid, p_expected text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if p_expected is null then
        raise exception 'Review the division before finalising' using errcode = '22023';
    end if;
    return private.tm_review_or_finalise_division(p_event, p_division, null, p_expected);
end;
$$;

create function public.tm_host_division_finalisation(
    p_organisation uuid, p_event bigint, p_division uuid, p_expected text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if p_organisation is null then
        raise exception 'Choose the reviewed host organisation' using errcode = '42501';
    end if;
    return private.tm_review_or_finalise_division(p_event, p_division, p_organisation, p_expected);
end;
$$;

revoke all on function private.tm_review_or_finalise_division(bigint, uuid, uuid, text),
    public.tm_review_division_finalisation(bigint, uuid), public.tm_finalise_reviewed_division(bigint, uuid, text),
    public.tm_host_division_finalisation(uuid, bigint, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.tm_review_division_finalisation(bigint, uuid),
    public.tm_finalise_reviewed_division(bigint, uuid, text),
    public.tm_host_division_finalisation(uuid, bigint, uuid, text) to authenticated;

-- Extend the exact live legacy staff snapshot without changing its access,
-- configuration or existing response keys. The host request uses its own scope.
do $platform_finish_snapshot$
declare
    definition text;
    original constant text := ' RETURN result;';
    replacement constant text := $new$ IF 'corrections' = ANY(caps)
  AND auth.jwt()->>'role' = 'authenticated'
  AND private.permission_actor_active()
  AND private.tm_finish_platform_allowed(p_event) THEN
  DECLARE finish_status jsonb := private.tm_tournament_finish_status(p_event);
  BEGIN
   IF finish_status IS NOT NULL THEN
    result := result || jsonb_build_object('tournamentFinish', finish_status);
   END IF;
  END;
 END IF;
 RETURN result;$new$;
begin
    select pg_get_functiondef(p.oid) into definition
    from pg_proc p
    where p.oid = to_regprocedure('public.tm_snapshot(bigint)')
        and p.prokind = 'f' and not p.proretset and p.prorettype = 'jsonb'::regtype
        and p.prolang = (select oid from pg_language where lanname = 'plpgsql')
        and p.provolatile = 's' and p.prosecdef and p.proconfig = array['search_path=public']
        and md5(regexp_replace(p.prosrc, '[[:space:]]+', '', 'g')) = '04ace81c76843843ee7a94422214dd42';

    if definition is null
        or length(definition) - length(replace(definition, original, '')) <> length(original) then
        raise exception 'Tournament finish requires the reviewed production staff snapshot'
            using errcode = '55000';
    end if;

    execute replace(definition, original, replacement);
end;
$platform_finish_snapshot$;

-- Compatibility section for the production tournament finish release.
-- Apply within the reviewed release transaction after installing the private finish reader.
do $reviewed_points_compat$
declare
  reader oid := to_regprocedure('public.get_event_points_sheet(bigint)');
  finish_reader oid := to_regprocedure('private.tm_tournament_finished_at(bigint)');
  reader_owner oid;
  reader_grants aclitem[];
  definition text;
  patch record;
begin
  select p.proowner,p.proacl into reader_owner,reader_grants
  from pg_proc p join pg_language l on l.oid=p.prolang
  where p.oid=reader and p.prokind='f' and not p.proretset and l.lanname='plpgsql'
    and p.prorettype='jsonb'::regtype and p.provolatile='s' and p.prosecdef
    and p.proargnames=array['p_event'] and p.proconfig=array['search_path=""']
    and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g')) in (
      'f08f4bb0422af2ef52ae3957f6feb3dc', -- Installed Live points sheet.
      'e86e44841dc4e94739205b321acceba3'  -- Tracked frozen-label points sheet.
    );
  if not found then
    raise exception 'The existing public event points sheet is outside the reviewed Live lineage' using errcode='55000';
  end if;

  if not exists (
    select from pg_proc p where p.oid=finish_reader and p.prokind='f' and not p.proretset
      and p.prorettype='timestamptz'::regtype and p.provolatile='s'
      and has_schema_privilege(reader_owner,p.pronamespace,'USAGE')
      and has_function_privilege(reader_owner,p.oid,'EXECUTE')
  ) then
    raise exception 'The event points sheet requires the reviewed private tournament finish reader' using errcode='55000';
  end if;

  if exists (
    select from (values
      ('public.calendar',array['is_manual','is_league','is_weekly','is_quick_event','cancelled_at']),
      ('public.tournament_divisions',array['is_active','cancelled_at']),
      ('public.draws',array['draw_kind'])
    ) r(relation,fields) cross join lateral unnest(r.fields) col(name)
    where not exists (select from pg_attribute a where a.attrelid=to_regclass(r.relation)
      and a.attnum>0 and not a.attisdropped and a.attname=col.name)
  ) then
    raise exception 'The same-day event points sheet requires the current Calendar, division and draw scope fields' using errcode='55000';
  end if;

  definition:=pg_get_functiondef(reader);
  for patch in select * from (values
    (
      $old$or coalesce(c.end_date,c.start_date)<(now() at time zone 'Africa/Johannesburg')::date)) then return null; end if;$old$,
      $new$or coalesce(c.end_date,c.start_date)<(now() at time zone 'Africa/Johannesburg')::date
      or (coalesce(c.end_date,c.start_date)=(now() at time zone 'Africa/Johannesburg')::date
        and c.is_manual is true and c.is_visible is true and c.cancelled_at is null
        and c.is_league is not true and c.is_weekly is not true and c.is_quick_event is not true
        and lower(btrim(coalesce(c.event_status,''))) not in ('draft','pending','private','cancelled','canceled','withdrawn','archived')
        and (private.tm_tournament_finished_at(c.id) at time zone 'Africa/Johannesburg')::date
          =(now() at time zone 'Africa/Johannesburg')::date))) then return null; end if;$new$
    ),(
      $old$and exists(select 1 from public.draws d where d.division_id=v.id and d.event_id=p_event and d.status='completed')
  ), awards as ($old$,
      $new$and exists(select 1 from public.draws d where d.division_id=v.id and d.event_id=p_event and d.status='completed')
      and ((v.is_active is true and v.cancelled_at is null
        and exists(select from public.draws d where d.division_id=v.id and d.event_id=p_event
          and d.draw_kind='main' and d.status='completed'))
        or exists(select from public.calendar legacy where legacy.id=p_event
          and (legacy.event_status in ('finished','completed')
            or coalesce(legacy.end_date,legacy.start_date)<(now() at time zone 'Africa/Johannesburg')::date)))
  ), awards as ($new$
    )
  ) v(before_text,after_text) loop
    if length(definition)-length(replace(definition,patch.before_text,'')) is distinct from length(patch.before_text) then
      raise exception 'The reviewed event points sheet integration point has changed' using errcode='55000';
    end if;
    definition:=replace(definition,patch.before_text,patch.after_text);
  end loop;

  -- Replacing the catalog definition preserves the existing function identity,
  -- owner, privileges, result serialization and rule-label behavior.
  execute definition;
  if not exists (select from pg_proc p where p.oid=reader
    and p.proowner=reader_owner and p.proacl is not distinct from reader_grants) then
    raise exception 'The replacement changed the existing event points sheet ownership or grants' using errcode='55000';
  end if;
end;
$reviewed_points_compat$;

notify pgrst, 'reload schema';
