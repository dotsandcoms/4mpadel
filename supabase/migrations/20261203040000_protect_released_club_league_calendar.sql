-- A Calendar delete cascades through this row. Abort that transaction once a
-- round has been released, even when the current round is a private draft.
create function private.protect_released_club_league_delete()
returns trigger language plpgsql set search_path='' as $$
begin
  raise exception using
    errcode='PCL01',
    message='This event has a published Club League round. Hide the event from the website to keep its fixtures and standings.';
end $$;
revoke all on function private.protect_released_club_league_delete()
  from public,anon,authenticated,service_role;

create trigger protect_released_club_league_delete
before delete on private.native_club_leagues
for each row when (old.published_revision>0)
execute function private.protect_released_club_league_delete();
