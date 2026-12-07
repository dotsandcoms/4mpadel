-- Invoked inside the importer transaction after verifying the connection and schema.
create temporary table rehearsal_seed_packet on commit drop as
select fixture, fixture->'event' as event, fixture->'organiser' as organiser,
  case when fixture ? 'organiser' then gen_random_uuid() end as organisation_id,
  800000000 + ((hashtextextended(fixture#>>'{event,slug}',0) & 9223372036854775807) % 300000000) as event_id
from (select :'rehearsal_fixture'::jsonb fixture) packet;

create temporary table rehearsal_seed_players on commit drop as
select p.key,p.name,p.email,p."seedPoints" points,p."licenceSeason" season,
  1000000000 + ((hashtextextended(seed.event->>'slug',1) & 9223372036854775807) % 500000000)
    + right(p.key,3)::bigint as player_id,
  case when exists (
    select from jsonb_to_recordset(seed.fixture->'registrations') r("playerKey" text,"partnerKey" text,"divisionKey" text)
    where p.key in (r."playerKey",r."partnerKey") and r."divisionKey" in ('women-elite','women-advanced')
  ) then 'female' else 'male' end as gender
from rehearsal_seed_packet seed
cross join lateral jsonb_to_recordset(seed.fixture->'players') p(key text,name text,email text,"seedPoints" integer,"licenceSeason" integer)
where p.key ~ '^player-[0-9]{3}$'
  and p.name = 'Fictional player ' || right(p.key,3)
  and p.email = 'rehearsal-' || (seed.fixture->>'run') || '-' || (seed.event->>'start_date') || '-' || right(p.key,3) || '@example.test';

do $$
declare
  seed rehearsal_seed_packet%rowtype;
  organiser_email text;
  organiser_user uuid;
begin
  select * into strict seed from rehearsal_seed_packet;
  if coalesce(seed.fixture @> '{"schemaVersion":1,"synthetic":true,"event":{"is_manual":true,"is_visible":false,"allow_payments":false}}'
      and seed.fixture->>'run' ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(seed.fixture->>'run') <= 24
      and seed.event->>'slug' = 'nationals-rehearsal-' || (seed.fixture->>'run') || '-' || (seed.event->>'start_date')
      and jsonb_array_length(seed.fixture->'players') = 196 and jsonb_array_length(seed.fixture->'divisions') = 4
      and jsonb_array_length(seed.fixture->'registrations') = 201 and jsonb_array_length(seed.fixture->'playDays') = 4,false) is not true
    or (select count(distinct key) from rehearsal_seed_players where season=extract(year from (seed.event->>'start_date')::date)) <> 196 then
    raise exception 'Use an unmodified synthetic Nationals rehearsal packet.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('nationals-rehearsal:' || seed.event_id,0));
  if exists (select from public.calendar c where c.id=seed.event_id or c.slug=seed.event->>'slug')
    or exists (select from rehearsal_seed_players f join public.players p on p.id=f.player_id or lower(btrim(p.email))=f.email)
    or exists (select from rehearsal_seed_players f join auth.users a on lower(btrim(a.email))=f.email) then
    raise exception 'The rehearsal namespace is already in use. Choose a different run name. Existing records were kept.';
  end if;

  if seed.organisation_id is not null then
    organiser_email := 'rehearsal-' || (seed.fixture->>'run') || '-' || (seed.event->>'start_date') || '-organiser@example.test';
    if seed.organiser is distinct from jsonb_build_object('email',organiser_email,'slug',(seed.event->>'slug') || '-host',
        'name','Fictional rehearsal organiser (' || (seed.fixture->>'run') || ')') then
      raise exception 'Use the fictional organiser from the generated rehearsal packet.';
    end if;

    begin
      select a.id into strict organiser_user from auth.users a
      where lower(btrim(a.email)) = organiser_email and a.email_confirmed_at is not null and a.deleted_at is null
        and (a.banned_until is null or a.banned_until < now()) and a.is_anonymous is not true
      for share;
    exception when no_data_found or too_many_rows then
      raise exception 'Create the exact confirmed rehearsal organiser in the isolated Auth project before importing.';
    end;

    if public.is_super_admin(organiser_email) is true
      or exists (select from public.admin_sidebar_permissions a where lower(btrim(a.email)) = organiser_email)
      or exists (select from public.tournament_access a where a.user_id = organiser_user)
      or exists (select from public.organisation_members m where lower(btrim(m.user_email)) = organiser_email)
      or exists (select from public.organisations o where o.slug = seed.organiser->>'slug') then
      raise exception 'Use a new rehearsal organisation and a dedicated organiser sign-in without any existing grants.';
    end if;
  end if;

  perform from public.license_seasons s
  where s.year=extract(year from (seed.event->>'start_date')::date)
    and s.coverage_starts_on <= (seed.event->>'start_date')::date for share;
  if not found then
    raise exception 'Configure the event-year licence season on the isolated project before importing.';
  end if;
end;
$$;

insert into public.organisations (id, slug, name, contact_email, status)
select organisation_id, organiser->>'slug', organiser->>'name', organiser->>'email', 'approved'
from rehearsal_seed_packet where organisation_id is not null;

insert into public.organisation_members (organisation_id, user_email, role)
select organisation_id, organiser->>'email', 'owner'
from rehearsal_seed_packet where organisation_id is not null;

insert into public.calendar(id,slug,event_name,city,venue,event_dates,start_date,end_date,start_time,end_time,courts_count,
  sapa_status,event_status,is_visible,is_manual,is_league,licences_required,license_required_default,
  entry_fee,payment_method,allow_payments,sanction_status,organisation_id)
select event_id,event->>'slug',event->>'event_name','Johannesburg',event->>'venue',
  (event->>'start_date') || ' – ' || (event->>'end_date'),(event->>'start_date')::date,(event->>'end_date')::date,
  '07:00','22:00',8,'Major','active',false,true,false,true,true,0,'free',false,'approved',organisation_id
from rehearsal_seed_packet;

insert into public.players(id,name,email,gender,points,approved,account_type)
select player_id,name,email,gender,points,true,'player' from rehearsal_seed_players;

insert into public.annual_licenses(player_id,season_year,source,valid_from)
select p.player_id,p.season,'complimentary',greatest(make_date(p.season,1,1),s.coverage_starts_on)
from rehearsal_seed_players p join public.license_seasons s on s.year=p.season;

create temporary table rehearsal_seed_divisions on commit drop as
select seed.event_id,gen_random_uuid() id,d.obj->>'key' as key,d.obj->>'name' as name,
  case d.obj->>'category' when 'men' then 'male' when 'women' then 'female' end as gender,
  d.obj#>>'{configuration,format}' as format,d.ordinality::integer as sort_order
from rehearsal_seed_packet seed cross join lateral jsonb_array_elements(seed.fixture->'divisions') with ordinality d(obj,ordinality);

insert into public.tournament_divisions(id,event_id,name,gender,format,sort_order,is_active,entry_fee)
select id,event_id,name,gender,format,sort_order,true,0 from rehearsal_seed_divisions order by sort_order;

insert into public.event_play_days(event_id,play_date,start_time,end_time,courts_count,minimum_break_minutes,
  match_duration_minutes,is_active,is_removed)
select seed.event_id,d.play_date,d.start_time,d.end_time,d.courts_count,d.minimum_break_minutes,d.match_duration_minutes,true,false
from rehearsal_seed_packet seed cross join lateral jsonb_to_recordset(seed.fixture->'playDays') d(play_date date,
  start_time time,end_time time,courts_count smallint,minimum_break_minutes smallint,match_duration_minutes smallint);

insert into public.event_registrations(event_id,division_id,division,full_name,email,partner_name,partner_email,
  status,payment_status,is_test)
select seed.event_id,d.id,d.name,p.name,p.email,partner.name,partner.email,'registered','paid',true
from rehearsal_seed_packet seed cross join lateral jsonb_to_recordset(seed.fixture->'registrations')
  r("divisionKey" text,"playerKey" text,"partnerKey" text)
join rehearsal_seed_divisions d on d.key=r."divisionKey" and d.event_id=seed.event_id
join rehearsal_seed_players p on p.key=r."playerKey"
join rehearsal_seed_players partner on partner.key=r."partnerKey" and p.player_id<>partner.player_id;

select event_id::text as rehearsal_event_id from rehearsal_seed_packet \gset
