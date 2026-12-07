-- Score reports stay private until an authorised organiser records the official result.
create table private.native_team_league_score_submissions (
  id uuid primary key default gen_random_uuid(),
  event_id bigint not null references private.native_team_leagues(event_id) on delete cascade,
  fixture_id uuid not null,
  team_id uuid not null,
  captain_id bigint not null,
  player_name text not null,
  revision integer not null default 1 check (revision>0),
  status text not null default 'pending' check (status in ('pending','declined','approved','superseded')),
  games jsonb not null check (jsonb_typeof(games)='array'),
  unique (event_id,fixture_id,team_id)
);
alter table private.native_team_league_score_submissions enable row level security;
revoke all on private.native_team_league_score_submissions from public,anon,authenticated,service_role;

create function private.native_team_league_score_receipt(p_report private.native_team_league_score_submissions)
returns jsonb language sql immutable set search_path='' as $$
  select case when p_report.id is not null then jsonb_build_object(
    'id',p_report.id,'fixtureId',p_report.fixture_id,'teamId',p_report.team_id,
    'revision',p_report.revision,'status',p_report.status,'games',p_report.games)
  end
$$;

create function private.native_team_league_captain_score_snapshot(
  p_season jsonb,p_fixture jsonb,p_team uuid,p_report private.native_team_league_score_submissions
)
returns jsonb language sql immutable set search_path='' as $$
  select jsonb_build_object(
    'eventId',p_season->>'eventId','fixtureId',p_fixture->>'id','teamId',p_team,
    'seasonRevision',p_season->'revision','open',
      p_season->>'state'='published' and p_fixture->'games'='[]'::jsonb,
    'submission',private.native_team_league_score_receipt(p_report))
$$;

