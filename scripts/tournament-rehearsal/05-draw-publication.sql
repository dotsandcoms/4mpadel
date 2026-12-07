-- Controlled staging release after the staff read and draw preparation packages.
-- The independently verified isolated connection must set fourm.rehearsal_target
-- to 'isolated-staging' for this transaction. No existing draw policy is replaced.
do $draw_publication$
declare
  mismatch text;
begin
  if current_setting('fourm.rehearsal_target', true) is distinct from 'isolated-staging' then
    raise exception using errcode = '55000', message = 'Draw publication requires an explicit isolated staging target.';
  end if;

  if (select count(*) from pg_roles where rolname in ('anon', 'authenticated', 'service_role')) <> 3
    or not exists (select from pg_roles where rolname = current_user and (rolsuper or rolbypassrls))
    or to_regnamespace('private') is null
    or not has_schema_privilege(current_user, 'private', 'CREATE')
    or not has_schema_privilege(current_user, 'public', 'CREATE') then
    raise exception using errcode = '55000', message = 'Draw publication requires the reviewed staging owner, schemas and API roles.';
  end if;

  select string_agg(v.signature, ', ' order by v.signature) into mismatch
  from (values
    ('public.tm_require(bigint,text)', 'void'),
    ('public.tm_log(bigint,text,jsonb)', 'void'),
    ('public.tm_player_fingerprint(uuid)', 'text'),
    ('public.tm_source_fingerprint(bigint)', 'text'),
    ('public.tm_host_draw_preparation(uuid,bigint,text,jsonb)', 'jsonb'),
    ('private.tm_prepare_event(bigint,uuid,boolean)', 'public.calendar')
  ) v(signature, return_type)
  left join pg_proc p on p.oid = to_regprocedure(v.signature)
  where p.prorettype is distinct from to_regtype(v.return_type) or p.prokind <> 'f' or p.proretset
    or not has_function_privilege(current_user, p.oid, 'EXECUTE');
  if mismatch is not null or to_regprocedure('private.tm_prepare_division(bigint,uuid)') is null then
    raise exception 'Draw publication requires the reviewed preparation routines: %',
      coalesce(mismatch, 'private.tm_prepare_division(bigint,uuid)') using errcode = '55000';
  end if;

  with expected as (
    select relation, field, types
    from (values
      ('public.calendar', array['timestamptz'], array['cancelled_at']),
      ('public.calendar', array['text'], array['event_status','registration_access','sanction_status']),
      ('public.calendar', array['bool'], array['is_manual','is_visible']),
      ('public.tournament_divisions', array['timestamptz'], array['cancelled_at']),
      ('public.tournament_divisions', array['bool'], array['is_active']),
      ('public.draws', array['timestamptz'], array['published_at','updated_at']),
      ('public.draw_matches', array['timestamptz'], array['scheduled_start','scheduled_end','updated_at']),
      ('public.draw_matches', array['text'], array['court_name','americano_fixture_key']),
      ('public.draw_entries', array['int8'], array['player_one_id','player_two_id']),
      ('public.draw_entries', array['jsonb'], array['snapshot']),
      ('public.draw_groups', array['uuid'], array['id','draw_id']),
      ('public.tournament_schedules', array['timestamptz'], array['updated_at']),
      ('public.tournament_schedules', array['jsonb'], array['fixtures','assignments','published_assignments']),
      ('public.tournament_schedules', array['text'], array['source_fingerprint','status']),
      ('public.event_play_days', array['time'], array['start_time','end_time']),
      ('public.event_play_days', array['int2','int4'], array['courts_count']),
      ('public.event_play_days', array['bool'], array['is_active','is_removed']),
      ('public.draw_player_reviews', array['jsonb'], array['state']),
      ('private.host_rotation_draft_schedules', array['uuid'], array['draw_id','organisation_id']),
      ('private.host_rotation_draft_schedules', array['jsonb'], array['match_versions','bookings']),
      ('private.host_rotation_draft_schedules', array['int4'], array['match_minutes','rest_minutes'])
    ) v(relation, types, fields) cross join lateral unnest(v.fields) as f(field)
  )
  select string_agg(e.relation || '.' || e.field, ', ' order by e.relation,e.field) into mismatch
  from expected e
  left join pg_class c on c.oid = to_regclass(e.relation) and c.relkind in ('r','p')
  left join pg_attribute a on a.attrelid = c.oid and a.attname = e.field and a.attnum > 0 and not a.attisdropped
  where a.atttypid is null or not exists (select from unnest(e.types) typ where a.atttypid = to_regtype(typ))
    or not has_table_privilege(current_user,c.oid,'SELECT');
  if mismatch is not null or not has_table_privilege(current_user, 'public.draws', 'TRIGGER') then
    raise exception 'Draw publication needs the reviewed staging schema: %',
      coalesce(mismatch, 'public.draws TRIGGER') using errcode = '55000';
  end if;

  select string_agg(signature, ', ' order by signature) into mismatch
  from (values
    ('public.tm_match_players(uuid)'), ('private.tm_rotation_court_occupancy(bigint,uuid)'),
    ('private.tm_rotation_owned_by_timetable(bigint,uuid)'), ('private.tm_project_rotation_courts(uuid,jsonb)'),
    ('private.tm_validate_rotation_draft_schedule(bigint,uuid)'), ('private.tm_guard_rotation_draft_publication()'),
    ('private.tm_draw_publication_schedule_inputs(bigint,uuid)'),
    ('private.tm_review_publish_draw(bigint,uuid,timestamptz,uuid)'), ('public.tm_publish_draw(bigint,uuid,timestamptz)')
  ) v(signature) where to_regprocedure(v.signature) is not null;
  if mismatch is not null or exists (
    select from pg_trigger where tgrelid = 'public.draws'::regclass and tgname = 'tm_guard_rotation_draft_publication'
  ) then
    raise exception 'Draw publication overlaps installed objects: %',
      coalesce(mismatch, 'tm_guard_rotation_draft_publication trigger') using errcode = '55000';
  end if;

  -- Canonical fixture identity, private rotation and timetable contracts.
  -- Fixture player identities from 20260916110000.
  CREATE FUNCTION public.tm_match_players(p_match uuid) RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
   WITH RECURSIVE feeder AS (
   SELECT id,draw_id,entry_one_id,entry_two_id,ARRAY[id] AS seen FROM public.draw_matches WHERE id=p_match
   UNION ALL
   SELECT m.id,m.draw_id,m.entry_one_id,m.entry_two_id,f.seen||m.id FROM public.draw_matches m JOIN feeder f ON m.draw_id=f.draw_id AND (m.winner_to_match_id=f.id OR m.loser_to_match_id=f.id) WHERE NOT m.id=ANY(f.seen)
   ), entrants AS (SELECT DISTINCT e.* FROM public.draw_entries e JOIN feeder f ON e.id IN(f.entry_one_id,f.entry_two_id)), keys AS (
   SELECT unnest(ARRAY[CASE WHEN player_one_id IS NOT NULL THEN 'player:'||player_one_id END,CASE WHEN player_two_id IS NOT NULL THEN 'player:'||player_two_id END,
   CASE WHEN NULLIF(snapshot->>'registration_email','') IS NOT NULL THEN 'email:'||lower(snapshot->>'registration_email') END,CASE WHEN NULLIF(snapshot->>'partner_email','') IS NOT NULL THEN 'email:'||lower(snapshot->>'partner_email') END,
   CASE WHEN player_one_id IS NULL AND NULLIF(snapshot->>'registration_email','') IS NULL THEN 'name:'||lower(trim(player_one_name)) END,
   CASE WHEN player_two_id IS NULL AND NULLIF(snapshot->>'partner_email','') IS NULL THEN 'name:'||lower(trim(player_two_name)) END]) AS key FROM entrants
   UNION ALL
   SELECT 'email:'||lower(CASE WHEN pid LIKE '%:partner' THEN r.partner_email ELSE r.email END) FROM public.draw_matches m JOIN public.draws d ON d.id=m.draw_id CROSS JOIN LATERAL jsonb_array_elements(d.scoring_rules->'americano'->'fixtures') f CROSS JOIN LATERAL jsonb_array_elements_text((f->'one')||(f->'two')) pid JOIN public.event_registrations r ON r.id::text=replace(pid,':partner','') WHERE m.id=p_match AND f->>'id'=m.americano_fixture_key
   ) SELECT COALESCE(array_agg(DISTINCT key) FILTER(WHERE key IS NOT NULL),'{}') FROM keys;
  $$;

  -- Existing court reservations from 20261120083443.
  create function private.tm_rotation_court_occupancy(p_event bigint,p_draw uuid)
  returns table(court text,starts timestamptz,finishes timestamptz,players text[])
  language sql stable set search_path = '' as $$
  with event_matches as (
      select m.id,m.draw_id,m.court_name,m.scheduled_start,m.scheduled_end,m.status
      from public.draw_matches m join public.draws d on d.id=m.draw_id
      where d.event_id=p_event and d.id<>p_draw and d.status<>'archived' and m.status<>'cancelled'
  ), saved as (
      select a.key,a.value,
          coalesce(m.draw_id,(select (f->>'draw_id')::uuid from jsonb_array_elements(s.fixtures) f where f->>'id'=a.key limit 1)) owner_draw,
          m.id match_id
      from public.tournament_schedules s
      cross join lateral (
          select key,value from jsonb_each(s.assignments)
          union select key,value from jsonb_each(s.published_assignments)
      ) a left join event_matches m on m.id::text=a.key
      where s.event_id=p_event
  )
  select m.court_name,m.scheduled_start,coalesce(m.scheduled_end,m.scheduled_start+interval '30 minutes'),public.tm_match_players(m.id)
  from event_matches m where m.scheduled_start is not null
  union all
  select b.value->>'court_name',(b.value->>'scheduled_start')::timestamptz,(b.value->>'scheduled_end')::timestamptz,
      case when b.match_id is not null then public.tm_match_players(b.match_id)
          when b.owner_draw is not null then (
              select array_agg(distinct key) from event_matches m cross join lateral unnest(public.tm_match_players(m.id)) key
              where m.draw_id=b.owner_draw
          )
      end
  from saved b where b.owner_draw is distinct from p_draw
      and b.value->>'scheduled_start' is not null and b.value->>'scheduled_end' is not null
  $$;

  -- Reviewed private rotation court plans from 20261120085840.
  create function private.tm_rotation_owned_by_timetable(p_event bigint,p_draw uuid)
  returns boolean language sql stable set search_path = '' as $$
      select exists(
          select 1 from public.tournament_schedules s where s.event_id=p_event and (
              exists(select 1 from jsonb_array_elements(s.fixtures) f where f->>'draw_id'=p_draw::text)
              or exists(select 1 from public.draw_matches m where m.draw_id=p_draw and
                  (s.assignments ? m.id::text or s.published_assignments ? m.id::text))
          )
      )
  $$;

  create function private.tm_project_rotation_courts(p_draw uuid,p_bookings jsonb) returns integer
  language plpgsql set search_path = '' as $$
  declare
      updated timestamptz:=clock_timestamp();
      changed integer;
  begin
      update public.draw_matches m set court_name=b.court,
          scheduled_start=b.starts,scheduled_end=b.finishes,status='scheduled',updated_at=updated
      from jsonb_to_recordset(p_bookings) b("matchId" uuid,court text,starts timestamptz,finishes timestamptz,expected timestamptz)
      where m.id=b."matchId" and m.draw_id=p_draw and m.updated_at=b.expected
          and m.status in ('pending','scheduled') and m.scheduled_start is null and m.scheduled_end is null;
      get diagnostics changed=row_count;
      if changed<>jsonb_array_length(p_bookings) then raise exception 'A reviewed match could not be booked'; end if;

      update public.draws d set scoring_rules=jsonb_set(d.scoring_rules,'{americano,fixtures}',(
          select jsonb_agg(case when b.fixture is null then f.item
              else f.item||jsonb_build_object('scheduled_start',b.starts,'scheduled_end',b.finishes) end order by f.ord)
          from jsonb_array_elements(d.scoring_rules->'americano'->'fixtures') with ordinality f(item,ord)
          left join jsonb_to_recordset(p_bookings) b(fixture text,starts timestamptz,finishes timestamptz) on b.fixture=f.item->>'id'
      )),updated_at=updated where d.id=p_draw;
      return changed;
  end;
  $$;

  -- Confirm the saved selections rather than generating a different plan when a
  -- court elsewhere becomes free. Refuse stale players/fixtures and new clashes.
  create function private.tm_validate_rotation_draft_schedule(p_event bigint,p_draw uuid)
  returns jsonb language plpgsql set search_path = '' as $$
  declare
      d public.draws;
      plan private.host_rotation_draft_schedules;
      versions jsonb;
      modern_dates jsonb;
      legacy_dates jsonb;
      changed boolean;
  begin
      select * into plan from private.host_rotation_draft_schedules where draw_id=p_draw for update;
      if not found then return null; end if;
      select * into d from public.draws where id=p_draw and event_id=p_event;
      perform 1 from public.calendar c join public.organisations o on o.id=c.organisation_id
          where c.id=p_event and c.organisation_id=plan.organisation_id and o.status='approved'
          and c.is_visible is true and c.is_manual is true and c.event_status is distinct from 'cancelled' for share of c,o;
      if not found or d.id is null or d.status<>'draft' or d.format<>'americano' or d.draw_kind<>'main' then
          raise exception 'Choose the private main rotation and make its event public before publishing the court times';
      end if;
      if private.tm_rotation_owned_by_timetable(p_event,p_draw) then
          raise exception 'This rotation belongs to the Tournament Manager schedule. Keep its reserved courts there';
      end if;

      perform 1 from public.draw_matches where draw_id=p_draw order by id for update;
      perform 1 from public.event_play_days where event_id=p_event order by play_date for share;
      perform 1 from public.draw_player_reviews where event_id=p_event and division_id=d.division_id for share;
      select jsonb_object_agg(id::text,updated_at) into versions from public.draw_matches where draw_id=p_draw;
      select settings->'divisionDays'->d.division_id::text into modern_dates from public.tournament_workspace where event_id=p_event;
      select state->'workflow'->'play_dates' into legacy_dates from public.draw_player_reviews
          where event_id=p_event and division_id=d.division_id;

      if plan.match_versions is distinct from versions
          or jsonb_array_length(plan.bookings) is distinct from (select count(*)::integer from public.draw_matches where draw_id=p_draw)
          or (select count(distinct b->>'matchId') from jsonb_array_elements(plan.bookings) b)<>jsonb_array_length(plan.bookings)
          or jsonb_array_length(plan.bookings)=0 then
          raise exception 'The saved draft court plan no longer matches the fixtures. Review the private court times again';
      end if;
      with booked as (
          select b.*,public.tm_match_players(m.id) people
          from jsonb_to_recordset(plan.bookings) b("matchId" uuid,fixture text,round integer,wave integer,court text,
                  starts timestamptz,finishes timestamptz,expected timestamptz)
          left join public.draw_matches m on m.id=b."matchId" and m.draw_id=p_draw
      ), occupied as materialized (
          select * from private.tm_rotation_court_occupancy(p_event,p_draw)
      ), waves as (
          select b.round,b.wave,min(b.starts) first_start,max(b.finishes) last_finish,
              count(distinct b.starts) start_count,count(distinct b.finishes) finish_count,
              lag(max(b.finishes)) over(order by b.round,b.wave) previous_finish,
              lag(b.round) over(order by b.round,b.wave) previous_round
          from booked b group by b.round,b.wave
      )
      select exists (
          select 1 from booked b
          left join public.draw_matches m on m.id=b."matchId" and m.draw_id=p_draw
          left join jsonb_to_recordset(d.scoring_rules->'americano'->'fixtures') f(id text,round integer,wave integer,court integer)
              on f.id=m.americano_fixture_key
          where m.id is null or m.updated_at is distinct from b.expected or m.status<>'pending'
              or m.scheduled_start is not null or m.scheduled_end is not null
              or f.id is distinct from b.fixture or f.round is distinct from b.round or f.wave is distinct from b.wave
              or b.court is distinct from 'Court '||f.court
              or b.starts is null or b.finishes is null or b.finishes-b.starts<>make_interval(mins=>plan.match_minutes)
              or not exists (
                  select 1 from public.event_play_days day where day.event_id=p_event and day.is_active
                      and not coalesce(day.is_removed,false) and day.courts_count>=f.court and day.end_time>day.start_time
                      and b.starts>=(day.play_date+day.start_time) at time zone 'Africa/Johannesburg'
                      and b.finishes<=(day.play_date+day.end_time) at time zone 'Africa/Johannesburg'
                      and (jsonb_typeof(modern_dates) is distinct from 'array' or modern_dates='[]' or modern_dates ? day.play_date::text)
                      and (jsonb_typeof(legacy_dates) is distinct from 'array' or legacy_dates ? day.play_date::text)
              ) or exists (
                  select 1 from occupied o
                  where o.starts<b.finishes and o.finishes>b.starts and (o.court=b.court or o.players is null or o.players && b.people)
              )
      ) or exists (
          select 1 from waves w where w.start_count<>1 or w.finish_count<>1
              or w.first_start<w.previous_finish+case when w.previous_round<>w.round then make_interval(mins=>plan.rest_minutes) else interval '0' end
      ) into changed;
      if changed then raise exception 'A saved draft court time is no longer available. Review the private plan again'; end if;
      return plan.bookings;
  end;
  $$;

  -- Alternate legacy writers cannot silently publish a staged plan without its
  -- durable projection. They may publish an ordinary unscheduled draft as before.
  create function private.tm_guard_rotation_draft_publication() returns trigger
  language plpgsql security definer set search_path = '' as $$
  begin
      if exists (
          select 1 from private.host_rotation_draft_schedules plan
          cross join lateral jsonb_to_recordset(plan.bookings) b("matchId" uuid,fixture text,court text,starts timestamptz,finishes timestamptz)
          left join public.draw_matches m on m.id=b."matchId" and m.draw_id=new.id and m.americano_fixture_key=b.fixture
          left join jsonb_to_recordset(new.scoring_rules->'americano'->'fixtures') f(id text,scheduled_start timestamptz,scheduled_end timestamptz)
              on f.id=b.fixture
          where plan.draw_id=new.id and (
              not exists(select 1 from public.calendar c where c.id=new.event_id and c.organisation_id=plan.organisation_id)
              or m.id is null or m.court_name is distinct from b.court
              or m.scheduled_start is distinct from b.starts or m.scheduled_end is distinct from b.finishes
              or f.scheduled_start is distinct from b.starts or f.scheduled_end is distinct from b.finishes
          )
      ) then
          raise exception 'Publish this private court plan from the reviewed Tournament Manager draw';
      end if;
      return new;
  end;
  $$;
  create trigger tm_guard_rotation_draft_publication
  before update of status on public.draws for each row
  when (old.status='draft' and new.status in ('published','in_progress','completed'))
  execute function private.tm_guard_rotation_draft_publication();

  -- Publication-only timetable fingerprint from 20261201130935.
  create function private.tm_draw_publication_schedule_inputs(p_event bigint,p_draw uuid) returns text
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

  create function private.tm_review_publish_draw(p_event bigint, p_draw uuid, p_expected timestamptz, p_host_organisation uuid)
  returns void language plpgsql security definer set search_path = '' as $publish$
  declare
    event public.calendar;
    draw public.draws;
    confirmation public.tournament_confirmations;
    target_division uuid;
    has_rotation_plan boolean;
    expected_format text;
    bookings jsonb;
    previous_source text;
    previous_inputs text;
  begin
    if p_host_organisation is null then
      perform public.tm_require(p_event,'draws');
    end if;
    perform pg_advisory_xact_lock(hashtextextended('tm:' || p_event,0));
    event := private.tm_prepare_event(p_event,p_host_organisation,true);

    -- Staging's existing public policies admit published status. Require the
    -- exact Calendar visibility and sanction first, while that row is locked.
    if event.is_visible is distinct from true or event.cancelled_at is not null
      or lower(coalesce(event.event_status,'')) in ('draft','pending','private','withdrawn','cancelled','canceled')
      or coalesce(nullif(event.registration_access,''),'public') <> 'public'
      or coalesce(nullif(event.sanction_status,''),'approved') <> 'approved' then
      raise exception 'Make the active event public and confirm its sanction before publishing a draw';
    end if;

    select d.division_id, plan.draw_id is not null into target_division, has_rotation_plan from public.draws d
    left join private.host_rotation_draft_schedules plan on plan.draw_id = d.id
    where d.id = p_draw and d.event_id = p_event;
    if not found then
      raise exception 'Draw changed. Reload and preview again' using errcode = '40001';
    end if;
    if has_rotation_plan then
      perform pg_advisory_xact_lock(hashtextextended(target_division::text,0));
      perform pg_advisory_xact_lock(hashtextextended('draw-courts:' || p_event,0));
    end if;
    perform private.tm_prepare_division(p_event,target_division);

    select d.* into draw from public.draws d where d.id = p_draw and d.event_id = p_event
      and d.division_id = target_division for update;
    if not found or draw.status <> 'draft' or draw.updated_at is distinct from p_expected then
      raise exception 'Draw changed. Reload and preview again' using errcode = '40001';
    end if;
    select c.* into confirmation from public.tournament_confirmations c
    where c.event_id = p_event and c.division_id = draw.division_id for share;
    if not found or confirmation.players_confirmed_at is null or confirmation.format_confirmed_at is null
      or confirmation.players_fingerprint is distinct from public.tm_player_fingerprint(draw.division_id)
      or (draw.format <> 'americano' and confirmation.seeds_confirmed_at is null) then
      raise exception 'Preparation needs confirmation';
    end if;
    expected_format := case when confirmation.configuration->>'format' = 'team_americano' then 'americano'
      else confirmation.configuration->>'format' end;
    if draw.scoring_rules->>'preparation_revision' is distinct from confirmation.revision::text
      or draw.format is distinct from expected_format then
      raise exception 'Preparation changed. Generate and save a fresh preview' using errcode = '40001';
    end if;
    if not exists (select from public.draw_matches m where m.draw_id = draw.id) then
      raise exception 'Generate a draw first';
    end if;

    if not has_rotation_plan then
      select s.source_fingerprint, private.tm_draw_publication_schedule_inputs(p_event,p_draw)
        into previous_source, previous_inputs
      from public.tournament_schedules s
      where s.event_id = p_event and s.status = 'draft' and s.source_fingerprint = public.tm_source_fingerprint(p_event);
    else
      bookings := private.tm_validate_rotation_draft_schedule(p_event,draw.id);
      if jsonb_typeof(bookings) is distinct from 'array' then
        raise exception 'The saved draft court plan changed. Review it again' using errcode = '40001';
      end if;
      perform private.tm_project_rotation_courts(draw.id,bookings);
    end if;

    update public.draws set status = 'published', published_at = now(), updated_at = clock_timestamp()
    where id = draw.id and event_id = p_event;
    if previous_source is not null then
      update public.tournament_schedules set source_fingerprint = public.tm_source_fingerprint(p_event), updated_at = clock_timestamp()
      where event_id = p_event and status = 'draft' and source_fingerprint = previous_source
        and previous_inputs = private.tm_draw_publication_schedule_inputs(p_event,p_draw)
        and exists (select from public.draws d where d.id = p_draw and d.event_id = p_event and d.status = 'published');
    end if;
    if has_rotation_plan then
      delete from private.host_rotation_draft_schedules where draw_id = draw.id;
      perform public.tm_log(p_event,'rotation.draft_courts_published',jsonb_build_object('draw_id',draw.id,'matches',jsonb_array_length(bookings)));
    end if;
    perform public.tm_log(p_event,'draw.published',jsonb_build_object('division_id',draw.division_id));
  end;
  $publish$;

  create function public.tm_publish_draw(p_event bigint, p_draw uuid, p_expected timestamptz)
  returns void language sql security definer set search_path = '' as $publish_entry$
    select private.tm_review_publish_draw(p_event,p_draw,p_expected,null::uuid);
  $publish_entry$;

  revoke all on function public.tm_match_players(uuid), private.tm_rotation_court_occupancy(bigint,uuid),
    private.tm_rotation_owned_by_timetable(bigint,uuid), private.tm_project_rotation_courts(uuid,jsonb),
    private.tm_validate_rotation_draft_schedule(bigint,uuid), private.tm_guard_rotation_draft_publication(),
    private.tm_draw_publication_schedule_inputs(bigint,uuid), private.tm_review_publish_draw(bigint,uuid,timestamptz,uuid),
    public.tm_publish_draw(bigint,uuid,timestamptz) from public, anon, authenticated, service_role;
  grant execute on function public.tm_publish_draw(bigint,uuid,timestamptz) to authenticated;

  notify pgrst, 'reload schema';
end;
$draw_publication$;
