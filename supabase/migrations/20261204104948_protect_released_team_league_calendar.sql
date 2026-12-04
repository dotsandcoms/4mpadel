-- Calendar deletion cascades into the season. Keep released fixtures and results.
create function private.protect_released_team_league_delete()
returns trigger language plpgsql set search_path='' as $$
begin
  raise exception using
    errcode='PCL01',
    message='This event has a published Team League. Hide the event from the website to keep its fixtures and standings.';
end $$;
revoke all on function private.protect_released_team_league_delete()
  from public,anon,authenticated,service_role;

create trigger protect_released_team_league_delete
before delete on private.native_team_leagues
for each row when (old.state in ('published','completed'))
execute function private.protect_released_team_league_delete();
