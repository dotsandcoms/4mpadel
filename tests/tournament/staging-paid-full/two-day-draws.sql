\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'fourm_staging_paid_checkout_test' or inet_server_addr() is not null
    or current_setting('fourm.disposable_fixture',true) is distinct from 'on' then
    raise exception 'Use the isolated paid tournament replay database.' using errcode='55000';
  end if;
end $$;

begin;
set local plpgsql.check_asserts=on;
create temp table two_day_draw_scope on commit drop as
select 900120913::bigint as event_id, id as source_id, organisation_id, end_date-1 as first_day, end_date as last_day
from public.calendar
where id=:'source_event_id'::bigint and organisation_id=:'fixture_org_id'::uuid
  and private.is_staging_paid_checkout_event(id)
  and slug like 'paid-rehearsal-full-replay-%';
grant select on two_day_draw_scope to authenticated;

do $$ begin
  assert (select count(*)=1 from two_day_draw_scope), 'Expected the one completed fictional replay';
  assert not exists (select from public.calendar where id=900120913);
end $$;

insert into public.calendar(id,organisation_id,slug,event_name,city,venue,event_dates,start_date,end_date,start_time,end_time,
  courts_count,sapa_status,event_status,is_visible,is_manual,is_league,is_weekly,is_quick_event,licences_required,
  license_required_default,entry_fee,payment_method,allow_payments,allow_payments_after_close,allow_temporary_license,
  sanction_status,registration_access,weekly_payment_policy,registration_opens_at,registration_closes_at)
select event_id,organisation_id,'free-rehearsal-round-planning-full-replay','Fictional two-day organiser replay',
  'Johannesburg','Fictional Review Courts',first_day::text||' - '||last_day::text,first_day,last_day,'08:00','18:00',
  2,'Gold','active',true,true,false,false,false,true,true,0,'platform',false,false,false,'approved','public','pay_now',
  first_day::timestamptz-interval '1 day',now()+interval '30 minutes'
from two_day_draw_scope;

insert into public.tournament_divisions(event_id,name,gender,format,sort_order,is_active,entry_fee,
  entry_limit,license_required,ranking_tier_id,ranking_category)
select s.event_id,d.name,'Men','doubles',d.ordinal,true,0,4,true,t.id,1
from two_day_draw_scope s cross join (values ('Men Open',1),('Men Advanced',2)) d(name,ordinal)
join public.ranking_tiers t on t.code='gold';

insert into public.event_play_days(event_id,play_date,start_time,end_time,courts_count,
  minimum_break_minutes,match_duration_minutes,is_active,is_removed)
select s.event_id,d,'08:00','18:00',2,10,60,true,false
from two_day_draw_scope s cross join lateral (values (s.first_day),(s.last_day)) days(d);

insert into public.event_registrations(event_id,division_id,division,email,full_name,partner_email,partner_name,
  status,payment_status,partner_payment_status,payment_method,is_test)
select s.event_id,d.id,d.name,r.email,r.full_name,r.partner_email,r.partner_name,'registered','comped','comped','manual',true
from two_day_draw_scope s join public.tournament_divisions d on d.event_id=s.event_id
join public.event_registrations r on r.event_id=s.source_id and r.is_test and r.status='registered';

-- On 1 January the registration licence check uses the previous playing day's season.
insert into public.license_seasons(year,price,renewal_price,coverage_starts_on)
select extract(year from s.first_day)::integer,250,200,date_trunc('year',s.first_day)::date
from two_day_draw_scope s where extract(year from s.first_day)<>extract(year from s.last_day)
on conflict (year) do nothing;

insert into public.annual_licenses(player_id,season_year,source,valid_from)
select distinct p.id,extract(year from s.first_day)::integer,'complimentary',date_trunc('year',s.first_day)::date
from two_day_draw_scope s join public.event_registrations r on r.event_id=s.event_id and r.is_test
join public.players p on p.email=r.email
where extract(year from s.first_day)<>extract(year from s.last_day)
on conflict (player_id,season_year) do nothing;

