-- A Club League publication belongs to one public, finished Calendar event.
-- A bare provider ID does not establish the competition format.
create function private.club_league_round_source(p_event bigint,p_league bigint)
returns boolean language sql stable set search_path='' as $$
  select p_event>0 and p_league>0 and exists (
    select 1 from public.calendar c
    cross join lateral (
      select private.admin_migration_event_link(c.rankedin_id::text,c.rankedin_url,c.is_league,c.is_quick_event) link
    ) s
    where c.id=p_event and c.is_visible is distinct from false and c.is_league is distinct from false
      and c.is_quick_event is distinct from true and c.event_status is distinct from 'cancelled'
      and coalesce(c.registration_access,'public')='public' and coalesce(c.sanction_status,'approved')='approved'
      and (c.event_status in ('finished','completed') or coalesce(c.end_date,c.start_date)<(now() at time zone 'Africa/Johannesburg')::date)
      and s.link->>'eventType'='club_league' and s.link->'conflict'='false'::jsonb
      and substring(c.rankedin_url from '(?i)^https?://(?:www\.)?rankedin\.com/(?:[a-z-]+/)?clubleague/([1-9][0-9]*)(?:[/?#]|$)')=p_league::text
      and public.get_public_native_team_league_with_pools(c.id) is null
      and not exists (
        select 1 from public.calendar alias
        where alias.id<>c.id and alias.rankedin_url ilike '%/clubleague/'||p_league||'%'
          and substring(alias.rankedin_url from '(?i)^https?://(?:www\.)?rankedin\.com/(?:[a-z-]+/)?clubleague/([1-9][0-9]*)(?:[/?#]|$)')=p_league::text
      )
  )
$$;

