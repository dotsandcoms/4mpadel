-- Shared Tournament Manager + mobile tournament notifications. Keep delivery
-- settings out of public draw JSON and out of the scheduling fingerprints.
create table private.draw_player_alerts (
  draw_id uuid primary key references public.draws(id) on delete cascade,
  publication_id uuid not null default gen_random_uuid(),
  enabled boolean not null
);
alter table private.draw_player_alerts enable row level security;
revoke all on private.draw_player_alerts from public, anon, authenticated, service_role;

-- A reopened draw needs a fresh decision, even if it reuses the same ID.
create function private.reset_draw_player_alerts() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from private.draw_player_alerts where draw_id=new.id;
  return new;
end $$;
revoke all on function private.reset_draw_player_alerts() from public,anon,authenticated,service_role;
create trigger reset_draw_player_alerts after update of status on public.draws
  for each row when (new.status in ('draft','archived') and old.status is distinct from new.status)
  execute function private.reset_draw_player_alerts();

-- Resolve actual sides only. Never follow possible winners through the bracket.
-- The same projection feeds Home and alert planning. Contact addresses stay private.
create function private.draw_player_fixtures(p_draw uuid)
returns table(email text, match_id uuid, round_label text, partner text, opponents text,
  starts_at timestamptz, court text, round_number integer, position_no integer)
language sql stable set search_path='' as $$
  with draw as materialized (
    select d.id,d.event_id,d.division_id,private.draw_rules_with_saved_roster(d.id,d.scoring_rules)->'americano' rotation
    from public.draws d join public.calendar c on c.id=d.event_id
    join public.tournament_divisions v on v.event_id=c.id and v.id=d.division_id
    where d.id=p_draw and d.status in ('published','in_progress')
      and v.is_active is true and v.cancelled_at is null
      and private.tm_finish_public_tournament(c) and private.tm_tournament_finished_at(c.id) is null
      and lower(coalesce(c.event_status,'')) not in ('finished','completed')
  ), matches as materialized (
    select m.*,d.event_id,d.division_id,
      s.event_id is not null managed,
      case when s.published_revision is not null then s.published_assignments->m.id::text end booking
    from draw d join public.draw_matches m on m.draw_id=d.id
    left join public.tournament_schedules s on s.event_id=d.event_id
    where m.status in ('scheduled','pending') and m.winner_entry_id is null and m.result_type is null
  ), fixtures as materialized (
    select fixture->>'id' as key,fixture from draw d,jsonb_array_elements(d.rotation->'fixtures') fixture
      where coalesce(fixture->'score','null')='null'
  ), players as materialized (
    select player->>'id' as key,player->>'name' as name,lower(btrim(player->>'email')) as email
    from draw d,jsonb_array_elements(d.rotation->'players') player
  ), people as (
    select m.id,side.n,person.slot,person.name,lower(btrim(person.address)) address
    from matches m
    cross join lateral (values (1,m.entry_one_id),(2,m.entry_two_id)) side(n,entry_id)
    join public.draw_entries e on e.id=side.entry_id and e.draw_id=m.draw_id and e.status='active'
    join public.event_registrations r on r.id=e.source_registration_id and r.event_id=m.event_id and r.division_id=m.division_id
    cross join lateral (values
      (1,e.player_one_name,r.email,e.player_one_id,e.snapshot->>'registration_email'),
      (2,e.player_two_name,r.partner_email,e.player_two_id,e.snapshot->>'partner_email')
    ) person(slot,name,address,player_id,frozen)
    where m.americano_fixture_key is null and coalesce(r.status,'') not in ('withdrawn','cancelled','canceled')
      and (person.player_id is null or exists (select from public.players p where p.id=person.player_id
        and lower(btrim(p.email))=lower(btrim(person.address))))
      and (person.frozen is null or lower(btrim(person.frozen))=lower(btrim(person.address)))
    union all
    select m.id,side.n,member.slot,roster.name,
      lower(btrim(case when member.key like '%:partner' then r.partner_email else r.email end))
    from matches m
    join fixtures f on f.key=m.americano_fixture_key
    cross join lateral (values (1,fixture->'one'),(2,fixture->'two')) side(n,keys)
    cross join lateral jsonb_array_elements_text(side.keys) with ordinality member(key,slot)
    join players roster on roster.key=member.key
    join public.event_registrations r on r.id::text=split_part(member.key,':',1)
      and r.event_id=m.event_id and r.division_id=m.division_id
    where (roster.email is null or roster.email=lower(btrim(case when member.key like '%:partner' then r.partner_email else r.email end)))
      and coalesce(r.status,'') not in ('withdrawn','cancelled','canceled')
  ), active as materialized (
    select p.* from people p join draw d on true
    join public.event_notification_participants(d.event_id,d.division_id) a on a.email=p.address
    where nullif(btrim(p.name),'') is not null and p.address<>''
  ), teams as (
    select id,n,string_agg(name,' & ' order by slot) names
    from active group by id,n having count(*)=2 and count(distinct address)=2
  ), released as (
    select m.*,
      case when not m.managed or (m.americano_fixture_key is not null and m.booking is null)
        then m.scheduled_start else (m.booking->>'scheduled_start')::timestamptz end kick_off,
      case when not m.managed or (m.americano_fixture_key is not null and m.booking is null)
        then m.court_name else m.booking->>'court_name' end court_label
    from matches m
  )
  select p.address,m.id,m.round_label,mate.name,rivals.names,m.kick_off,nullif(btrim(m.court_label),''),
    m.round_number::integer,m.bracket_position::integer
  from released m join active p on p.id=m.id
  join teams own on own.id=m.id and own.n=p.n
  join active mate on mate.id=m.id and mate.n=p.n and mate.slot<>p.slot
  left join teams rivals on rivals.id=m.id and rivals.n<>p.n
  where (m.kick_off is null or m.kick_off>statement_timestamp())
    and not exists (select from active other where other.id=m.id and other.n<>p.n and other.address=p.address)
    and (rivals.id is not null or (m.americano_fixture_key is null
      and (case when p.n=1 then m.entry_two_id else m.entry_one_id end) is null))
