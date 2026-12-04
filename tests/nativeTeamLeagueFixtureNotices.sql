\set ON_ERROR_STOP on
set client_min_messages=warning;
do $$begin
  if current_database()<>'fourm_native_league_cancellation_push_test'
    or to_regprocedure('public.claim_push_deliveries()') is null
    or to_regprocedure('private.queue_team_league_fixture_move(public.calendar,jsonb,jsonb)') is not null then
    raise exception 'Run after the disposable native league cancellation push fixture';
  end if;
end $$;

\ir ../supabase/migrations/20261202080000_native_team_league_captain_lineups.sql
\ir ../supabase/migrations/20261202100000_native_team_league_draft_rosters.sql
drop function public.get_public_native_team_league_with_pools(bigint);
\ir ../supabase/migrations/20261202110000_native_team_league_pools.sql
\ir ../supabase/migrations/20261204104311_native_team_league_published_fixture_moves.sql
\ir ../mobile/supabase/migrations/20260928100000_scoped_push_testing.sql
\ir ../mobile/supabase/migrations/20261201140301_align_push_delivery_recipient_matching.sql
\ir ../mobile/supabase/migrations/20261201140312_serialise_push_delivery_rollups.sql
create schema messaging;
alter table public.push_outbox add column read_at timestamptz;
\ir ../mobile/supabase/migrations/20261116082904_notification_inbox_retention.sql
\ir ../mobile/supabase/migrations/20261201141044_retain_admin_broadcast_announcements.sql
\ir ../supabase/migrations/20261204105831_guard_native_team_league_fixture_notice_delivery.sql
\ir ../supabase/migrations/20261204123506_queue_published_team_league_fixture_notices.sql

begin;
insert into public.players(id,name,email,approved,account_type,notification_prefs) values
 (1101,'Home notices',' BOOKED@example.invalid ',true,'player','{}'),
 (1102,'Home preference off','muted@example.invalid',true,'player','{"schedule_changed":false}'),
 (1103,'Unconfirmed','unverified@example.invalid',true,'player','{}'),
 (1104,'Away quiet hours','quiet@example.invalid',true,'player',jsonb_build_object(
   'quiet_hours_enabled',true,'timezone','Africa/Johannesburg',
   'quiet_start',extract(hour from now() at time zone 'Africa/Johannesburg')::integer,
   'quiet_end',(extract(hour from now() at time zone 'Africa/Johannesburg')::integer+2)%24)),
 (1105,'Suspended','suspended@example.invalid',true,'player','{}'),
 (1106,'Different Pool','other-pool@example.invalid',true,'player','{}'),
 (1107,'Ambiguous email','shared-league@example.invalid',true,'player','{}'),
 (1108,'Other profile','SHARED-LEAGUE@example.invalid',true,'player','{}'),
 (1109,'Unclaimed','unclaimed-league@example.invalid',true,'player','{}');
insert into auth.users(id,email,email_confirmed_at,banned_until)
 select md5(id::text)::uuid,lower(btrim(email)),case when id<>1103 then now() end,
   case when id=1105 then now()+interval '1 day' end
 from public.players where id between 1101 and 1107;
insert into public.player_push_tokens(player_id,email,token,token_kind,platform)
 values (1101,' Booked@Example.Invalid ','ExponentPushToken[fixture-only]','expo','ios');
insert into public.calendar(id,organisation_id,event_name) values
 (990,'aaaaaaaa-1111-4111-8111-111111111111','League fixture notices'),
 (991,'aaaaaaaa-1111-4111-8111-111111111111','Another league');