create function private.club_league_public_text(p_value jsonb,p_max integer)
returns text language sql immutable strict set search_path='' as $$
  select case when jsonb_typeof(p_value)='string' and char_length(btrim(p_value#>>'{}')) between 1 and p_max
    and (p_value#>>'{}') !~ '[[:cntrl:]]' then btrim(p_value#>>'{}') end
$$;

create function private.club_league_public_id(p_value jsonb)
returns text language sql immutable strict set search_path='' as $$
  select case when jsonb_typeof(p_value)='string' and raw.id ~ '^[1-9][0-9]{0,18}$'
    and (length(raw.id)<19 or raw.id<='9223372036854775807') then raw.id end
  from (select p_value#>>'{}' id) raw
$$;

create function private.club_league_public_number(p_value jsonb,p_min integer,p_max integer)
returns integer language sql immutable strict set search_path='' as $$
  select case when jsonb_typeof(p_value)='number' and p_value::text ~ '^[0-9]{1,6}$' then
    case when (p_value::text)::integer between p_min and p_max then (p_value::text)::integer end
  end
$$;

-- Rebuild the public projection from checked fields. Archive metadata and any
-- unexpected nested provider fields stay in the private store.
create function private.club_league_round_publication(p_snapshot jsonb,p_league bigint)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  title text; starts_on text; ends_on text; pool jsonb; entry jsonb; standing jsonb; fixture jsonb; player jsonb; score jsonb;
  pools jsonb:='[]'; entries jsonb; standings jsonb; fixtures jsonb; players jsonb; sets jsonb; summary jsonb;
  pool_ids text[]:='{}'; fixture_ids text[]:='{}'; entry_ids text[]; standing_ids text[]; pairs text[];
  pool_id text; display_name text; entry_id text; fixture_id text; home_id text; away_id text; fixture_pair text;
  player_name text; player_id text; position_number integer; wins integer; losses integer; draws integer;
  home_score integer; away_score integer; date_label text; court text; entry_count integer;
begin
  if p_snapshot->'version' is distinct from '1'::jsonb or p_snapshot->'leagueId' is distinct from to_jsonb(p_league::text)
    or p_snapshot->>'coverage' is distinct from 'complete-published-round'
    or coalesce(p_snapshot->>'pointsStatus','') not in ('not_linked','unverified')
    or jsonb_typeof(p_snapshot->'pools') is distinct from 'array' then return null; end if;

  title:=private.club_league_public_text(p_snapshot->'title',300);
  starts_on:=private.club_league_public_text(p_snapshot->'startsOn',10);
  ends_on:=private.club_league_public_text(p_snapshot->'endsOn',10);
  if title is null or private.public_fixture_timestamp(starts_on||'T00:00:00Z') is null
    or private.public_fixture_timestamp(ends_on||'T00:00:00Z') is null or starts_on>ends_on
    or ends_on>=to_char(now() at time zone 'Africa/Johannesburg','YYYY-MM-DD')
    or jsonb_array_length(p_snapshot->'pools') not between 1 and 100 then return null; end if;

  for pool in select value from jsonb_array_elements(p_snapshot->'pools') loop
    pool_id:=private.club_league_public_id(pool->'id');
    display_name:=private.club_league_public_text(pool->'name',160);
    if pool_id is null or pool_id=any(pool_ids) or display_name is null
      or jsonb_typeof(pool->'entries') is distinct from 'array' or jsonb_typeof(pool->'standings') is distinct from 'array'
      or jsonb_typeof(pool->'fixtures') is distinct from 'array' then return null; end if;

    pool_ids:=array_append(pool_ids,pool_id);
    entry_count:=jsonb_array_length(pool->'entries');
    if entry_count not between 2 and 100 or jsonb_array_length(pool->'standings')<>entry_count
      or jsonb_array_length(pool->'fixtures')<>entry_count*(entry_count-1)/2 then return null; end if;

    entries:='[]'; standings:='[]'; fixtures:='[]'; entry_ids:='{}'; standing_ids:='{}'; pairs:='{}';
    for entry in select value from jsonb_array_elements(pool->'entries') loop
      entry_id:=private.club_league_public_id(entry->'id');
      player_name:=private.club_league_public_text(entry->'name',300);
      if entry_id is null or entry_id=any(entry_ids) or player_name is null
        or jsonb_typeof(entry->'players') is distinct from 'array' then return null; end if;
      if jsonb_array_length(entry->'players') not between 1 and 2 then return null; end if;

      entry_ids:=array_append(entry_ids,entry_id);
      players:='[]';
      for player in select value from jsonb_array_elements(entry->'players') loop
        player_id:=private.club_league_public_text(player->'providerId',10);
        if private.club_league_public_text(player->'name',150) is null
          or (player ? 'providerId' and coalesce(player_id,'') !~ '^R[0-9]{9}$') then return null; end if;
        players:=players||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
          'name',private.club_league_public_text(player->'name',150),'providerId',player_id)));
      end loop;
      entries:=entries||jsonb_build_array(jsonb_build_object('id',entry_id,'name',player_name,'players',players));
    end loop;

    for standing in select value from jsonb_array_elements(pool->'standings') loop
      entry_id:=private.club_league_public_id(standing->'entryId');
      position_number:=private.club_league_public_number(standing->'position',1,entry_count);
      wins:=private.club_league_public_number(standing->'wins',0,entry_count-1);
      draws:=private.club_league_public_number(standing->'draws',0,entry_count-1);
      losses:=private.club_league_public_number(standing->'losses',0,entry_count-1);
      if entry_id is null or not entry_id=any(entry_ids) or entry_id=any(standing_ids) or position_number is null
        or (standing ? 'wins' and wins is null) or (standing ? 'draws' and draws is null)
        or (standing ? 'losses' and losses is null) then return null; end if;
      standing_ids:=array_append(standing_ids,entry_id);
      standings:=standings||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'entryId',entry_id,'position',position_number,'wins',wins,'draws',draws,'losses',losses)));
    end loop;

    for fixture in select value from jsonb_array_elements(pool->'fixtures') loop
      fixture_id:=private.club_league_public_id(fixture->'id');
      home_id:=private.club_league_public_id(fixture->'homeId');
      away_id:=private.club_league_public_id(fixture->'awayId');
      if fixture_id is null or fixture_id=any(fixture_ids) or home_id is null or away_id is null or home_id=away_id
        or not home_id=any(entry_ids) or not away_id=any(entry_ids)
        or coalesce(fixture->>'status','') not in ('played','unplayed') then return null; end if;

      fixture_pair:=least(home_id,away_id)||':'||greatest(home_id,away_id);
      if fixture_pair=any(pairs) then return null; end if;
      pairs:=array_append(pairs,fixture_pair);
      fixture_ids:=array_append(fixture_ids,fixture_id);
      sets:=null;
      summary:=null;
      if fixture->>'status'='played' then
        if fixture ? 'sets' and not fixture ? 'scoreSummary' then
          if jsonb_typeof(fixture->'sets') is distinct from 'array' then return null; end if;
          if jsonb_array_length(fixture->'sets') not between 1 and 9 then return null; end if;
          sets:='[]';
          for score in select value from jsonb_array_elements(fixture->'sets') loop
            home_score:=private.club_league_public_number(score->'home',0,999);
            away_score:=private.club_league_public_number(score->'away',0,999);
            if home_score is null or away_score is null then return null; end if;
            sets:=sets||jsonb_build_array(jsonb_build_object('home',home_score,'away',away_score));
          end loop;
        elsif fixture ? 'scoreSummary' and not fixture ? 'sets' then
          home_score:=private.club_league_public_number(fixture#>'{scoreSummary,home}',0,999);
          away_score:=private.club_league_public_number(fixture#>'{scoreSummary,away}',0,999);
          if home_score is null or away_score is null then return null; end if;
          summary:=jsonb_build_object('home',home_score,'away',away_score);
        else return null;
        end if;
      elsif fixture ? 'sets' or fixture ? 'scoreSummary' then return null;
      end if;

      date_label:=private.club_league_public_text(fixture->'dateLabel',100);
      court:=private.club_league_public_text(fixture->'court',160);
      if (fixture ? 'dateLabel' and date_label is null) or (fixture ? 'court' and (court is null or date_label is null))
      then return null; end if;
      fixtures:=fixtures||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('id',fixture_id,'homeId',home_id,
        'awayId',away_id,'status',fixture->>'status','sets',sets,'scoreSummary',summary,'dateLabel',date_label,'court',court)));
    end loop;

    pools:=pools||jsonb_build_array(jsonb_build_object('id',pool_id,'name',display_name,
      'entries',entries,'standings',standings,'fixtures',fixtures));
  end loop;

  return jsonb_build_object('version',1,'leagueId',p_league::text,'coverage','complete-published-round',
    'title',title,'startsOn',starts_on,'endsOn',ends_on,'pointsStatus',p_snapshot->>'pointsStatus','pools',pools);