$$;
revoke all on function private.draw_player_fixtures(uuid) from public,anon,authenticated,service_role;

create function public.get_my_draw_fixtures() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare address text:=lower(btrim(auth.email()));
begin
  if auth.uid() is null or nullif(address,'') is null or private.permission_actor_active() is not true then
    raise exception 'Sign in to see your matches' using errcode='42501';
  end if;
  return (
    with entered as materialized (
      select distinct r.event_id,r.division_id from public.event_registrations r
      where address in (lower(btrim(r.email)),lower(btrim(r.partner_email)))
        and coalesce(r.status,'') not in ('withdrawn','cancelled','canceled')
    ), upcoming as (
      select c.id::text as "eventId",c.event_name as "eventName",c.venue,v.id as "divisionId",v.name as division,
        f.match_id as "matchId",f.round_label as round,f.partner,f.opponents,f.starts_at as "startsAt",f.court
      from entered e join public.calendar c on c.id=e.event_id
      join public.tournament_divisions v on v.id=e.division_id and v.event_id=c.id
      join public.draws d on d.event_id=c.id and d.division_id=v.id and d.status in ('published','in_progress')
      cross join lateral private.draw_player_fixtures(d.id) f
      where f.email=address and coalesce(c.end_date,c.start_date)>=(now() at time zone 'Africa/Johannesburg')::date
      order by f.starts_at nulls last,c.start_date,f.round_number,f.position_no,f.match_id limit 200
    )
    select coalesce(jsonb_agg(to_jsonb(u)),'[]') from upcoming u
  );
end $$;
revoke all on function public.get_my_draw_fixtures() from public,anon,authenticated,service_role;
grant execute on function public.get_my_draw_fixtures() to authenticated;

-- One initial alert per player and publication. The existing worker handles
-- quiet hours, device ownership, per-type opt-outs, retries and receipts.
create function private.plan_draw_player_alerts() returns void
language plpgsql set search_path='' as $$
declare item record;
begin
  for item in
    select distinct on (a.publication_id,f.email) a.publication_id,d.id draw_id,d.event_id,d.division_id,
      c.event_name,f.*
    from private.draw_player_alerts a join public.draws d on d.id=a.draw_id
    join public.calendar c on c.id=d.event_id
    cross join lateral private.draw_player_fixtures(d.id) f
    where a.enabled and d.status in ('published','in_progress') and f.starts_at>now() and f.opponents is not null
      and not exists (select from public.tournament_notification_jobs j where j.event_id=d.event_id
        and j.email=f.email and j.topic='draw-player:'||a.publication_id and j.fired_revision is not null)
    order by a.publication_id,f.email,f.starts_at,f.round_number,f.position_no,f.match_id
  loop
    perform public.plan_tournament_push(item.event_id,item.email,'draw-player:'||item.publication_id,
      item.publication_id::text,'draws_ready',item.event_name||' · Your first match',
      concat_ws(' · ',to_char(item.starts_at at time zone 'Africa/Johannesburg','DD Mon, HH24:MI')||' SAST',
        item.court,item.round_label,'With '||item.partner||' vs '||item.opponents),
      '/events/'||item.event_id||'?division='||item.division_id||'&match='||item.match_id||'&tab=Draws',
      jsonb_build_object('audience','participant','division_id',item.division_id,'draw_id',item.draw_id,
        'draw_fixture',item.match_id,'starts_at',item.starts_at,'court',item.court,
        'partner',item.partner,'opponents',item.opponents),
      now(),least(item.starts_at,now()+interval '24 hours'));
  end loop;
