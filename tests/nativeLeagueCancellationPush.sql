\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database()<>'fourm_native_league_cancellation_push_test' or to_regclass('public.calendar') is not null then
    raise exception 'Use the empty disposable fourm_native_league_cancellation_push_test database';
  end if;
end $$;
\ir nativeClubLeagueFees.sql
\ir ../supabase/migrations/20260803_player_schedule_events.sql
alter table public.calendar add column featured_event boolean default true,add column featured_result boolean default true,
  add column is_spotlight boolean default true;
\ir ../supabase/migrations/20260824_event_cancellation.sql
\ir ../supabase/migrations/20261203100100_native_league_cancellation.sql

alter table auth.users add column email_confirmed_at timestamptz default now();
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb
$$;
-- Tournament notification relations unrelated to cancellation need only support
-- their trigger/function declarations in this isolated database.
alter table public.draws add column scoring_rules jsonb;
alter table public.draw_entries add column id uuid,add column snapshot jsonb,add column team_name text;
alter table public.tournament_divisions add column name text;
create table public.draw_matches(id uuid primary key,draw_id uuid,entry_one_id uuid,entry_two_id uuid,winner_entry_id uuid,
  status text,round_label text,americano_fixture_key text,scheduled_start timestamptz,round_number integer);
create table public.draw_match_sets(match_id uuid,entry_one_games integer,entry_two_games integer,set_number integer);
create table public.tournament_schedules(event_id bigint,published_assignments jsonb);
create table public.tournament_finalisations(id uuid primary key);
create table public.player_ranking_points(id uuid primary key,event_id bigint,division_id uuid,player_id bigint,points integer,round_code text);

insert into public.players(id,name,email,approved,account_type) values
 (1011,'Pending Team',' Pending-Team@example.invalid ',true,'player'),
 (1012,'Approved Team','approved-team@example.invalid',true,'player'),
 (1013,'Roster Team Only','team-roster@example.invalid',true,'player'),
 (1014,'Native Follower','native-follower@example.invalid',true,'player'),
 (1016,'Declined Team','declined-team@example.invalid',true,'player'),
 (1017,'Unconfirmed Player','unconfirmed@example.invalid',true,'player'),
 (1018,'Banned Player','banned@example.invalid',true,'player'),
 (1019,'Draft Roster Only','draft-roster@example.invalid',true,'player'),
 (1020,'Draft Pending','draft-pending@example.invalid',true,'player'),
 (1021,'Unclaimed Team','unclaimed@example.invalid',true,'player'),
 (1022,'Duplicate Profile One','ambiguous@example.invalid',true,'player'),
 (1023,'Duplicate Profile Two','AMBIGUOUS@example.invalid',true,'player'),
 (1031,'Club Inviter','club-inviter@example.invalid',true,'player'),
 (1032,'Club Partner','club-partner@example.invalid',true,'player'),
 (1033,'Club Pending','club-pending@example.invalid',true,'player'),
 (1034,'Club Approved','club-approved@example.invalid',true,'player'),
 (1035,'Released Club Import','club-import@example.invalid',true,'player'),
 (1036,'Old Round Only','old-round@example.invalid',true,'player'),
 (1037,'Other Club','other-club@example.invalid',true,'player'),
 (1038,'Deleted Club','deleted-club@example.invalid',true,'player'),
 (1039,'Wrong Account Type','not-player@example.invalid',true,'organiser');
insert into auth.users(id,email,email_confirmed_at,banned_until,deleted_at)
 select md5(id::text)::uuid,lower(btrim(email)),case when id<>1017 then now() end,
   case when id=1018 then now()+interval '1 day' end,case when id=1038 then now() end
 from public.players where id in (1011,1012,1013,1014,1016,1017,1018,1019,1020,1022,1031,1032,1033,1034,1035,1036,1037,1038,1039);

insert into public.calendar(id,organisation_id,event_name,allow_payments) values
 (981,'aaaaaaaa-1111-4111-8111-111111111111','Public Team Cup',true),
 (982,'aaaaaaaa-1111-4111-8111-111111111111','Draft Team Cup',true),
 (983,'aaaaaaaa-1111-4111-8111-111111111111','Other Club Cup',true),
 (984,'aaaaaaaa-1111-4111-8111-111111111111','Legacy Cup',true),
 (985,'aaaaaaaa-1111-4111-8111-111111111111','Older Team Cup',false);
