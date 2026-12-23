\set ON_ERROR_STOP on
begin;
create schema paid_full_test;
revoke all on schema paid_full_test from public,anon,authenticated,service_role;

insert into public.license_seasons(year,price,renewal_price,coverage_starts_on)
select distinct extract(year from day)::integer,250,200,make_date(extract(year from day)::integer,1,1)
from (values (:'paid_day'::date),((now() at time zone 'Africa/Johannesburg')::date)) days(day)
on conflict (year) do nothing;

insert into auth.users(id,email,email_confirmed_at)
select id,'rehearsal-full-replay-'||:'paid_day'||'-'||suffix||'@example.test',now()
from (values
  ('f0100000-0000-4000-8000-000000000001'::uuid,'organiser'),
  ('f0100000-0000-4000-8000-000000000002'::uuid,'001'),
  ('f0100000-0000-4000-8000-000000000003'::uuid,'scorer')
) actors(id,suffix);
insert into auth.sessions(id,user_id,not_after)
select gen_random_uuid(),id,null from auth.users where id in (
  'f0100000-0000-4000-8000-000000000001','f0100000-0000-4000-8000-000000000002',
  'f0100000-0000-4000-8000-000000000003'
);

create function paid_full_test.nationals_evidence() returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object(
    'calendar',(select jsonb_agg(to_jsonb(c) order by c.id) from public.calendar c where c.id in (9981,9951)),
    'roster',(select jsonb_agg(to_jsonb(r) order by r.id) from public.event_registrations r where r.event_id in (9981,9951)),
    'draws',(select jsonb_agg(to_jsonb(d) order by d.id) from public.draws d where d.event_id in (9981,9951)),
    'matches',(select jsonb_agg(to_jsonb(m) order by m.id) from public.draw_matches m
      join public.draws d on d.id=m.draw_id where d.event_id in (9981,9951)),
    'awards',(select jsonb_agg(to_jsonb(p) order by p.id) from public.player_ranking_points p where p.event_id in (9981,9951)),
    'points',public.get_event_points_sheet(9981)
  )
$$;

create table paid_full_test.before as
select paid_full_test.nationals_evidence() evidence;
do $$ begin
  assert (select jsonb_array_length(evidence#>'{points,divisions,0,rows}')=94 from paid_full_test.before);
end $$;
commit;