end $$;
revoke all on function private.plan_draw_player_alerts() from public,anon,authenticated,service_role;

-- Extend the installed worker in place so unrelated tournament jobs and
-- their existing grants are retained. Abort on incompatible predecessors.
do $worker$
declare patch record; definition text;
begin
  for patch in select * from (values
    ('public.notify_draw_published()'::regprocedure,
      $old$IF NEW.status='published'$old$,
      $new$IF EXISTS (SELECT FROM private.draw_player_alerts WHERE draw_id=NEW.id) THEN RETURN NEW; END IF;
 IF NEW.status='published'$new$),
    ('public.refresh_tournament_notifications()'::regprocedure,
      $old$IF kind IS NOT NULL THEN$old$,
      $new$IF kind='schedule_published' AND EXISTS (SELECT FROM private.draw_player_alerts WHERE draw_id=m.draw_id) THEN
       kind:=NULL;
      END IF;
      IF kind IS NOT NULL THEN$new$),
    ('public.refresh_tournament_notifications()'::regprocedure,
      $old$FOR j IN SELECT * FROM tournament_notification_jobs WHERE active$old$,
      $new$PERFORM private.plan_draw_player_alerts();
 FOR j IN SELECT * FROM tournament_notification_jobs WHERE active$new$),
    ('public.push_delivery_context(uuid)'::regprocedure,
      $old$IF j.data ? 'match_id' THEN$old$,
      $new$IF j.data ? 'draw_fixture' THEN
   valid:=valid AND EXISTS (
     SELECT FROM private.draw_player_alerts a CROSS JOIN LATERAL private.draw_player_fixtures(a.draw_id) f
     WHERE a.enabled AND a.draw_id=(j.data->>'draw_id')::uuid AND a.publication_id::text=j.revision
       AND f.email=o.email AND f.match_id=(j.data->>'draw_fixture')::uuid
       AND f.starts_at=(j.data->>'starts_at')::timestamptz AND f.court IS NOT DISTINCT FROM j.data->>'court'
       AND f.partner=j.data->>'partner' AND f.opponents=j.data->>'opponents');
  END IF;
  IF j.data ? 'match_id' THEN$new$)
  ) edits(routine,original,replacement) loop
    definition:=pg_get_functiondef(patch.routine);
    if cardinality(string_to_array(definition,patch.original))<>2 then
      raise exception 'Review the installed draw alert dependency %',patch.routine using errcode='55000';
    end if;
    execute replace(definition,patch.original,patch.replacement);
  end loop;
end $worker$;

-- Publishing is a narrower permission than editing the draw. Direct Event
-- Manager grants must name this exact event. An empty grant is never global.
create function private.draw_publication_access(p_event bigint,p_org uuid,p_lock boolean)
returns void language plpgsql set search_path='' as $$
begin
  if auth.uid() is null or private.permission_actor_active() is not true
    or auth.jwt()->>'role' is distinct from 'authenticated' then
    raise exception 'Sign in again to publish a draw' using errcode='42501';
  end if;
  if p_org is not null then
    perform private.tm_fixed_draw_scope(p_event,p_org,p_lock);
  elsif 'draws'=any(public.tm_capabilities(p_event)) then
    if p_lock then
      perform from public.tournament_access where event_id=p_event and user_id=auth.uid() for share nowait;
      perform public.tm_require(p_event,'draws');
    end if;
  elsif private.tm_assigned_draw_score_allowed(p_event) is true then
    if p_lock then perform private.tm_lock_assigned_draw_score_event(p_event); end if;
  else
    raise exception 'Draw publication access is required for this tournament' using errcode='42501';
  end if;