update public.calendar set event_status='cancelled',cancelled_at=now()-interval '1 day' where id=985;
insert into private.native_team_leagues(event_id,revision,state,signup_configured,signup_open,teams,fixtures)
values (981,2,'published',true,false,'[{"players":[{"id":"1012"},{"id":"1013"},{"id":"1014"},{"id":"1017"},{"id":"1018"},{"id":"1021"},{"id":"1022"},{"id":"9223372036854775808"}]}]','[]'),
       (982,1,'draft',true,true,'[{"players":[{"id":"1019"}]}]','[]'),
       (985,1,'published',true,false,'[]','[]');
insert into private.native_team_league_registration_requests(event_id,player_id,player_name,team_id,team_name,status) values
 (981,1011,'Pending Team',md5('team')::uuid,'Team','pending'),(981,1012,'Approved Team',md5('team')::uuid,'Team','approved'),
 (981,1016,'Declined Team',md5('team')::uuid,'Team','declined'),(982,1020,'Draft Pending',md5('draft')::uuid,'Draft','pending');
insert into public.event_registrations(id,event_id,email,partner_email,status) values
 (md5('legacy team recipient')::uuid,981,'legacy-team@example.invalid','APPROVED-TEAM@example.invalid','registered'),
 (md5('legacy ordinary recipient')::uuid,984,'legacy-only@example.invalid',null,'registered');

update public.calendar set is_visible=false,registration_access='private',event_name='Private Club Cup title' where id=921;
update private.native_club_leagues set rounds=
  '[{"number":1,"state":"completed","pools":[{"entries":[{"players":[{"id":"1036"}]}]}]},
    {"number":2,"state":"published","pools":[{"entries":[{"players":[{"id":"1035"},{"id":"1038"},{"id":"1039"}]}]}]}]',
  revision=revision+1,published_revision=revision+1 where event_id=921;
insert into private.native_club_leagues(event_id,revision,promote_count,rounds,published_revision,published_promote_count)
 values(983,1,1,'[{"number":1,"state":"draft","pools":[]}]',0,0);
insert into private.native_club_signup(event_id,round_number,entry_size,is_open)
 values(921,2,2,false),(983,1,1,true);
insert into private.native_club_signup_requests(event_id,round_number,player_id,partner_id,players,status)
 values(921,2,1031,1032,'[{"id":"1031"},{"id":"1032"}]','invited'),(921,2,1033,null,'[{"id":"1033"}]','pending'),
   (921,2,1034,null,'[{"id":"1034"}]','approved'),(921,1,1036,null,'[{"id":"1036"}]','approved'),
   (983,1,1037,null,'[{"id":"1037"}]','approved');

\ir ../supabase/migrations/20260814_player_push_notifications.sql
-- Update preferences before the baseline notification triggers are installed.
update public.players set notification_prefs='{"followed_events":false}' where id=1014;
update public.players set notification_prefs='{"event_cancelled":false}' where id=1033;
update public.players set notification_prefs=jsonb_build_object('quiet_hours_enabled',true,'timezone','Africa/Johannesburg',
  'quiet_start',extract(hour from now() at time zone 'Africa/Johannesburg')::integer,
  'quiet_end',(extract(hour from now() at time zone 'Africa/Johannesburg')::integer+23)%24) where id=1011;
\ir ../mobile/supabase/migrations/20260925100000_push_delivery.sql
\ir ../mobile/supabase/migrations/20260925120000_tournament_notifications.sql
\ir ../mobile/supabase/migrations/20260928150000_schedule_removal_unfollow.sql
\ir ../supabase/migrations/20261203100500_native_league_cancellation_notifications.sql

insert into public.event_notification_follows(event_id,email,following) values
 (981,'native-follower@example.invalid',true),(981,'ordinary-follower@example.invalid',true),
 (981,'ORDINARY-FOLLOWER@example.invalid',true),(981,'Approved-Team@example.invalid',true),
 (981,'unfollowed@example.invalid',true),(984,'legacy-follower@example.invalid',true),
 (985,'archived-follower@example.invalid',true);
insert into public.player_schedule_events(event_id,user_email) values
 (981,'ordinary-follower@example.invalid'),(981,'unfollowed@example.invalid'),(985,'archived-follower@example.invalid');
delete from public.player_schedule_events where event_id=981 and user_email='unfollowed@example.invalid';
delete from public.player_schedule_events where event_id=985 and user_email='archived-follower@example.invalid';

create function pg_temp.cancel_for_push(p_event bigint,p_reason text) returns jsonb language plpgsql as $$
declare
  organisation uuid:='aaaaaaaa-1111-4111-8111-111111111111';
  review jsonb:=public.review_native_league_cancellation(p_event,organisation);