create function pg_temp.notice_booking(p_fixture text,p_days integer,p_court text) returns jsonb language sql stable as $$
  select jsonb_build_object('fixtureId',md5(p_fixture)::uuid,'startsAt',
    to_char((current_date+p_days)::timestamp+interval '11 hours','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'court',p_court,'durationMinutes',75);
$$;

create function pg_temp.notice_fixture(p_fixture text,p_days integer,p_home text,p_away text) returns jsonb language sql stable as $$
  select (pg_temp.notice_booking(p_fixture,p_days,'Original Court')-'fixtureId')||jsonb_build_object(
    'id',md5(p_fixture)::uuid,'homeTeamId',md5(p_home)::uuid,'awayTeamId',md5(p_away)::uuid,'round',1,'games','[]'::jsonb);
$$;

insert into private.native_team_leagues(event_id,revision,state,teams,fixtures)
values (990,5,'published',jsonb_build_array(
  jsonb_build_object('id',md5('home')::uuid,'name','Home','players','[{"id":"1101"},{"id":"1102"},{"id":"1103"},{"id":"1107"}]'::jsonb),
  jsonb_build_object('id',md5('away')::uuid,'name','Away','players','[{"id":"1104"},{"id":"1105"},{"id":"1109"}]'::jsonb),
  jsonb_build_object('id',md5('other')::uuid,'name','Other pool','players','[{"id":"1106"}]'::jsonb)),
  jsonb_build_array(pg_temp.notice_fixture('moved',2,'home','away'),pg_temp.notice_fixture('untouched',5,'home','other'))),
 (991,1,'published','[]'::jsonb,jsonb_build_array(pg_temp.notice_fixture('moved',2,'home','away')));

-- Unrelated rows with the same type or an unrelated event cannot be superseded.
select public.enqueue_push('other-pool@example.invalid','schedule_changed','Other booking','Other booking','/events/991',
  jsonb_build_object('event_id','991','league_fixture_id',md5('moved')::uuid));
select public.enqueue_push('other-pool@example.invalid','schedule_changed','Legacy schedule','Legacy schedule','/events/990','{"event_id":"990"}');

do $$ begin
  assert not has_function_privilege('authenticated','private.queue_team_league_fixture_move(public.calendar,jsonb,jsonb)','execute');
  assert not has_function_privilege('authenticated','private.native_team_league_fixture_recipients(jsonb,jsonb)','execute');
end $$;

set local role authenticated;
select set_config('club_score.email','foreign@example.invalid',true);
do $$begin
  begin
    perform public.manage_native_team_league(990,5,'move_fixture',pg_temp.notice_booking('moved',3,'Court 3'));
    raise exception 'Foreign organiser moved the fixture';
  exception when insufficient_privilege then null;
  end;
end $$;
select set_config('club_score.email','owner@example.invalid',true);
do $$
declare moved jsonb; same jsonb;
begin
  moved:=public.manage_native_team_league(990,5,'move_fixture',pg_temp.notice_booking('moved',3,'Court 3'));
  assert moved->'notifications'=jsonb_build_object('fixtureId',md5('moved')::uuid,'queued',2);
  assert moved-'notifications'=public.get_public_native_team_league_with_pools(990);
  same:=public.manage_native_team_league(990,6,'move_fixture',pg_temp.notice_booking('moved',3,'Court 3'));
  assert same=moved-'notifications';
end $$;
reset role;

create function pg_temp.fixture_notices() returns setof public.push_outbox language sql stable as $$
  select o.* from public.push_outbox o where o.type='schedule_changed' and o.data->>'event_id'='990'
    and o.data->>'league_fixture_id'=md5('moved')::uuid::text
$$;

do $$
declare booked public.push_outbox; quiet public.push_outbox;
begin
  assert (select array_agg(email order by email) from pg_temp.fixture_notices())=array['booked@example.invalid','muted@example.invalid','quiet@example.invalid'];
  assert (select status='skipped' from pg_temp.fixture_notices() where email='muted@example.invalid');
  select * into strict booked from pg_temp.fixture_notices() where email='booked@example.invalid';
  select * into strict quiet from pg_temp.fixture_notices() where email='quiet@example.invalid';
  assert booked.path='/events/990?tab=Draws&match='||md5('moved')::uuid::text;
  assert booked.body like '%SAST · Court 3.%' and booked.data->>'league_player_id'='1101';
  assert booked.expires_at between now()+interval '23 hours' and now()+interval '25 hours';
  assert public.push_delivery_context(booked.id) ? 'defer_until';
  assert (public.push_delivery_context(quiet.id)->>'defer_until')::timestamptz>now();
  assert messaging.notification_is_current(booked);
  assert (select count(*) from public.claim_push_deliveries(array['booked@example.invalid']) where outbox_id=booked.id)=1;
  assert public.push_delivery_context(booked.id) ? 'defer_until';
  update public.push_outbox set status='sent' where id=booked.id;
end $$;

-- Inbox remains scoped to the exact signed-in player on older app RPCs too.
set local role authenticated;
select set_config('club_fee.actor',md5('1101')::uuid::text,true);
select set_config('request.jwt.claims','{"email":"booked@example.invalid"}',true);
do $$begin
  assert (select count(*)=1 from public.get_player_notifications() where path like '/events/990?tab=Draws&match=%');
end $$;
select set_config('club_fee.actor',md5('1106')::uuid::text,true);
select set_config('request.jwt.claims','{"email":"other-pool@example.invalid"}',true);
do $$begin
  assert not exists(select 1 from public.get_player_notifications() where path like '/events/990?tab=Draws&match=%');
  assert exists(select 1 from public.get_player_notifications() where path='/events/990' and title='Legacy schedule');
end $$;
reset role;

-- Temporary loss of eligibility, row ownership or match scope blocks delivery
-- and unread visibility, independently of whether the old copy was superseded.
savepoint hidden_league;
update public.calendar set registration_access='code' where id=990;
do $$begin
  assert not exists(select 1 from pg_temp.fixture_notices() n where not (public.push_delivery_context(n.id) ? 'skip') or messaging.notification_is_current(n));
end $$;
rollback to hidden_league;
savepoint changed_account;
update public.players set email='changed@example.invalid' where id=1101;
do $$declare notice public.push_outbox; begin
  select * into strict notice from pg_temp.fixture_notices() n where n.email='booked@example.invalid';
  assert public.push_delivery_context(notice.id) ? 'skip' and not messaging.notification_is_current(notice);
end $$;
rollback to changed_account;
savepoint scored_fixture;
update private.native_team_leagues
set fixtures=jsonb_set(fixtures,'{0,games}','[{"sets":[[6,4],[6,4]]}]'::jsonb)
where event_id=990;
do $$begin
  assert not exists(select 1 from pg_temp.fixture_notices() n where not (public.push_delivery_context(n.id) ? 'skip') or messaging.notification_is_current(n));
end $$;
rollback to scored_fixture;

do $$declare notice public.push_outbox; begin
  select * into strict notice from pg_temp.fixture_notices() n where n.email='booked@example.invalid';
  assert not messaging.notification_is_current(notice,notice.expires_at);
  notice.path:='/events/991?tab=Draws&match='||md5('moved')::uuid::text;
  assert not messaging.notification_is_current(notice);
end $$;

-- Reschedule twice, back to the first booking. Only the latest copy stays
-- current, including if an older copy was marked sent before the next move.
set local role authenticated;
select set_config('club_score.email','owner@example.invalid',true);
do $$begin
  perform public.manage_native_team_league(990,6,'move_fixture',pg_temp.notice_booking('moved',4,'Court 4'));
  perform public.manage_native_team_league(990,7,'move_fixture',pg_temp.notice_booking('moved',3,'Court 3'));
  begin
    perform public.manage_native_team_league(990,7,'move_fixture',pg_temp.notice_booking('moved',4,'Court 4'));
    raise exception 'Stale fixture revision accepted';
  exception when serialization_failure then null;
  end;
end $$;
reset role;
do $$begin
  assert (select count(*)=9 and count(*) filter(where not obsolete)=3 and count(*) filter(where obsolete and status='sent')=1
    from pg_temp.fixture_notices());
  assert not exists(select 1 from pg_temp.fixture_notices() n where n.obsolete
    and (not (public.push_delivery_context(n.id) ? 'skip') or messaging.notification_is_current(n)));
  assert (select count(*)=2 from public.push_outbox where title in ('Other booking','Legacy schedule') and not obsolete);
end $$;

-- A failed transaction cannot publish or leave queued notices for its move.
savepoint rolled_back_move;
set local role authenticated;
select set_config('club_score.email','owner@example.invalid',true);
select public.manage_native_team_league(990,8,'move_fixture',pg_temp.notice_booking('moved',4,'Court 4')) is not null as moved;
reset role;
rollback to rolled_back_move;
do $$begin
  assert (select count(*)=9 and count(*) filter(where not obsolete)=3 from pg_temp.fixture_notices());
  assert public.get_public_native_team_league_with_pools(990)->>'revision'='8';
end $$;
rollback;
\echo Reviewed Team League move notices, delivery and inbox checks passed.