end $$;
revoke all on function private.draw_publication_access(bigint,uuid,boolean) from public,anon,authenticated,service_role;

-- Reuse the complete reviewed rotation validator and private court projection
-- for publication by staff. All other actions retain the host-only gate.
do $rotation$
declare definition text:=pg_get_functiondef('public.tm_host_rotation_preparation(uuid,bigint,text,jsonb)'::regprocedure);
  gate text:=$gate$perform private.tm_rotation_scope(p_event,p_organisation,p_action='publish_draw');$gate$;
begin
  if cardinality(string_to_array(definition,gate))<>2 then raise exception 'Review the rotation publication contract'; end if;
  execute replace(definition,gate,$replacement$
    if p_action='publish_draw' and exists (
      -- A draft can have an alert decision only inside tm_draw_publication.
      select from private.draw_player_alerts a join public.draws target on target.id=a.draw_id
        where target.id=(p_payload->>'p_draw')::uuid and target.event_id=p_event and target.status='draft'
    ) and exists (
      select from public.calendar event where event.id=p_event and event.organisation_id=p_organisation
        and private.tm_finish_public_tournament(event) and private.tm_tournament_finished_at(p_event) is null
    ) and ('draws'=any(public.tm_capabilities(p_event)) or private.tm_assigned_draw_score_allowed(p_event)) then
      perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
      perform private.draw_publication_access(p_event,null,true);
    else
      perform private.tm_rotation_scope(p_event,p_organisation,p_action='publish_draw');
    end if;
  $replacement$);
end $rotation$;

create function private.draw_publication_token(d public.draws) returns text
language sql stable set search_path='' as $$
  select md5(jsonb_build_array(auth.uid(),auth.jwt()->>'session_id',private.tm_fixed_draw_token(d.id),
    (select to_jsonb(a) from private.draw_player_alerts a where a.draw_id=d.id),
    (select s.published_revision from public.tournament_schedules s where s.event_id=d.event_id),
    (select to_jsonb(plan) from private.host_rotation_draft_schedules plan where plan.draw_id=d.id))::text)
$$;
revoke all on function private.draw_publication_token(public.draws) from public,anon,authenticated,service_role;