begin
  return public.confirm_native_league_cancellation(p_event,review->>'reviewToken',p_reason,organisation);
end $$;
set role authenticated;
select set_config('club_score.email','owner@example.invalid',false);
select set_config('club_fee.actor',md5('push owner')::uuid::text,false);
select pg_temp.expect_fee(pg_temp.cancel_for_push(981,'Courts closed') @> '{"state":"cancelled","kind":"team"}',
  'published Team League cancelled through the reviewed lifecycle');
select pg_temp.expect_fee(pg_temp.cancel_for_push(982,'Courts closed') @> '{"state":"cancelled","kind":"team"}',
  'draft Team League can notify valid pending signups');
select public.review_native_league_cancellation(921,'aaaaaaaa-1111-4111-8111-111111111111')->>'reviewToken' as club_notification_token \gset
select pg_temp.expect_fee(public.confirm_native_league_cancellation(921,:'club_notification_token','Courts closed',
  'aaaaaaaa-1111-4111-8111-111111111111') @> '{"state":"cancelled","kind":"club","round":2}',
  'private Club League cancelled for its exact current round');
select public.confirm_native_league_cancellation(921,:'club_notification_token','Courts closed','aaaaaaaa-1111-4111-8111-111111111111');
reset role;
update public.calendar set event_status='cancelled',cancelled_at=clock_timestamp() where id=984;
update public.calendar set event_name='Updated after cancellation' where id=981;

select pg_temp.expect_fee((select array_agg(email order by email) from public.push_outbox where path='/events/981' and type='event_cancelled') =
  array['approved-team@example.invalid','legacy-team@example.invalid','native-follower@example.invalid',
    'ordinary-follower@example.invalid','pending-team@example.invalid','team-roster@example.invalid'],
  'Team scope includes exact applications and released roster once, preserves legacy and follower copies, excludes unavailable and unknown players');
select pg_temp.expect_fee((select data->>'followed_event'='true' from public.push_outbox where email='ordinary-follower@example.invalid')
  and (select public.push_delivery_context(id) ? 'defer_until' from public.push_outbox where email='ordinary-follower@example.invalid')
  and (select following from public.event_notification_follows where event_id=981 and email='ordinary-follower@example.invalid')
  and not exists(select 1 from public.player_schedule_events where event_id=981)
  and (select not following from public.event_notification_follows where event_id=981 and email='unfollowed@example.invalid')
  and (select not following from public.event_notification_follows where event_id=985 and email='archived-follower@example.invalid')
  and (select not (data?'followed_event') and status='pending' from public.push_outbox where email='native-follower@example.invalid')
  and (select email='draft-pending@example.invalid' from public.push_outbox where path='/events/982' and type='event_cancelled'),
  'automatic schedule removal keeps the follower cancellation deliverable, manual removal still unfollows, and native participation has priority');
select pg_temp.expect_fee((select (public.push_delivery_context(id)->>'defer_until')::timestamptz>now()
  from public.push_outbox where email='pending-team@example.invalid'), 'native cancellation preserves quiet-hours delivery');
select pg_temp.expect_fee((select array_agg(email order by email) from public.push_outbox where path='/events/921' and type='event_cancelled' and data?'event_id') =
  array['club-approved@example.invalid','club-import@example.invalid','club-inviter@example.invalid',
    'club-partner@example.invalid','club-pending@example.invalid']
  and (select status='skipped' from public.push_outbox where email='club-pending@example.invalid')
  and not exists(select 1 from public.push_outbox where path='/events/921' and data?'event_id' and body not like 'Your league has been cancelled.%')
  and (select array_agg(email order by email) from public.push_outbox where path='/events/921' and not (data?'event_id')) =
    array['older-booking@example.invalid','player-2@example.invalid'],
  'current Club round reaches both exact invite parties, includes a released import, retains type preference, and omits private names');
select pg_temp.expect_fee((select array_agg(email order by email) from public.push_outbox where path='/events/984' and type='event_cancelled') =
  array['legacy-follower@example.invalid','legacy-only@example.invalid'], 'non-native legacy and follower cancellation remains available');
select pg_temp.expect_fee(not has_function_privilege('authenticated','private.native_league_cancellation_recipients(public.calendar)','execute'),
  'private audience is never exposed to callers');
set role authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',md5('1032')::uuid,'email','club-partner@example.invalid')::text,false);
select pg_temp.expect_fee((select count(*)=1 from public.get_player_notifications() where path='/events/921' and type='event_cancelled'),
  'the installed inbox shows one shared notification for the exact invited partner');
reset role;
\echo Native Team and Club League cancellation notification checks passed.
