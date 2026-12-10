alter table public.players
  add column player_team text,
  add constraint players_player_team_check check (player_team in ('nox','varlion','babolat'));

create index players_public_team_roster_idx on public.players(player_team,name,id)
where approved=true and player_team is not null;

create function private.guard_player_team_assignment() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and new.player_team is not distinct from old.player_team then return new; end if;
  if tg_op='INSERT' and new.player_team is null then return new; end if;
  if not private.worker_write() and not coalesce(private.admin_module('players'),false) then
    raise exception 'Only 4M Padel player administrators can assign a team.' using errcode='42501';
  end if;
  return new;
end $$;

revoke all on function private.guard_player_team_assignment() from public,anon,authenticated,service_role;

create trigger guard_player_team_assignment
before insert or update of player_team on public.players
for each row execute function private.guard_player_team_assignment();

-- Append the team without changing the approved-player projection or its access.
create or replace view public.players_public as
select
  id, name, rank_label, points, win_rate, image_url, created_at, home_club,
  age_group, nationality, category, level, bio, sponsors, gender, approved,
  skill_rating, age, match_form, rankings, rankedin_profile_url, rankedin_id,
  instagram_link, license_type, preferred_ranking, active_ranking_label,
  region, racket_brand, additional_images, club_id, account_type,
  court_side, playing_hand, player_team
from public.players
where approved=true;

revoke insert,update,delete,truncate,references,trigger on public.players_public from public,anon,authenticated,service_role;
grant select on public.players_public to anon,authenticated,service_role;

notify pgrst,'reload schema';