insert into private.staging_fixed_pair_forward_events(event_id,organisation_id)
select event_id,organisation_id from two_day_draw_scope;

update public.calendar c set registration_closes_at=(s.first_day+time '07:00') at time zone 'Africa/Johannesburg'
from two_day_draw_scope s where c.id=s.event_id;

create temp table two_day_teams on commit drop as
select r.division_id,row_number() over(partition by r.division_id order by r.email)::integer as seed,
  r.id as registration_id,gen_random_uuid() as entry_id
from two_day_draw_scope s join public.event_registrations r on r.event_id=s.event_id
join public.event_registrations partner on partner.event_id=r.event_id and partner.division_id=r.division_id
  and partner.email=r.partner_email and partner.partner_email=r.email
where r.email<partner.email;
grant select on two_day_teams to authenticated;

create function pg_temp.two_day_draw(p_action text,p_payload jsonb default '{}') returns jsonb language sql as $$
  select public.tm_host_fixed_draw_preparation(organisation_id,event_id,p_action,p_payload) from two_day_draw_scope
$$;

select set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',u.id,
  'email',u.email,'session_id',s.id)::text,true) as owner_claims
from auth.users u join auth.sessions s on s.user_id=u.id
where u.id=:'fixture_owner_id'::uuid and u.deleted_at is null and (s.not_after is null or s.not_after>now()) \gset

set local role authenticated;
do $prepare$
declare
  division uuid;
  receipt jsonb;
  draw_plan jsonb;
  final_id uuid;
begin
  assert (select count(*)=8 from two_day_teams);
  for division in select distinct division_id from two_day_teams order by division_id loop
    assert (select count(*)=4 from two_day_teams where division_id=division);
    perform pg_temp.two_day_draw('confirm',jsonb_build_object(
      'p_kind','players','p_division',division,'p_expected',0,'p_payload','{}'::jsonb));
    perform pg_temp.two_day_draw('confirm',jsonb_build_object('p_kind','format_and_seeds','p_division',division,
      'p_expected',1,'p_payload',jsonb_build_object(
        'configuration','{"format":"knockout","ranking_source":"active","sets_to_win":2,"seeded_team_count":4,"plate_mode":"none"}'::jsonb,
        'seeds',(select jsonb_agg(registration_id order by seed) from two_day_teams where division_id=division))));

    final_id:=gen_random_uuid();
    select jsonb_build_object('format','knockout','groups','[]'::jsonb,
      'entries',(select jsonb_agg(jsonb_build_object('id',entry_id,'source_registration_id',registration_id) order by seed)
        from two_day_teams where division_id=division),
      'matches',jsonb_agg(jsonb_build_object('id',coalesce(m.id,gen_random_uuid()),'stage','knockout',
        'round_number',m.round_number,'bracket_position',m.position,'round_code',m.code,'round_label',m.label,
        'entry_one_id',one.entry_id,'entry_two_id',two.entry_id,
        'winner_to_match_id',case when m.round_number=1 then final_id end,
        'winner_to_slot',case when m.round_number=1 then m.position end) order by m.round_number,m.position))
    into draw_plan
    from (values (null::uuid,1,1,'SF','Semifinal'),(null::uuid,1,2,'SF','Semifinal'),(final_id,2,1,'F','Final'))
      m(id,round_number,position,code,label)
    left join two_day_teams one on m.round_number=1 and one.division_id=division and one.seed=m.position
    left join two_day_teams two on m.round_number=1 and two.division_id=division and two.seed=5-m.position;
    receipt:=pg_temp.two_day_draw('save_draw',jsonb_build_object(
      'p_division',division,'p_expected',3,'p_draw_token',null,'p_draw',draw_plan));
    assert receipt->>'drawId' is not null;
  end loop;
end
$prepare$;
select public.tm_host_fixed_court_schedule(organisation_id,event_id,'snapshot','{}') from two_day_draw_scope;
commit;