create function public.get_my_native_team_league_score_submission(p_event bigint,p_fixture uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  season jsonb; team jsonb; fixture jsonb; own_team uuid;
  report private.native_team_league_score_submissions;
begin
  season:=public.get_public_native_team_league_with_pools(p_event);
  if season is null then return null; end if;
  team:=private.native_team_league_captain(season->'teams',false);
  if team is null then return null; end if;
  own_team:=(team->>'id')::uuid;
  select f into fixture from jsonb_array_elements(season->'fixtures') f
    where f->>'id'=p_fixture::text and own_team::text in (f->>'homeTeamId',f->>'awayTeamId');
  if fixture is null then return null; end if;

  select r.* into report from private.native_team_league_score_submissions r
    where r.event_id=p_event and r.fixture_id=p_fixture and r.team_id=own_team
      and r.captain_id=(team->>'captainId')::bigint;
  return private.native_team_league_captain_score_snapshot(season,fixture,own_team,report);
end $$;

create function public.save_my_native_team_league_score_submission(
  p_event bigint,p_fixture uuid,p_expected_season_revision integer,p_expected_revision integer,p_games jsonb
)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  season jsonb; team jsonb; fixture jsonb; own_team uuid; captain bigint; captain_name text; normalized jsonb;
  report private.native_team_league_score_submissions;
begin
  if private.permission_actor_active() is distinct from true then
    raise exception 'An active captain session is required' using errcode='42501';
  end if;
  if p_event is null or p_fixture is null or p_expected_season_revision is null or p_expected_season_revision<1
    or p_expected_revision is null or p_expected_revision<0 then
    raise exception 'Choose a league fixture and its current report revision' using errcode='22023';
  end if;

  -- Use the same Calendar → season → report lock order as an organiser.
  perform 1 from public.calendar c where c.id=p_event for share;
  perform 1 from private.native_team_leagues l where l.event_id=p_event for share;
  season:=public.get_public_native_team_league_with_pools(p_event);
  team:=private.native_team_league_captain(season->'teams',true);
  own_team:=(team->>'id')::uuid;
  captain:=(team->>'captainId')::bigint;
  select f into fixture from jsonb_array_elements(season->'fixtures') f
    where f->>'id'=p_fixture::text and own_team::text in (f->>'homeTeamId',f->>'awayTeamId');
  if fixture is null then
    raise exception 'Choose one of your public Team League fixtures' using errcode='42501';
  end if;
  if (season->>'revision')::integer<>p_expected_season_revision then
    raise exception 'The league changed. Reload the fixture before continuing' using errcode='40001';
  end if;
  if season->>'state' is distinct from 'published' or fixture->'games' is distinct from '[]'::jsonb then
    raise exception 'This fixture is closed for score reports' using errcode='40001';
  end if;

  normalized:=private.native_team_league_result(jsonb_build_array(fixture),season->'teams',
    (season#>>'{rules,gamesPerFixture}')::integer,jsonb_build_object('fixtureId',p_fixture,'games',p_games))#>'{0,games}';
  select coalesce(nullif(btrim(p.name),''),'Team captain') into captain_name from public.players p where p.id=captain;

  select r.* into report from private.native_team_league_score_submissions r
    where r.event_id=p_event and r.fixture_id=p_fixture and r.team_id=own_team for update;
  if report.id is null then
    if p_expected_revision<>0 then
      raise exception 'The score report changed. Reload it before continuing' using errcode='40001';
    end if;
    insert into private.native_team_league_score_submissions(event_id,fixture_id,team_id,captain_id,player_name,games)
      values(p_event,p_fixture,own_team,captain,captain_name,normalized)
      on conflict(event_id,fixture_id,team_id) do nothing returning * into report;
    if not found then
      select r.* into report from private.native_team_league_score_submissions r
        where r.event_id=p_event and r.fixture_id=p_fixture and r.team_id=own_team for update;
    end if;
  elsif report.captain_id=captain and report.revision=p_expected_revision and report.status<>'approved' then
    update private.native_team_league_score_submissions r
      set games=normalized,player_name=captain_name,status='pending',revision=r.revision+1
      where r.id=report.id returning r.* into report;
  end if;

  -- Retrying an already committed save returns the same report receipt.
  if report.id is null or report.captain_id<>captain or report.revision::bigint<>p_expected_revision::bigint+1
    or report.status<>'pending' or report.games is distinct from normalized then
    raise exception 'The score report changed. Reload it before continuing' using errcode='40001';
  end if;
  return private.native_team_league_captain_score_snapshot(season,fixture,own_team,report);
end $$;

create function public.get_native_team_league_score_submissions(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare season private.native_team_leagues; submissions jsonb:='[]';
begin
  perform private.native_team_league_event(p_event,false);
  select l.* into season from private.native_team_leagues l where l.event_id=p_event;
  if season.state='published' and public.get_public_native_team_league_with_pools(p_event) is not null then
    select coalesce(jsonb_agg(private.native_team_league_score_receipt(r)
      ||jsonb_build_object('playerName',r.player_name) order by fixture.position,r.team_id),'[]'::jsonb)
    into submissions
    from jsonb_array_elements(season.fixtures) with ordinality fixture(value,position)
    join private.native_team_league_score_submissions r
      on r.event_id=p_event and r.fixture_id=(fixture.value->>'id')::uuid
    where r.status='pending' and fixture.value->'games'='[]'::jsonb;
  end if;
  return jsonb_build_object('eventId',p_event::text,'revision',coalesce(season.revision,0),'submissions',submissions);
end $$;

create function public.review_native_team_league_score_submission(
  p_event bigint,p_submission uuid,p_expected_revision integer,p_expected_season_revision integer,p_decision text
)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  season private.native_team_leagues; report private.native_team_league_score_submissions;
  fixture jsonb; snapshot jsonb;
begin
  perform private.native_team_league_event(p_event,true);
  if p_submission is null or p_expected_revision is null or p_expected_revision<1
    or p_expected_season_revision is null or p_expected_season_revision<1
    or p_decision is null or p_decision not in ('approve','decline') then
    raise exception 'Choose a score report and review decision' using errcode='22023';
  end if;

  select l.* into season from private.native_team_leagues l where l.event_id=p_event for update;
  if season.state is distinct from 'published' or public.get_public_native_team_league_with_pools(p_event) is null then
    raise exception 'Score review requires a published public Team League' using errcode='42501';
  end if;
  select r.* into report from private.native_team_league_score_submissions r
    where r.event_id=p_event and r.id=p_submission for update;
  if report.id is null then raise exception 'Choose a report for this league' using errcode='42501'; end if;
  if season.revision<>p_expected_season_revision or report.revision<>p_expected_revision or report.status<>'pending' then
    raise exception 'The league or score report changed. Reload before reviewing' using errcode='40001';
  end if;
  select f into fixture from jsonb_array_elements(season.fixtures) f
    where f->>'id'=report.fixture_id::text and report.team_id::text in (f->>'homeTeamId',f->>'awayTeamId');
  if fixture->'games' is distinct from '[]'::jsonb then
    raise exception 'This fixture is already closed for score reports' using errcode='40001';
  end if;

  if p_decision='approve' then
    perform 1 from public.players p
      where p.id=report.captain_id and p.approved is true and p.account_type='player'
        and season.teams @> jsonb_build_array(jsonb_build_object('id',report.team_id,'captainId',p.id::text))
      for share;
    if not found then
      raise exception 'The submitting player is no longer an approved captain. Decline the report or record a verified result manually'
        using errcode='42501';
    end if;
  end if;
  update private.native_team_league_score_submissions r
    set status=case when p_decision='approve' then 'approved' else 'declined' end, revision=r.revision+1
    where r.id=report.id returning r.* into report;

  if p_decision='approve' then
    snapshot:=public.manage_native_team_league(p_event,season.revision,'save_result',
      jsonb_build_object('fixtureId',report.fixture_id,'games',report.games));
  else
    snapshot:=private.native_team_league_snapshot(p_event,season);
  end if;
  return jsonb_build_object('eventId',p_event::text,'seasonRevision',snapshot->'revision',
    'submission',private.native_team_league_score_receipt(report),'season',snapshot);
end $$;

-- A booking change or official result supersedes the alternative reports.
-- Keep approved evidence while the official result still matches it.
create function private.supersede_native_team_league_score_submissions()
returns trigger language plpgsql set search_path='' as $$
begin
  with changed as (
    select prior.value->>'id' as id,next.value as fixture
    from jsonb_array_elements(old.fixtures) prior
    left join jsonb_array_elements(new.fixtures) next on next.value->>'id'=prior.value->>'id'
    where prior.value is distinct from next.value or new.state is distinct from old.state
  )
  update private.native_team_league_score_submissions r
    set status='superseded',revision=r.revision+1
    from changed
    where r.event_id=new.event_id and r.fixture_id=changed.id::uuid and
      (r.status in ('pending','declined') or
        (r.status='approved' and r.games is distinct from changed.fixture->'games'));
  return null;
end $$;
create trigger supersede_native_team_league_score_submissions
  after update of fixtures,state on private.native_team_leagues for each row
  when (old.fixtures is distinct from new.fixtures or old.state is distinct from new.state)
  execute function private.supersede_native_team_league_score_submissions();

revoke all on function private.native_team_league_score_receipt(private.native_team_league_score_submissions),
  private.native_team_league_captain_score_snapshot(jsonb,jsonb,uuid,private.native_team_league_score_submissions),
  private.supersede_native_team_league_score_submissions() from public,anon,authenticated,service_role;
revoke all on function public.get_my_native_team_league_score_submission(bigint,uuid),
  public.save_my_native_team_league_score_submission(bigint,uuid,integer,integer,jsonb),
  public.get_native_team_league_score_submissions(bigint),
  public.review_native_team_league_score_submission(bigint,uuid,integer,integer,text)
  from public,anon,authenticated,service_role;
grant execute on function public.get_my_native_team_league_score_submission(bigint,uuid),
  public.save_my_native_team_league_score_submission(bigint,uuid,integer,integer,jsonb),
  public.get_native_team_league_score_submissions(bigint),
  public.review_native_team_league_score_submission(bigint,uuid,integer,integer,text) to authenticated;
notify pgrst,'reload schema';