end $$;

create function public.get_public_club_league_round(p_event bigint,p_league bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare saved private.rankedin_history_records; publication jsonb;
begin
  if private.club_league_round_source(p_event,p_league) is distinct from true then return null; end if;
  select r.* into saved from private.rankedin_history_records r where r.kind='event'
    and r.record_key='published-club-league:'||p_league and r.event_key='clubleague:'||p_league;
  if not found or not isfinite(saved.last_seen_at) then return null; end if;
  publication:=private.club_league_round_publication(saved.data->'publication',p_league);
  if publication is null then return null; end if;
  return jsonb_build_object('source','archive','eventId',p_event::text,'providerId',p_league::text,
    'updatedAt',saved.last_seen_at,'publication',publication);
end $$;

create function private.admin_migration_club_league_archive(p_event bigint,p_provider text)
returns jsonb language plpgsql stable set search_path='' as $$
declare receipt jsonb; played_count bigint; scheduled_count bigint; fixture_count bigint;
begin
  if private.club_league_public_id(to_jsonb(p_provider)) is null then return null; end if;
  receipt:=public.get_public_club_league_round(p_event,p_provider::bigint);
  if receipt is null then return null; end if;
  select count(*),count(*) filter(where f.value->>'status'='played'),count(*) filter(where f.value ? 'dateLabel')
    into fixture_count,played_count,scheduled_count
  from jsonb_array_elements(receipt#>'{publication,pools}') p
  cross join lateral jsonb_array_elements(p.value->'fixtures') f;
  return jsonb_build_object('verified',true,'draw',true,'roster',true,'results',played_count>0,
    'schedule',scheduled_count=fixture_count,'scheduleStatus',case when scheduled_count=0 then 'withheld'
      when scheduled_count<fixture_count then 'partial' else 'published' end,
    'points',case when receipt#>>'{publication,pointsStatus}'='not_linked' then 'not_applicable' end,
    'updatedAt',receipt->>'updatedAt');
end $$;

revoke all on function private.club_league_round_source(bigint,bigint),
  private.club_league_public_text(jsonb,integer),private.club_league_public_id(jsonb),
  private.club_league_public_number(jsonb,integer,integer),private.club_league_round_publication(jsonb,bigint),
  private.admin_migration_club_league_archive(bigint,text),public.get_public_club_league_round(bigint,bigint)
  from public,anon,authenticated,service_role;
grant execute on function public.get_public_club_league_round(bigint,bigint) to anon,authenticated;
notify pgrst,'reload schema';
