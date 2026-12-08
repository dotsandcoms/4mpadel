-- Run node tests/americanoRosterPrivacyDb.mjs on the dedicated empty local DB.
do $$ begin
  if current_database()<>'fourm_americano_privacy_test'
    or coalesce(inet_server_addr() not in ('127.0.0.1','::1'),false) then
    raise exception 'This fixture requires the disposable local test database';
  end if;
end $$;
begin;
\i tests/tournament/schema.sql

create schema private;
grant usage on schema private to authenticated,service_role;
alter table public.calendar
  add column is_visible boolean default true, add column registration_access text default 'public',
  add column event_status text, add column city text, add column image_url text;
alter table public.players add column approved boolean default true, add column image_url text;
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

insert into auth.users values ('00000000-0000-4000-8000-000000000001','admin@example.invalid'),
  ('00000000-0000-4000-8000-000000000002','different-admin@example.invalid');
insert into public.calendar(id,event_name,start_date,end_date)
values (21,'Fictional Americano','2034-11-09','2034-11-09');
insert into public.tournament_divisions(id,event_id,name) values
  ('00000000-0000-4000-8000-000000000023',21,'Team Americano');
insert into public.event_notification_follows values (21,'spectator@example.invalid',true);
insert into public.players(id,name,email,points) values
  (1,'A','a@example.invalid',1210),(2,'B','b@example.invalid',1150),
  (3,'C','c@example.invalid',1010),(4,'D','d@example.invalid',1090);
insert into public.event_registrations(id,event_id,division_id,full_name,email,partner_name,partner_email,payment_status)
values
  ('00000000-0000-4000-8000-000000000031',21,'00000000-0000-4000-8000-000000000023','A','a@example.invalid','B','b@example.invalid','paid'),
  ('00000000-0000-4000-8000-000000000032',21,'00000000-0000-4000-8000-000000000023','C','c@example.invalid','D','d@example.invalid','paid');

create table public.privacy_fixture_rotation(state jsonb not null);
insert into public.privacy_fixture_rotation values ('{
 "variant":"team","rounds":1,"points":24,"courts":1,
 "players":[
  {"id":"00000000-0000-4000-8000-000000000031","name":"A","email":"a@example.invalid"},
  {"id":"00000000-0000-4000-8000-000000000031:partner","name":"B","email":"b@example.invalid"},
  {"id":"00000000-0000-4000-8000-000000000032","name":"C","email":"c@example.invalid"},
  {"id":"00000000-0000-4000-8000-000000000032:partner","name":"D","email":"d@example.invalid"}
 ],
 "teams":[{"id":"team-1","name":"A / B","players":["00000000-0000-4000-8000-000000000031","00000000-0000-4000-8000-000000000031:partner"]},
          {"id":"team-2","name":"C / D","players":["00000000-0000-4000-8000-000000000032","00000000-0000-4000-8000-000000000032:partner"]}],
 "fixtures":[{"id":"r1-m1","round":1,"court":1,"wave":1,"score":null,
   "one":["00000000-0000-4000-8000-000000000031","00000000-0000-4000-8000-000000000031:partner"],
   "two":["00000000-0000-4000-8000-000000000032","00000000-0000-4000-8000-000000000032:partner"],
   "scheduled_start":"2034-11-09T13:00:00Z","scheduled_end":"2034-11-09T13:20:00Z"}]
}'::jsonb);
grant select on public.privacy_fixture_rotation to authenticated;

set local "request.jwt.claim.sub" = '00000000-0000-4000-8000-000000000001';
set local role authenticated;
do $$
declare original jsonb; published jsonb;
begin
  select state into original from public.privacy_fixture_rotation;
  published:=public.save_americano_draw(21,'00000000-0000-4000-8000-000000000023',original,'published',null);
  perform public.save_americano_draw(21,'00000000-0000-4000-8000-000000000023',
    jsonb_set(original,'{fixtures,0,score}','[16,8]'),'in_progress',(published->>'updated_at')::timestamptz);
end $$;
reset role;

insert into public.tournament_finalisations(division_id,event_id,fingerprint,finalised_by)
  select d.division_id,d.event_id,public.tm_result_fingerprint(d.division_id),'00000000-0000-4000-8000-000000000001'
  from public.draws d;