-- The read returns only the named sides, never the full snapshots or contacts.
-- p_draw is supplied only on confirmation. Alert choice and publication commit
-- together, before any of the legacy publication triggers can enqueue a push.
create function public.tm_draw_publication(p_event bigint,p_organisation uuid,
  p_draw uuid default null,p_review text default null,p_notify boolean default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  event public.calendar;
  draft public.draws;
  prep public.tournament_confirmations;
  available boolean;
  result jsonb;
begin
  perform private.draw_publication_access(p_event,p_organisation,false);
  if p_draw is not null then
    perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
    perform pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
    perform private.draw_publication_access(p_event,p_organisation,true);
    perform from public.calendar where id=p_event for share nowait;
  end if;
  select * into event from public.calendar where id=p_event and is_manual;
  available:=private.tm_finish_public_tournament(event) and private.tm_tournament_finished_at(p_event) is null
    and lower(coalesce(event.event_status,'')) not in ('finished','completed');
  if p_draw is not null then
    if available is not true or p_notify is null or p_review is null then
      raise exception 'Review a public, active tournament before publishing' using errcode='42501';
    end if;
    select d.* into draft from public.draws d join public.tournament_divisions v on v.id=d.division_id
      where d.id=p_draw and d.event_id=p_event and v.event_id=p_event and v.cancelled_at is null and v.is_active
        and d.draw_kind='main' and d.status in ('draft','published','in_progress') for update of d nowait;
    if not found then raise exception 'Refresh the saved division draw' using errcode='40001'; end if;
    perform private.tm_fixed_draw_lock_division(p_event,draft.division_id);
    perform from public.draw_matches where draw_id=p_draw for share nowait;
    perform from public.draw_entries where draw_id=p_draw for share nowait;
    if p_review is distinct from private.draw_publication_token(draft) then
      raise exception 'The draw or alert settings changed. Refresh and review again.' using errcode='40001';
    end if;
    insert into private.draw_player_alerts(draw_id,enabled) values(p_draw,p_notify)
      on conflict(draw_id) do update set enabled=excluded.enabled;
    if draft.status='draft' then
      select * into prep from public.tournament_confirmations
        where event_id=p_event and division_id=draft.division_id;
      if prep.players_confirmed_at is null or prep.format_confirmed_at is null
        or (draft.format<>'americano' and prep.seeds_confirmed_at is null)
        or prep.players_fingerprint is distinct from public.tm_player_fingerprint(draft.division_id)
        or draft.scoring_rules->>'preparation_revision' is distinct from prep.revision::text
        or draft.published_at is not null or draft.completed_at is not null
        or not exists(select from public.draw_matches where draw_id=p_draw)
        or exists(select from public.tournament_finalisations where division_id=draft.division_id) then
        raise exception 'Confirm preparation and save a fresh draw first' using errcode='40001';
      end if;
      if draft.format='americano' and prep.review ? '_host_licences' then
        perform public.tm_host_rotation_preparation(event.organisation_id,p_event,'publish_draw',
          jsonb_build_object('p_draw',draft.id,'p_expected',draft.updated_at,'p_draw_token',private.tm_fixed_draw_token(draft.id)));
      elsif draft.format<>'americano' and (prep.review ? '_host_licences' or draft.scoring_rules ? 'native_seed_edition') then
        perform private.tm_fixed_draw_lock_draft(p_event,p_draw,private.tm_fixed_draw_token(p_draw),false);
        perform private.tm_fixed_draw_publish(event,draft,draft.updated_at);
      else
        -- Older platform drafts contain contacts in publicly readable snapshots.
        update public.draw_entries set snapshot=snapshot-'registration_email'-'partner_email'
          where draw_id=p_draw and snapshot ?| array['registration_email','partner_email'];
        if 'draws'=any(public.tm_capabilities(p_event)) then
          perform public.tm_publish_draw(p_event,p_draw,draft.updated_at);
        else
          -- Same preparation checks as tm_publish_draw above, without giving
          -- an assigned manager broader Tournament Manager write access.
          update public.draws set status='published',published_at=now(),updated_at=clock_timestamp()
            where id=p_draw and status='draft';
          perform public.tm_log(p_event,'draw.published',jsonb_build_object('division_id',draft.division_id,'draw_id',p_draw));
        end if;
      end if;
    end if;
    perform public.tm_log(p_event,'draw.player_alerts',jsonb_build_object('draw_id',p_draw,'enabled',p_notify));
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',d.id,'division_id',d.division_id,'status',d.status,'format',d.format,'updated_at',d.updated_at,
    'review',private.draw_publication_token(d),'notify',coalesce(a.enabled,false),
    'matches',(select count(*) from public.draw_matches m where m.draw_id=d.id),
    'pairings',case when d.status='draft' then (
      select jsonb_agg(jsonb_build_object('round',m.round_label,'one',coalesce(x.team_name,sides.one),
        'two',coalesce(y.team_name,sides.two),'bye',m.status='walkover') order by m.round_number,m.bracket_position,m.id)
      from public.draw_matches m
      left join public.draw_entries x on x.id=m.entry_one_id and x.draw_id=d.id
      left join public.draw_entries y on y.id=m.entry_two_id and y.draw_id=d.id
      left join lateral (
        select string_agg(person->>'name',' & ' order by person->>'id') filter(where f->'one' ? (person->>'id')) as one,
          string_agg(person->>'name',' & ' order by person->>'id') filter(where f->'two' ? (person->>'id')) as two
        from jsonb_array_elements(d.scoring_rules#>'{americano,fixtures}') f,
          jsonb_array_elements(d.scoring_rules#>'{americano,players}') person
        where f->>'id'=m.americano_fixture_key
      ) sides on m.americano_fixture_key is not null where m.draw_id=d.id
    ) end
  ) order by d.id),'[]') into result
  from public.draws d join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
    left join private.draw_player_alerts a on a.draw_id=d.id
    where d.event_id=p_event and d.draw_kind='main' and d.status in ('draft','published','in_progress')
      and v.is_active and v.cancelled_at is null;
  return jsonb_build_object('eventId',p_event::text,'organisationId',p_organisation,'available',available,'draws',result);
exception when lock_not_available then
  raise exception 'The tournament is changing. Refresh and review the draw again.' using errcode='40001';
end $$;
revoke all on function public.tm_draw_publication(bigint,uuid,uuid,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.tm_draw_publication(bigint,uuid,uuid,text,boolean) to authenticated;

notify pgrst,'reload schema';
