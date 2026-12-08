-- Controlled staging checkpoint after approved public tournaments and Team League pools.
-- Set fourm.rehearsal_target to 'isolated-staging' inside the release transaction.
-- Canonical sources: 20261202170000, 20261203000000, 20261203020000,
-- 20261203100100, 20261203100300 and 20261207070625.
do $competition_results_release$
declare
  mismatch text;
  existing_parser oid:=to_regprocedure('private.admin_migration_event_link(text,text,boolean,boolean)');
begin
  if current_setting('fourm.rehearsal_target',true) is distinct from 'isolated-staging' then
    raise exception 'Competition results require an explicit isolated staging target' using errcode='55000';
  end if;
  if (select count(*) from pg_roles where rolname in ('anon','authenticated','service_role'))<>3
    or not exists (select from pg_roles where rolname=current_user and (rolsuper or rolbypassrls))
    or to_regnamespace('private') is null or not has_schema_privilege(current_user,'private','CREATE')
    or not has_schema_privilege(current_user,'public','CREATE') then
    raise exception 'Competition results require the reviewed Supabase roles and database operator' using errcode='55000';
  end if;

  if not exists (
    select from pg_class c join pg_constraint pk on pk.conrelid=c.oid and pk.contype='p'
    join pg_attribute a on a.attrelid=c.oid and a.attname='event_id' and a.attnum>0 and not a.attisdropped
    join pg_constraint fk on fk.conrelid=c.oid and fk.contype='f' and fk.conkey=array[a.attnum]
    where c.oid=to_regclass('private.native_team_leagues') and c.relkind='r' and c.relrowsecurity
      and pk.conkey=array[a.attnum] and fk.confrelid=to_regclass('public.calendar') and fk.confdeltype='c'
      and fk.confkey=array[(select a.attnum from pg_attribute a where a.attrelid=fk.confrelid and a.attname='id')]
  ) then
    raise exception 'Competition results require the reviewed Team League ledger and Calendar key' using errcode='55000';
  end if;
  if exists (
    select from (values ('anon'),('authenticated'),('service_role')) client(role_name)
    where has_table_privilege(client.role_name,'private.native_team_leagues','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      or has_any_column_privilege(client.role_name,'private.native_team_leagues','SELECT,INSERT,UPDATE,REFERENCES')
  ) then
    raise exception 'Competition results require a private Team League ledger' using errcode='55000';
  end if;

  with expected(relation,columns,types,required) as (
    values
      ('private.native_team_leagues',array['event_id'],array['bigint'],true),
      ('private.native_team_leagues',array['revision'],array['integer'],true),
      ('private.native_team_leagues',array['state'],array['text'],true),
      ('private.native_team_leagues',array['teams','rules','fixtures','pools'],array['jsonb'],true),
      ('public.calendar',array['id'],array['bigint'],true),
      ('public.calendar',array['cancelled_at'],array['timestamp with time zone'],false),
      ('public.calendar',array['is_manual','is_league','is_visible','is_weekly','is_quick_event'],array['boolean'],false),
      ('public.calendar',array['event_name','event_status','registration_access','sanction_status','rankedin_url'],array['text','character varying'],false),
      ('public.calendar',array['rankedin_id'],array['text','character varying','integer','bigint'],false),
      ('public.players_public',array['id'],array['bigint'],false)
  )
  select string_agg(v.relation||'.'||field.column_name,', ' order by v.relation,field.column_name) into mismatch
  from expected v cross join lateral unnest(v.columns) field(column_name)
  left join pg_attribute a on a.attrelid=to_regclass(v.relation) and a.attname=field.column_name
    and a.attnum>0 and not a.attisdropped
  where a.attnum is null or not (a.atttypid::regtype::text=any(v.types)) or (v.required and not a.attnotnull);
  if mismatch is not null then
    raise exception 'Missing or incompatible competition results columns: %',mismatch using errcode='55000';
  end if;

  select string_agg(v.signature,', ' order by v.signature) into mismatch
  from (values
    ('public.get_public_player_native_matches(bigint)','record','b6325859c0cef0c9b8c92737943e415d',false,'s',true,true),
    ('public.get_public_player_completed_matches(bigint)','jsonb','0142045ab6f4140b283af0114bd0e0e6',false,'s',false,true),
    ('private.public_fixture_timestamp(text)','timestamp with time zone','6a45a9926ef8c8680d1f85d252acc2ac',false,'i',false,false),
    ('private.native_team_league_snapshot(bigint,private.native_team_leagues)','jsonb','a799cece515daf9599d76396649ae837',false,'i',false,false),
    ('public.get_public_native_team_league_with_pools(bigint)','jsonb','c56c2383ae2ab95ba51eb89aa603c453',true,'s',false,true)
  ) v(signature,return_type,body,is_definer,volatility,returns_set,is_client)
  left join pg_proc p on p.oid=to_regprocedure(v.signature)
  where p.prorettype is distinct from to_regtype(v.return_type) or p.prokind is distinct from 'f'
    or p.prosecdef is distinct from v.is_definer or p.provolatile::text is distinct from v.volatility
    or p.proretset is distinct from v.returns_set or p.proconfig is distinct from array['search_path=""']
    or md5(regexp_replace(p.prosrc,'[[:space:]]+','','g')) is distinct from v.body
    or has_function_privilege(current_user,p.oid,'EXECUTE') is distinct from true
    or has_function_privilege('anon',p.oid,'EXECUTE') is distinct from v.is_client
    or has_function_privilege('authenticated',p.oid,'EXECUTE') is distinct from v.is_client
    or has_function_privilege('service_role',p.oid,'EXECUTE') is distinct from false;
  if mismatch is not null then
    raise exception 'Competition results require the reviewed tournament and Team League readers: %',mismatch using errcode='55000';
  end if;

  if to_regtype('private.native_club_leagues') is not null
    or to_regtype('private.native_league_cancellations') is not null
    or to_regclass('private.native_club_leagues_player_rosters_idx') is not null
    or exists (
      select from pg_proc p
      where (p.pronamespace='public'::regnamespace and p.proname in (
        'get_public_native_club_league','get_public_cancelled_native_club_league',
        'get_public_player_league_results','get_public_player_competition_results'))
      or (p.pronamespace='private'::regnamespace and p.proname in (
        'native_club_league_calendar_eligible','native_club_league_calendar_public',
        'native_club_league_snapshot','native_club_league_player_rounds','public_league_result_names'))
    ) then
    raise exception 'The competition results release overlaps installed league readback objects' using errcode='55000';
  end if;

  -- The same pure provider identity parser may already be installed by archive tooling.
  if existing_parser is not null and not exists (
    select from pg_proc p where p.oid=existing_parser and p.prorettype='jsonb'::regtype
      and p.prokind='f' and p.provolatile='i' and not p.prosecdef and not p.proretset
      and p.proconfig=array['search_path=""']
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='5800435a17e3b2eff259e7e1a0f5f5df'
      and has_function_privilege(current_user,p.oid,'EXECUTE')
      and not has_function_privilege('anon',p.oid,'EXECUTE')
      and not has_function_privilege('authenticated',p.oid,'EXECUTE')
      and not has_function_privilege('service_role',p.oid,'EXECUTE')
  ) then
    raise exception 'The existing provider identity parser is outside the reviewed release lineage' using errcode='55000';
  end if;
  if existing_parser is null then
    create function private.admin_migration_event_link(
      p_raw_id text,p_raw_url text,p_is_league boolean,p_is_quick boolean
    ) returns jsonb language sql immutable set search_path='' as $$
      with input as (
        select nullif(btrim(p_raw_id),'') raw_id,nullif(btrim(p_raw_url),'') raw_url
      ), parsed as (
        select i.*,
          case when raw_id ~ '^[1-9][0-9]{0,18}$' and (length(raw_id)<19 or raw_id<='9223372036854775807')
            then raw_id end id,
          regexp_match(raw_url,'^https?://(?:www\.)?rankedin\.com/(?:[a-z-]+/)?(tournament|teamleague|clubleague)/([1-9][0-9]{0,18})(?:[/?#]|$)','i') url
        from input i
      ), classified as (
        select p.*,case lower((url)[1]) when 'teamleague' then 'team_league' when 'clubleague' then 'club_league'
          when 'tournament' then 'tournament' end url_type,
          case when length((url)[2])<19 or (url)[2]<='9223372036854775807' then (url)[2] end url_id
        from parsed p
      )
      select jsonb_build_object('providerId',coalesce(id,url_id),'eventType',case
          when p_is_quick is true then 'quick_event'
          when url_type is not null then url_type
          when p_is_league is true then 'team_league'
          else 'tournament' end,
        'conflict', (raw_id is not null and id is null) or (raw_url is not null and url_id is null)
          or (id is not null and url_id is not null and id<>url_id)
          or (url_type is not null and p_is_league is not null and p_is_league<>(url_type in ('team_league','club_league')))
          or (p_is_quick is true and coalesce(id,url_id) is not null))
      from classified;
    $$;
    revoke all on function private.admin_migration_event_link(text,text,boolean,boolean) from public,anon,authenticated,service_role;
  end if;

  create table private.native_club_leagues (
    event_id bigint primary key references public.calendar(id) on delete cascade,
    revision integer not null check (revision>0),
    promote_count integer not null check (promote_count between 0 and 3),
    rounds jsonb not null check (jsonb_typeof(rounds)='array' and jsonb_array_length(rounds)>0),
    published_revision integer not null check (published_revision between 0 and revision),
    published_promote_count integer not null check (published_promote_count between 0 and 3)
  );
  alter table private.native_club_leagues enable row level security;
  revoke all on private.native_club_leagues from public,anon,authenticated,service_role;

  create table private.native_league_cancellations (
    event_id bigint primary key references public.calendar(id) on delete restrict,
    league_kind text not null check (league_kind in ('team','club')),
    round_number integer check (round_number>0),
    organisation_id uuid,
    cancelled_at timestamptz not null,
    cancelled_by text not null,
    reason text,
    actor_id uuid not null,
    actor_organisation uuid,
    review_token text not null,
    receipt jsonb not null,
    check ((league_kind='club')=(round_number is not null)),
    unique(event_id,round_number)
  );
  alter table private.native_league_cancellations enable row level security;
  revoke all on private.native_league_cancellations from public,anon,authenticated,service_role;

  create function private.native_club_league_calendar_eligible(p_event public.calendar)
  returns boolean language sql stable set search_path='' as $$
    select p_event.id>0 and p_event.is_manual is true and p_event.is_league is true
      and p_event.is_weekly is distinct from true and p_event.is_quick_event is distinct from true
      and p_event.cancelled_at is null
      and lower(btrim(coalesce(p_event.event_status,''))) not in ('draft','pending','private','withdrawn','canceled','cancelled')
      and source.link->>'providerId' is null and source.link->'conflict'='false'::jsonb
    from (select private.admin_migration_event_link(p_event.rankedin_id::text,p_event.rankedin_url,p_event.is_league,p_event.is_quick_event) link) source
  $$;

  create function private.native_club_league_calendar_public(p_event public.calendar)
  returns boolean language sql stable set search_path='' as $$
    select private.native_club_league_calendar_eligible(p_event)
      and p_event.is_visible is distinct from false and coalesce(p_event.registration_access,'public')='public'
      and coalesce(p_event.sanction_status,'approved')='approved'
  $$;

  create function private.native_club_league_snapshot(p_event bigint,p_revision integer,p_promote integer,p_rounds jsonb)
  returns jsonb language sql immutable set search_path='' as $$
    select jsonb_build_object('source','native','eventId',p_event::text,'revision',coalesce(p_revision,0),
      'promoteCount',coalesce(p_promote,1),'rounds',coalesce(p_rounds,'[]'::jsonb))
  $$;

  create function public.get_public_native_club_league(p_event bigint)
  returns jsonb language sql stable security definer set search_path='' as $$
    select private.native_club_league_snapshot(p_event,l.published_revision,l.published_promote_count,released.rounds)
    from private.native_club_leagues l join public.calendar c on c.id=l.event_id
    cross join lateral (
      select jsonb_agg(r.value order by r.position) rounds
      from jsonb_array_elements(l.rounds) with ordinality r(value,position)
      where r.value->>'state' in ('published','completed')
    ) released
    where l.event_id=p_event and l.published_revision>0 and released.rounds is not null
      and private.native_club_league_calendar_public(c)
  $$;

  revoke all on function private.native_club_league_calendar_eligible(public.calendar),
    private.native_club_league_calendar_public(public.calendar),private.native_club_league_snapshot(bigint,integer,integer,jsonb),
    public.get_public_native_club_league(bigint) from public,anon,authenticated,service_role;
  grant execute on function public.get_public_native_club_league(bigint) to anon,authenticated;

  create function public.get_public_cancelled_native_club_league(p_event bigint)
  returns jsonb language sql stable security definer set search_path='' as $$
    select private.native_club_league_snapshot(p_event,l.published_revision,l.published_promote_count,released.rounds)
    from private.native_league_cancellations h
    join private.native_club_leagues l on l.event_id=h.event_id
    join public.calendar c on c.id=h.event_id
    cross join lateral (
      select jsonb_agg(r.value order by r.position) rounds
      from jsonb_array_elements(l.rounds) with ordinality r(value,position)
      where r.value->>'state'='completed' and (r.value->>'number')::integer<h.round_number
    ) released
    where h.event_id=p_event and h.league_kind='club' and c.event_status='cancelled'
      and l.published_revision>0 and released.rounds is not null
      and private.native_club_league_calendar_public(
        jsonb_populate_record(c,'{"event_status":"active","cancelled_at":null}'::jsonb)
      )
  $$;
  revoke all on function public.get_public_cancelled_native_club_league(bigint) from public,anon,authenticated,service_role;
  grant execute on function public.get_public_cancelled_native_club_league(bigint) to anon,authenticated;

  create index native_club_leagues_player_rosters_idx
    on private.native_club_leagues using gin (rounds jsonb_path_ops);

  create function private.native_club_league_player_rounds(p_player bigint)
  returns table(event_id bigint,round_data jsonb,pool jsonb,entry jsonb)
  language sql stable set search_path='' as $$
    with identity as (
      select jsonb_build_array(jsonb_build_object('id',p_player::text)) players
    ), candidates as materialized (
      select league.event_id,public.get_public_native_club_league(league.event_id) season
      from private.native_club_leagues league cross join identity i
      where p_player>0 and league.rounds @> jsonb_build_array(jsonb_build_object('pools',
        jsonb_build_array(jsonb_build_object('entries',jsonb_build_array(jsonb_build_object('players',i.players))))))
    )
    select s.event_id,r.value,p.value,e.value
    from candidates s cross join identity i
    cross join lateral jsonb_array_elements(s.season->'rounds') r
    cross join lateral jsonb_array_elements(r.value->'pools') p
    cross join lateral jsonb_array_elements(p.value->'entries') e
    where e.value->'players' @> i.players
  $$;
  revoke all on function private.native_club_league_player_rounds(bigint) from public,anon,authenticated,service_role;

  -- Use the released league publications and the actual lineup recorded with a result.
  create function private.public_league_result_names(p_roster jsonb,p_ids jsonb)
  returns text[] language sql stable set search_path='' as $$
    select array_agg(player.value->>'name' order by participant.position)
    from jsonb_array_elements_text(p_ids) with ordinality participant(id,position)
    join jsonb_array_elements(p_roster) player(value) on player.value->>'id'=participant.id
    where nullif(btrim(player.value->>'name'),'') is not null
  $$;

  create function public.get_public_player_league_results(p_player_id bigint)
  returns jsonb language sql stable security definer set search_path='' as $$
    with identity as materialized (
      select p.id::text id,jsonb_build_array(jsonb_build_object('id',p.id::text)) player
      from public.players_public p where p.id=p_player_id and p_player_id>0
    ), team_seasons as materialized (
      select c.id,c.event_name,public.get_public_native_team_league_with_pools(c.id) season
      from identity i join private.native_team_leagues l on l.state in ('published','completed')
        and l.teams @> jsonb_build_array(jsonb_build_object('players',i.player))
      join public.calendar c on c.id=l.event_id
      where c.cancelled_at is null
        and lower(btrim(coalesce(c.event_status,''))) not in ('draft','pending','private','withdrawn','canceled','cancelled')
    ), team_games as (
      select (f.value->>'id')||':'||g.position id, 'team-league' kind,f.value->>'id' fixture_id,
        l.id event_id,l.event_name,coalesce(pool.value->>'name','Team League') division,
        format('Round %s · Game %s',f.value->>'round',g.position) round_label,
        private.public_fixture_timestamp(f.value->>'startsAt') match_date,
        private.public_league_result_names(home.value->'players',g.value->'homePlayerIds') team_one,
        private.public_league_result_names(away.value->'players',g.value->'awayPlayerIds') team_two,
        case when g.value->'homePlayerIds' ? i.id then 1 else 2 end player_side,
        g.value->'sets' sets
      from team_seasons l cross join identity i
      cross join lateral jsonb_array_elements(l.season->'fixtures') f(value)
      cross join lateral jsonb_array_elements(f.value->'games') with ordinality g(value,position)
      join lateral jsonb_array_elements(l.season->'teams') home(value) on home.value->>'id'=f.value->>'homeTeamId'
      join lateral jsonb_array_elements(l.season->'teams') away(value) on away.value->>'id'=f.value->>'awayTeamId'
      left join lateral jsonb_array_elements(l.season->'pools') pool(value) on pool.value->>'id'=f.value->>'poolId'
      where (g.value->'homePlayerIds' ? i.id)<>(g.value->'awayPlayerIds' ? i.id)
        and jsonb_array_length(f.value->'games')=(l.season#>>'{rules,gamesPerFixture}')::integer
    ), cancelled_club as materialized (
      select l.event_id,public.get_public_cancelled_native_club_league(l.event_id) season
      from identity i join private.native_club_leagues l on l.rounds @> jsonb_build_array(jsonb_build_object('pools',
        jsonb_build_array(jsonb_build_object('entries',jsonb_build_array(jsonb_build_object('players',i.player))))))
      join public.calendar c on c.id=l.event_id and c.event_status='cancelled'
    ), club_entries as (
      select member.* from identity i cross join lateral private.native_club_league_player_rounds(p_player_id) member
      union all
      select l.event_id,r.value,p.value,e.value
      from cancelled_club l cross join identity i
      cross join lateral jsonb_array_elements(l.season->'rounds') r(value)
      cross join lateral jsonb_array_elements(r.value->'pools') p(value)
      cross join lateral jsonb_array_elements(p.value->'entries') e(value)
      where e.value->'players' @> i.player
    ), club_games as (
      select f.value->>'id' id,'club-league' kind,f.value->>'id' fixture_id,
        c.id event_id,c.event_name,m.pool->>'name' division,format('Round %s',m.round_data->>'number') round_label,
        private.public_fixture_timestamp(f.value->>'startsAt') match_date,
        array(select p.value->>'name' from jsonb_array_elements(home.value->'players') with ordinality p(value,position) order by p.position) team_one,
        array(select p.value->>'name' from jsonb_array_elements(away.value->'players') with ordinality p(value,position) order by p.position) team_two,
        case when m.entry->>'id'=f.value->>'homeId' then 1 else 2 end player_side,
        (select jsonb_agg(jsonb_build_array(s.value->'home',s.value->'away') order by s.position)
          from jsonb_array_elements(f.value->'sets') with ordinality s(value,position)) sets
      from club_entries m join public.calendar c on c.id=m.event_id cross join identity i
      cross join lateral jsonb_array_elements(m.pool->'fixtures') f(value)
      join lateral jsonb_array_elements(m.pool->'entries') home(value) on home.value->>'id'=f.value->>'homeId'
      join lateral jsonb_array_elements(m.pool->'entries') away(value) on away.value->>'id'=f.value->>'awayId'
      where m.entry->>'id' in (f.value->>'homeId',f.value->>'awayId') and f.value->>'status'='played'
        and (home.value->'players' @> i.player)<>(away.value->'players' @> i.player)
        and lower(coalesce(c.event_status,'')) not in ('draft','pending','private','withdrawn','canceled')
    ), games as (
      select * from team_games where cardinality(team_one)=2 and cardinality(team_two)=2
      union all
      select * from club_games where cardinality(team_one) between 1 and 2 and cardinality(team_two)=cardinality(team_one)
    ), released as (
      select g.*,case when score.home=2 then 1 else 2 end winner
      from games g cross join lateral (
        select count(*) filter(where (s.value->>0)::integer>(s.value->>1)::integer) home,
          count(*) filter(where (s.value->>0)::integer<(s.value->>1)::integer) away
        from jsonb_array_elements(g.sets) s(value)
      ) score
      where greatest(score.home,score.away)=2 and score.home+score.away between 2 and 3
        and nullif(btrim(g.event_name),'') is not null and nullif(btrim(g.division),'') is not null
      order by match_date desc nulls last,id limit 20
    )
    select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'fixtureId',r.fixture_id,'eventId',r.event_id::text,
      'eventName',r.event_name,'divisionName',r.division,'roundLabel',r.round_label,
      'playedAt',case when isfinite(r.match_date) then r.match_date end,'teamOne',r.team_one,'teamTwo',r.team_two,
      'playerTeam',r.player_side,'winnerTeam',r.winner,'retired',false,'sets',r.sets,'resultSummary',null)
      order by r.match_date desc nulls last,r.id),'[]'::jsonb) from released r
  $$;

  -- Keep earlier apps on the tournament-only contract. Keep tournament RLS active in the combined reader.
  create function public.get_public_player_competition_results(p_player_id bigint)
  returns jsonb language sql stable security invoker set search_path='' as $$
    with tournament as materialized (
      select public.get_public_player_completed_matches(p_player_id) receipt
    ), all_results as (
      select jsonb_array_elements(t.receipt->'matches') result from tournament t where t.receipt is not null
      union all
      select jsonb_array_elements(public.get_public_player_league_results(p_player_id)) from tournament t where t.receipt is not null
    ), latest as (
      select r.result,(r.result->>'playedAt')::timestamptz played_at,r.result->>'id' id
      from all_results r order by played_at desc nulls last,id limit 20
    )
    select jsonb_build_object('playerId',p_player_id::text,'matches',coalesce((
      select jsonb_agg(result order by played_at desc nulls last,id) from latest
    ),'[]'::jsonb)) from tournament t where t.receipt is not null
  $$;

  revoke all on function private.public_league_result_names(jsonb,jsonb),
    public.get_public_player_league_results(bigint),public.get_public_player_competition_results(bigint)
    from public,anon,authenticated,service_role;
  grant execute on function public.get_public_player_league_results(bigint),public.get_public_player_competition_results(bigint)
    to anon,authenticated;

  notify pgrst,'reload schema';
end;
$competition_results_release$;