insert into public.tournament_schedules(event_id,source_fingerprint,status,published_assignments)
  select 21,public.tm_source_fingerprint(21),'published',jsonb_build_object(m.id,
    jsonb_build_object('scheduled_start',m.scheduled_start,'court_name',m.court_name))
  from public.draw_matches m;
do $$ begin
  perform public.record_following_native_result((select id from public.draw_matches),'2034-11-09T13:20:00Z');
end $$;
create temp table privacy_baseline as
select d.id,d.division_id,d.scoring_rules,d.updated_at,m.id match_id,m.scheduled_start,
  public.tm_source_fingerprint(21) schedule_fingerprint,public.tm_result_fingerprint(d.division_id) result_fingerprint,
  public.notification_match_state(m.id) notification,
  public.tm_match_players(m.id) collision_keys,
  (select activity from public.privacy_fixture_following where key='native-result:'||m.id) followed,
  (select count(*) from public.privacy_fixture_push) push_count,
  (select jsonb_agg(p.points order by p.id) from public.players p) points
from public.draws d join public.draw_matches m on m.draw_id=d.id;

-- Assert that the fixture covers the affected public surface before the fix.
set local role anon;
do $$ begin
  if (select count(*) from public.draws
      where scoring_rules#>'{americano,players,0}' ? 'email')<>1 then
    raise exception 'The fixture does not cover the legacy public roster';
  end if;
end $$;
reset role;

\i supabase/migrations/20261208152547_native_americano_roster_privacy.sql

set local role anon;
do $$ declare public_roster jsonb; begin
  select scoring_rules#>'{americano,players}' into public_roster from public.draws;
  if public_roster is null or jsonb_array_length(public_roster)<>4
    or public_roster#>>'{1,name}' is distinct from 'B'
    or public_roster#>>'{1,id}' is distinct from '00000000-0000-4000-8000-000000000031:partner'
    or exists(select from jsonb_array_elements(public_roster) p cross join lateral jsonb_object_keys(p) k where k not in ('id','name')) then
    raise exception 'Public display changed or retained private fields';
  end if;
end $$;
reset role;

do $$
declare before_row privacy_baseline;
begin
  select * into strict before_row from privacy_baseline;
  if not exists(select from private.americano_saved_rosters r where r.draw_id=before_row.id
      and r.source_players=before_row.scoring_rules#>'{americano,players}')
    or exists(select from unnest(array['anon','authenticated','service_role']) r(role_name)
      where has_table_privilege(r.role_name,'private.americano_saved_rosters','SELECT')
        or has_table_privilege(r.role_name,'private.americano_saved_rosters','INSERT')
        or has_table_privilege(r.role_name,'private.americano_saved_rosters','UPDATE')
        or has_table_privilege(r.role_name,'private.americano_saved_rosters','DELETE')
        or has_function_privilege(r.role_name,'private.draw_rules_with_saved_roster(uuid,jsonb)','EXECUTE')) then
    raise exception 'Private evidence changed or received an API grant';
  end if;
  if public.tm_source_fingerprint(21) is distinct from before_row.schedule_fingerprint
    or public.tm_result_fingerprint(before_row.division_id) is distinct from before_row.result_fingerprint
    or not exists(select from public.tournament_finalisations f where f.division_id=before_row.division_id and f.fingerprint=public.tm_result_fingerprint(f.division_id))
    or not exists(select from public.tournament_schedules s where s.event_id=21 and s.source_fingerprint=public.tm_source_fingerprint(s.event_id))
    or not exists(select from public.draws d where d.id=before_row.id and d.updated_at=before_row.updated_at)
    or (select jsonb_agg(p.points order by p.id) from public.players p) is distinct from before_row.points then
    raise exception 'Existing schedule, finalisation or points evidence changed';
  end if;
  if jsonb_array_length(before_row.notification->'recipients')<>4
    or public.notification_match_state(before_row.match_id) is distinct from before_row.notification
    or cardinality(before_row.collision_keys)<>4
    or public.tm_match_players(before_row.match_id) is distinct from before_row.collision_keys
    or (select count(*) from public.privacy_fixture_push) is distinct from before_row.push_count then
    raise exception 'Notification recipients, booking keys or publication effects changed';
  end if;
  perform public.record_following_native_result(before_row.match_id,'2034-11-09T13:20:00Z');
  if before_row.followed is null or jsonb_array_length(before_row.followed->'local_player_ids')<>4
    or before_row.followed#>'{payload,scores,0}' is distinct from '[16,8]'::jsonb
    or (select activity from public.privacy_fixture_following where key='native-result:'||before_row.match_id)
        is distinct from before_row.followed then
    raise exception 'Followed-player IDs or scores changed';
  end if;
end $$;

-- A current organiser can save scores using the sanitised public draw or a
-- pre-deployment edit page that still holds the original frozen source.
set local role authenticated;
do $$
declare current_draw public.draws; original jsonb; edited jsonb;
begin
  select * into strict current_draw from public.draws;
  edited:=public.save_americano_draw(21,current_draw.division_id,
    jsonb_set(current_draw.scoring_rules->'americano','{fixtures,0,score}','[17,7]'),'in_progress',current_draw.updated_at);
  if edited#>'{scoring_rules,americano,players,0}' ? 'email'
    or edited#>'{scoring_rules,americano,fixtures,0,score}' is distinct from '[17,7]'::jsonb then
    raise exception 'The legacy editor could not save a score from the public projection';
  end if;
  select state into strict original from public.privacy_fixture_rotation;
  edited:=public.save_americano_draw(21,current_draw.division_id,
    jsonb_set(original,'{fixtures,0,score}','[18,6]'),'in_progress',(edited->>'updated_at')::timestamptz);
  if edited#>'{scoring_rules,americano,players,0}' ? 'email'
    or edited#>'{scoring_rules,americano,fixtures,0,score}' is distinct from '[18,6]'::jsonb then
    raise exception 'The legacy editor could not save a score from the previous frozen source';
  end if;
  begin
    perform public.save_americano_draw(21,current_draw.division_id,
      jsonb_set(original,'{fixtures,0,score}','[19,5]'),'in_progress',current_draw.updated_at);
    raise exception 'fixture: stale save unexpectedly succeeded';
  exception when raise_exception then
    if sqlerrm not like 'This draw changed in another session%' then raise; end if;
  end;
end $$;
reset role;
do $$ begin
  if (select source_players from private.americano_saved_rosters)
    is distinct from (select state->'players' from public.privacy_fixture_rotation) then
    raise exception 'Saving results discarded the original private roster';
  end if;
end $$;


-- A future draft created by an existing client also stores contact privately.
insert into public.tournament_divisions(id,event_id,name) values
  ('00000000-0000-4000-8000-000000000024',21,'Second Team Americano');
insert into public.event_registrations(id,event_id,division_id,full_name,email,partner_name,partner_email,payment_status)
values
  ('00000000-0000-4000-8000-000000000041',21,'00000000-0000-4000-8000-000000000024','A','a@example.invalid','B','b@example.invalid','paid'),
  ('00000000-0000-4000-8000-000000000042',21,'00000000-0000-4000-8000-000000000024','C','c@example.invalid','D','d@example.invalid','paid');

set local role authenticated;
do $$
declare new_draw jsonb;
begin
  new_draw:=public.save_americano_draw(21,'00000000-0000-4000-8000-000000000024',
    (select replace(replace(state::text,'000000000031','000000000041'),'000000000032','000000000042')::jsonb
      from public.privacy_fixture_rotation),'draft',null);
  if new_draw#>'{scoring_rules,americano,players,0}' ? 'email' then
    raise exception 'The legacy writer can still expose contact on a new draw';
  end if;
end $$;
reset role;

set local "request.jwt.claim.sub" = '00000000-0000-4000-8000-000000000002';
set local role authenticated;
do $$
declare current_draw public.draws;
begin
  select * into strict current_draw from public.draws where status='in_progress';
  begin
    perform public.save_americano_draw(21,current_draw.division_id,current_draw.scoring_rules->'americano',
      'in_progress',current_draw.updated_at);
    raise exception 'fixture: an unrelated account changed the draw';
  exception when raise_exception then
    if sqlerrm <> 'You cannot manage this event' then raise; end if;
  end;
end $$;
reset role;

rollback;
select 'PASS: public roster privacy, official points fingerprints, legacy score edits, schedule keys and notification parity' as result;
