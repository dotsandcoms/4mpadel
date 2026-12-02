create or replace function private.native_team_league_schedule(p_fixtures jsonb,p_review jsonb,p_first date,p_last date)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  edit jsonb; fixture jsonb; fixture_id text; court text; stamp text;
  starts_at timestamptz; duration_minutes integer; local_date date; conflict_kind text;
  existing jsonb; edits jsonb:='{}'; planned jsonb;
begin
  if jsonb_typeof(p_review) is distinct from 'array' then raise exception 'Review the complete league schedule'; end if;
  if jsonb_array_length(p_review)<>jsonb_array_length(p_fixtures) or jsonb_array_length(p_fixtures)=0 then
    raise exception 'Include every generated fixture when saving the league schedule';
  end if;
  select jsonb_object_agg(f.value->>'id',f.value) into existing from jsonb_array_elements(p_fixtures) f(value);
  for edit in select value from jsonb_array_elements(p_review) loop
    fixture_id:=edit->>'id'; stamp:=edit->>'startsAt'; court:=btrim(edit->>'court');
    fixture:=existing->fixture_id;
    if jsonb_typeof(edit->'id') is distinct from 'string' or edits ? fixture_id or fixture is null then
      raise exception 'Review each fixture from this league exactly once';
    end if;
    if coalesce(jsonb_typeof(edit->'startsAt'),'missing') not in ('string','null')
      or coalesce(jsonb_typeof(edit->'court'),'missing') not in ('string','null')
      or (stamp is null)<>(court is null) then
      raise exception 'Set both the court and start time for each scheduled fixture';
    end if;
    duration_minutes:=null;
    if edit->>'durationMinutes' is not null then
      if stamp is null then raise exception 'A fixture needs a start time and court before setting its duration'; end if;
      duration_minutes:=private.native_team_league_integer(edit->'durationMinutes',1,1440);
    elsif stamp is not null then
      duration_minutes:=(fixture->>'durationMinutes')::integer;
    end if;
    if stamp is not null then
      if stamp !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$'
        or char_length(court) not between 1 and 120 then
        raise exception 'Use an ISO date and time with a timezone and a named court';
      end if;
      begin
        starts_at:=stamp::timestamptz;
      exception when invalid_datetime_format or datetime_field_overflow then
        raise exception 'Use a valid fixture date and time';
      end;
      local_date:=(starts_at at time zone 'Africa/Johannesburg')::date;
      if (p_first is not null and local_date<p_first) or (p_last is not null and (local_date>p_last
        or starts_at+make_interval(mins=>duration_minutes)>((p_last+1)::timestamp at time zone 'Africa/Johannesburg'))) then
        raise exception 'Schedule league fixtures within the event dates';
      end if;
      stamp:=to_char(starts_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
    end if;
    edits:=edits||jsonb_build_object(fixture_id,jsonb_build_object('startsAt',stamp,'court',court)
      ||case when duration_minutes is not null then jsonb_build_object('durationMinutes',duration_minutes) else '{}'::jsonb end);
  end loop;
  select jsonb_agg((f.value-'durationMinutes')||(edits->(f.value->>'id')) order by f.ordinality) into planned
  from jsonb_array_elements(p_fixtures) with ordinality f(value,ordinality);

  with slots as (
    select f.value->>'id' as fixture_id,(f.value->>'startsAt')::timestamptz as starts,
      (f.value->>'startsAt')::timestamptz+make_interval(mins=>coalesce((f.value->>'durationMinutes')::integer,0)) as ends,
      lower(f.value->>'court') as court,f.value->>'homeTeamId' as home,f.value->>'awayTeamId' as away
    from jsonb_array_elements(planned) f(value) where f.value->>'startsAt' is not null
  ), resources as (
    select s.fixture_id,s.starts,s.ends,r.kind,r.resource
    from slots s cross join lateral (values ('court',s.court),('team',s.home),('team',s.away)) r(kind,resource)
  ), checked as (
    select r.kind,r.starts,lag(r.starts) over ordered as previous_start,
      max(r.ends) over (ordered rows between unbounded preceding and 1 preceding) as previous_end
    from resources r window ordered as (partition by r.kind,r.resource order by r.starts,r.fixture_id)
  ) select kind into conflict_kind from checked
    where starts=previous_start or starts<previous_end order by kind limit 1;
  if found then raise exception 'A % has overlapping league fixture bookings',conflict_kind; end if;
  return planned;
end $$;

create function private.guard_native_team_league_booking_publication()
returns trigger language plpgsql set search_path='' as $$
declare first_day date; last_day date;
begin
  if old.state='draft' and new.state='published' then
    select c.start_date::date,c.end_date::date into first_day,last_day
      from public.calendar c where c.id=new.event_id for share;
    perform private.native_team_league_schedule(new.fixtures,new.fixtures,first_day,last_day);
  end if;
  return new;
end $$;

create trigger guard_native_team_league_booking_publication before update of state on private.native_team_leagues
for each row execute function private.guard_native_team_league_booking_publication();

revoke all on function private.native_team_league_schedule(jsonb,jsonb,date,date),private.guard_native_team_league_booking_publication()
  from public,anon,authenticated,service_role;
