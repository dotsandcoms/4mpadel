create table public.draw_player_reviews(division_id uuid,event_id bigint,state jsonb);
grant select on public.draw_player_reviews to authenticated;
create table public.event_notification_follows(event_id bigint,email text,following boolean);
create table public.privacy_fixture_push(kind text);
create table public.privacy_fixture_following(key text primary key,activity jsonb not null);
create function public.event_notification_participants(bigint,uuid) returns table(email text)
  language sql stable as $$
    select distinct lower(trim(address))
    from public.event_registrations r cross join lateral unnest(array[r.email,r.partner_email]) a(address)
    where r.event_id=$1 and r.division_id=$2 and r.status is distinct from 'withdrawn' and a.address is not null
  $$;
create function public.enqueue_push(text,text,text,text,text) returns uuid
  language plpgsql as $$begin insert into public.privacy_fixture_push values($2); return gen_random_uuid(); end$$;
create function public.plan_tournament_push(bigint,text,text,text,text,text,text,text,jsonb,timestamptz,timestamptz) returns void
  language sql as $$insert into public.privacy_fixture_push values($5)$$;
create function public.record_following_activity(jsonb) returns void
  language sql as $$
    insert into public.privacy_fixture_following values($1->>'event_key',$1)
      on conflict(key) do update set activity=excluded.activity
  $$;

-- Install the reviewed Live function definitions here.

grant execute on function public.save_americano_draw(bigint,uuid,jsonb,text,timestamptz) to authenticated,anon,service_role;
revoke all on function public.tm_match_players(uuid),public.notification_match_recipients(uuid),public.notification_match_state(uuid),
  public.record_following_native_result(uuid,timestamptz),public.following_tournament_changed(),
  public.notify_draw_published(),public.notify_followed_draw_published() from public,anon,authenticated;
grant execute on function public.tm_match_players(uuid),public.notification_match_recipients(uuid),public.notification_match_state(uuid),
  public.record_following_native_result(uuid,timestamptz),public.following_tournament_changed(),
  public.notify_draw_published(),public.notify_followed_draw_published(),public.tm_source_fingerprint(bigint),
  public.tm_result_fingerprint(uuid) to service_role;
grant select on public.draws to anon;

create trigger following_draw_changed after insert or update of status on public.draws for each row
  execute function public.following_tournament_changed();
create trigger notify_draw_published after insert or update on public.draws for each row
  execute function public.notify_draw_published();
create trigger notify_followed_draw_published after insert or update on public.draws for each row
  execute function public.notify_followed_draw_published();
