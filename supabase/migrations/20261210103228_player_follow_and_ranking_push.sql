begin;

-- The preferences API and outbox both validate the notification type.
alter table public.push_outbox drop constraint push_outbox_type_check;
alter table public.push_outbox add constraint push_outbox_type_check check (type in (
  'registration_complete','event_cancelled','partner_assigned','partner_entry_paid',
  'partner_invite','event_registration','payment_confirmation','payment_reminder',
  'entry_withdrawn','entry_refunded','draws_ready','division_changed','match_reminder',
  'ranking_change','club_announcement','registration_open','early_bird_ending',
  'registration_closing','registration_closed','schedule_published','schedule_changed',
  'match_progression','opponent_confirmed','result_confirmed','result_corrected',
  'tournament_live','tournament_finished','event_updated','pro_match_live','admin_broadcast',
  'new_follower'
));

create or replace function public.notification_type_keys()
returns text[] language sql immutable set search_path = '' as $$
  select array[
    'push_enabled','registration_complete','event_cancelled','partner_assigned','partner_entry_paid',
    'partner_invite','event_registration','payment_confirmation','payment_reminder','entry_withdrawn',
    'entry_refunded','draws_ready','division_changed','match_reminder','ranking_change',
    'club_announcement','registration_open','early_bird_ending','registration_closing',
    'registration_closed','schedule_published','schedule_changed','match_progression',
    'opponent_confirmed','result_confirmed','result_corrected','tournament_live','tournament_finished',
    'event_updated','followed_events','quiet_hours_enabled','pro_match_live','admin_broadcast','new_follower'
  ];
$$;

create function private.notify_new_player_follower()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  target_email text;
  target_account uuid;
  follower_email text;
  follower_profile bigint;
begin
  select lower(trim(u.email)) into follower_email
  from auth.users u
  where u.id = new.user_id and u.email_confirmed_at is not null and u.deleted_at is null
    and coalesce(u.banned_until, '-infinity'::timestamptz) <= now() and not coalesce(u.is_anonymous, false);

  select lower(trim(p.email)), u.id into target_email, target_account
  from public.players p
  join auth.users u on lower(trim(u.email)) = lower(trim(p.email))
  where p.id = new.player_id and p.approved is true
    and u.email_confirmed_at is not null and u.deleted_at is null
    and coalesce(u.banned_until, '-infinity'::timestamptz) <= now() and not coalesce(u.is_anonymous, false);

  if nullif(follower_email, '') is null or nullif(target_email, '') is null or follower_email = target_email
    or exists (select 1 from messaging.blocks b
      where (b.user_id = new.user_id and b.blocked_id = target_account)
         or (b.blocked_id = new.user_id and b.user_id = target_account))
    then return new;
  end if;

  select p.id into follower_profile
  from public.players p
  join public.players_public visible on visible.id = p.id and visible.approved is true
  where lower(trim(p.email)) = follower_email
  order by p.id limit 1;
  if follower_profile is null then return new; end if;

  -- The follow key serializes repeat inserts for the same pair.
  if not exists (select 1 from public.push_outbox o
    where o.email = target_email and o.type = 'new_follower' and o.created_at >= now() - interval '24 hours'
      and o.data->>'follower_player_id' = follower_profile::text and o.data->>'player_id' = new.player_id::text
  ) then
    perform public.enqueue_push(target_email, 'new_follower', 'New follower',
      'Someone started following you on 4M Padel.', '/(tabs)/profile',
      jsonb_build_object('follower_player_id', follower_profile, 'player_id', new.player_id));
  end if;
  return new;
end;
$$;

revoke all on function private.notify_new_player_follower() from public, anon, authenticated, service_role;

create trigger notify_new_player_follower
after insert on public.local_player_follows
for each row execute function private.notify_new_player_follower();

-- Keep tournament notifications on the existing revision-aware queue.
create or replace function public.notify_ranking_award()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  recipient text;
  event_name text;
begin
  if tg_op = 'UPDATE' and (new.points, new.round_code, new.reversal_of)
    is not distinct from (old.points, old.round_code, old.reversal_of) then return new;
  end if;
  select p.email into recipient from public.players p where p.id = new.player_id;
  select c.event_name into event_name from public.calendar c where c.id = new.event_id;
  perform public.plan_tournament_push(new.event_id, recipient, 'ranking:' || new.id,
    md5(jsonb_build_array(new.points, new.round_code, new.reversal_of)::text), 'ranking_change',
    'Your ranking points have been updated',
    coalesce(event_name, 'Your tournament') || ': your points award is now ' || new.points || '.',
    '/events/' || new.event_id || '?division=' || new.division_id || '&tab=Results',
    jsonb_build_object('audience', 'award', 'award_id', new.id, 'points', new.points,
      'round', new.round_code, 'reversal', new.reversal_of),
    now() + interval '60 seconds', now() + interval '24 hours');
  return new;
end;
$$;

create or replace function public.notify_published_rankings()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  current_rank jsonb;
  prior_rank jsonb;
  rankings_path text := '/(tabs)/rankings';
  rank_moved boolean := false;
  points_changed boolean := new.points is not null and new.points <> coalesce(old.points, 0);
begin
  if (new.points, new.rankings, new.gender) is not distinct from (old.points, old.rankings, old.gender)
    or nullif(trim(new.email), '') is null or new.approved is distinct from true then return new;
  end if;

  -- Compare the same published ranking. Ignore stale imports and preserve
  -- existing rank-movement alerts when the points themselves haven't changed.
  select value into current_rank
    from jsonb_array_elements(public.following_sapa_main_rankings(new.rankings, new.gender));
  select value into prior_rank
    from jsonb_array_elements(public.following_sapa_main_rankings(old.rankings, old.gender))
    where value->>'ranking_scope' = current_rank->>'ranking_scope';

  if current_rank is not null and prior_rank is not null then
    if current_rank->>'edition_date' < prior_rank->>'edition_date' then return new; end if;
    points_changed := points_changed or (
      current_rank->>'points' is not null and prior_rank->>'points' is not null
      and (current_rank->>'points')::numeric <> (prior_rank->>'points')::numeric
    );
    rank_moved := public.following_ranking_change_relevant(prior_rank->>'rank', current_rank->>'rank');
    rankings_path := rankings_path || '?view=Rankings&source=4m&gender='
      || case current_rank->>'age_group_id' when '82' then 'men' else 'women' end;
  end if;

  if points_changed then
    perform public.enqueue_push(new.email, 'ranking_change', 'Your ranking points have been updated',
      'Open Rankings to see your latest points.', rankings_path);
  elsif rank_moved then
    perform public.enqueue_push(new.email, 'ranking_change',
      'SAPA ' || (current_rank->>'age_group') || ' ranking update',
      'Your SAPA ' || (current_rank->>'age_group') || ' ranking moved from #'
        || (prior_rank->>'rank') || ' to #' || (current_rank->>'rank') || '.',
      rankings_path);
  end if;
  return new;
end;
$$;

commit;
