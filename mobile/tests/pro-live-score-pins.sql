-- The service RPC is the only API for the private score subscription table.
select pg_temp.expect(not has_schema_privilege('authenticated', 'live_scores', 'USAGE'), 'private live score schema is hidden');
select pg_temp.expect(not has_function_privilege('authenticated', 'public.pro_live_score_admin(text,jsonb)', 'EXECUTE'), 'player cannot call worker score RPC');
select pg_temp.expect(not has_function_privilege('anon', 'public.pro_live_score_admin(text,jsonb)', 'EXECUTE'), 'anonymous cannot call worker score RPC');
set local role service_role;
select jsonb_build_object(
  'owner', '00000000-0000-0000-0000-000000000001',
  'installation','81000000-0000-0000-0000-000000000001', 'pin','82000000-0000-0000-0000-000000000001',
  'match',101,'platform','ios','teams','["a","b"]'::jsonb,'stopHash',repeat('a',64)
) as score_pin \gset
select pg_temp.expect(public.pro_live_score_admin('start', :'score_pin')='true','create a live score pin');
select pg_temp.expect(public.pro_live_score_admin('token', :'score_pin'::jsonb || jsonb_build_object('token',repeat('t',32)))='true','register an activity token');
select pg_temp.expect(public.pro_live_score_admin('start', :'score_pin')='true','start retry preserves token');
select pg_temp.expect(public.pro_live_score_admin('token', :'score_pin'::jsonb || jsonb_build_object('owner','00000000-0000-0000-0000-000000000002','token',repeat('x',32)))='false','another account cannot attach a token');
select public.pro_live_score_admin('claim') as score_claim \gset
select pg_temp.expect(jsonb_array_length(:'score_claim'::jsonb)=1,'claim only the active score token');
select pg_temp.expect(public.pro_live_score_admin('claim')='[]','a previously leased pin is not claimed twice');
select pg_temp.expect(public.pro_live_score_admin('revoke', :'score_pin'::jsonb || jsonb_build_object('stopHash',repeat('x',64)))='false','unpin ignores a wrong capability');
select pg_temp.expect(public.pro_live_score_admin('start', :'score_pin'::jsonb || jsonb_build_object('pin','82000000-0000-0000-0000-000000000002','match',102,'stopHash',repeat('b',64)))='true','a device can replace its pinned match');
select pg_temp.expect(public.pro_live_score_admin('current', :'score_claim'::jsonb->0)='false','late delivery from replaced pin loses its lease');
select pg_temp.expect(public.pro_live_score_admin('revoke', jsonb_build_object('pin','82000000-0000-0000-0000-000000000002','stopHash',repeat('b',64)))='true','valid unpin clears the matching pin');
reset role;

insert into public.pro_player_follows(user_id,player_id,category)
values ('00000000-0000-0000-0000-000000000001',601,'men');
set local role service_role;
select :'score_pin'::jsonb || jsonb_build_object('match',103) as first_multi,
  :'score_pin'::jsonb || jsonb_build_object('match',104,'pin','82000000-0000-0000-0000-000000000004') as second_multi,
  jsonb_build_object('match',105,'category','men','players','[601]'::jsonb,'teams','["a","b"]'::jsonb) as third_multi \gset
select pg_temp.expect(public.pro_live_score_auto_admin('enable_multi', :'score_pin'::jsonb || jsonb_build_object(
  'session','10000000-0000-0000-0000-000000000001','startToken',repeat('1',32),'inputPushToken',true))='true','new build enables multiple followed scorecards');
select pg_temp.expect(public.pro_live_score_auto_admin('manual_multi', :'first_multi')='true','manual pin uses the same installation');
select pg_temp.expect(public.pro_live_score_auto_admin('opened', :'second_multi')='false','a legacy foreground request preserves its one-pin behavior');
select pg_temp.expect(public.pro_live_score_auto_admin('opened_multi', :'second_multi')='true','opening a second live match can keep the first');
select pg_temp.expect(public.pro_live_score_auto_admin('manual_multi', :'first_multi'::jsonb || jsonb_build_object(
  'pin','82000000-0000-0000-0000-000000000008'))='false','an active match cannot be pinned twice');
select pg_temp.expect(public.pro_live_score_auto_admin('manual_multi', :'first_multi'::jsonb || jsonb_build_object(
  'owner','00000000-0000-0000-0000-000000000002','match',106,'pin','82000000-0000-0000-0000-000000000009'))='false','another user cannot adopt an active installation');
select pg_temp.expect(public.pro_live_score_auto_admin('needed', :'third_multi')='true','an active pin does not suppress another followed match');
select public.pro_live_score_auto_admin('reserve', :'third_multi') as remote_multi \gset
select pg_temp.expect(jsonb_array_length(:'remote_multi'::jsonb)=1,'a followed match has an independent reservation');
select pg_temp.expect(public.pro_live_score_auto_admin('reserve', :'third_multi')='[]','a reservation retry cannot duplicate a match');
select pg_temp.expect(public.pro_live_score_admin('token', :'first_multi'::jsonb || jsonb_build_object('token',repeat('1',32)))='true','first match registers its token');
select pg_temp.expect(public.pro_live_score_admin('token', :'second_multi'::jsonb || jsonb_build_object('token',repeat('2',32)))='true','second match registers an independent token');
select pg_temp.expect(jsonb_array_length(public.pro_live_score_admin('claim'))=2,'two matches can update independently on one device');
select pg_temp.expect(public.pro_live_score_admin('revoke', :'first_multi')='true','unpin releases one match');
select pg_temp.expect(public.pro_live_score_admin('token', :'second_multi'::jsonb || jsonb_build_object('token',repeat('2',32)))='true','unpin leaves the other match active');
select pg_temp.expect(public.pro_live_score_auto_admin('disable', :'score_pin')='true','disabling automatic followed scores releases their reservations');
select pg_temp.expect(public.pro_live_score_admin('stop', :'second_multi')='true','disabling followed scores leaves locally pinned scores active');
reset role;
