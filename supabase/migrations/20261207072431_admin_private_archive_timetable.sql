-- Staff-supplied timetable evidence is independent of the public archive and competition tables.
create table private.admin_archived_tournament_timetables (
  event_id bigint not null references public.calendar(id) on delete cascade,
  revision integer not null check (revision>0),
  provider_id text not null,
  evidence_key text not null check (evidence_key ~ '^[0-9a-f]{64}$'),
  source_reference text not null check (char_length(source_reference) between 1 and 180),
  bookings jsonb not null check (jsonb_typeof(bookings)='array' and jsonb_array_length(bookings) between 1 and 2000),
  recorded_by uuid not null,
  recorded_at timestamptz not null default now(),
  primary key(event_id,revision)
);
alter table private.admin_archived_tournament_timetables enable row level security;
revoke all on private.admin_archived_tournament_timetables from public,anon,authenticated,service_role;

create function private.admin_archived_timetable_source(p_event bigint,p_provider text)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  event public.calendar;
  receipt jsonb;
  fixtures jsonb;
  match_key text;
begin
  if auth.uid() is null or private.permission_actor_active() is distinct from true
    or public.is_super_admin(auth.email()) is distinct from true then
    raise exception 'Current platform super-admin access is required.' using errcode='42501';
  end if;
  select c.* into event from public.calendar c where c.id=p_event;
  if event.id is null or event.start_date is null
    or lower(coalesce(event.event_status,'')) in ('draft','pending','private','withdrawn','cancelled','canceled')
    or private.admin_migration_event_link(event.rankedin_id::text,event.rankedin_url,event.is_league,event.is_quick_event)
      is distinct from jsonb_build_object('providerId',p_provider,'eventType','tournament','conflict',false)
    or exists (select 1 from public.calendar c where c.id<>p_event and
      private.admin_migration_event_link(c.rankedin_id::text,c.rankedin_url,c.is_league,c.is_quick_event)
        @> jsonb_build_object('providerId',p_provider,'eventType','tournament')) then
    raise exception 'The exact archived tournament or its dates have changed.' using errcode='40001';
  end if;
  receipt:=public.get_rankedin_event_publication(p_event,p_provider,'matches');
  if not private.admin_migration_archive_receipt(receipt,p_event,p_provider,'matches')
    or jsonb_typeof(receipt->'payload') is distinct from 'array' then
    raise exception 'A verified 4M tournament results archive is required.' using errcode='40001';
  end if;

  with played as (
    select m->>'Id' match_id,m->>'TournamentClassId' class_id,m->>'TournamentClassName' division,m
    from jsonb_array_elements(receipt->'payload') m
    where m#>'{MatchResult,IsPlayed}'='true'::jsonb and m->'ShowResult' is distinct from 'false'::jsonb
      and m->'Cancellation' is distinct from 'true'::jsonb and m#>'{MatchResult,HasCancellation}' is distinct from 'true'::jsonb
  )
  select jsonb_agg(jsonb_build_object('matchId',p.match_id,'classId',p.class_id,'division',p.division)
      order by p.class_id,p.match_id),
    encode(sha256(convert_to(jsonb_build_array(p_event,p_provider,event.start_date,coalesce(event.end_date,event.start_date),
      jsonb_agg(p.m order by p.class_id,p.match_id))::text,'UTF8')),'hex')
  into fixtures,match_key from played p
  having count(*) between 1 and 2000 and count(distinct (p.class_id,p.match_id))=count(*)
    and bool_and(coalesce(p.class_id ~ '^[1-9][0-9]{0,18}$' and p.match_id ~ '^[1-9][0-9]{0,18}$'
      and nullif(btrim(p.division),'') is not null,false));
  if fixtures is null then
    raise exception 'The archive does not have a complete list of exact played match IDs.' using errcode='40001';
  end if;
  return jsonb_build_object('eventId',p_event::text,'providerId',p_provider,'evidenceKey',match_key,
    'startDate',event.start_date,'endDate',coalesce(event.end_date,event.start_date),'matches',fixtures);
end $$;

create function public.get_admin_archived_timetable(p_event bigint,p_provider text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  source jsonb:=private.admin_archived_timetable_source(p_event,p_provider);
  saved private.admin_archived_tournament_timetables;
begin
  select * into saved from private.admin_archived_tournament_timetables t where t.event_id=p_event order by t.revision desc limit 1;
  return source||jsonb_build_object('revision',coalesce(saved.revision,0),'saved',
    case when saved.provider_id=p_provider then jsonb_build_object('reference',saved.source_reference,
      'recordedAt',saved.recorded_at,'stale',saved.evidence_key is distinct from source->>'evidenceKey','bookings',saved.bookings) end);
end $$;

create function public.review_admin_archived_timetable(
  p_event bigint,p_provider text,p_evidence_key text,p_expected_revision integer,p_reference text,p_bookings jsonb
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  source jsonb:=public.get_admin_archived_timetable(p_event,p_provider);
  cleaned jsonb;
  reference text:=btrim(p_reference);
begin
  if p_evidence_key is distinct from source->>'evidenceKey' or p_expected_revision is distinct from (source->>'revision')::integer then
    raise exception 'The archive or saved timetable changed. Reload and review the latest evidence.' using errcode='40001';
  end if;
  if reference is null or char_length(reference) not between 1 and 180 or reference ~ '[[:cntrl:]]'
    or jsonb_typeof(p_bookings) is distinct from 'array' then
    raise exception 'Provide the organiser’s source reference and timetable.' using errcode='22023';
  end if;
  if jsonb_array_length(p_bookings)<>jsonb_array_length(source->'matches') then
    raise exception 'Include one booking for every played match in the downloaded template.' using errcode='22023';
  end if;

  with input as (
    select b,b->>'classId' class_id,b->>'matchId' match_id,b->>'startSast' local_start,nullif(btrim(b->>'court'),'') court
    from jsonb_array_elements(p_bookings) b
  ), allowed as (
    select m->>'classId' class_id,m->>'matchId' match_id from jsonb_array_elements(source->'matches') m
  )
  select jsonb_agg(jsonb_build_object('classId',i.class_id,'matchId',i.match_id,'startSast',i.local_start,'court',i.court)
    order by i.class_id,i.match_id) into cleaned
  from input i join allowed a using (class_id,match_id)
  where i.b=jsonb_build_object('classId',i.class_id,'matchId',i.match_id,'startSast',i.local_start,'court',i.court)
    and i.local_start ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} ([01][0-9]|2[0-3]):[0-5][0-9]$'
    and private.public_fixture_timestamp(replace(i.local_start,' ','T')||':00+02:00') is not null
    and left(i.local_start,10) between source->>'startDate' and source->>'endDate'
    and char_length(i.court) between 1 and 120 and i.court !~ '[[:cntrl:]]'
  having count(distinct (i.class_id,i.match_id))=jsonb_array_length(p_bookings)
    and count(*)=jsonb_array_length(p_bookings);
  if cleaned is null then
    raise exception 'Use each exact match once, with a court and a valid SAST start within the event dates.' using errcode='22023';
  end if;
  return jsonb_build_object('eventId',p_event::text,'providerId',p_provider,'evidenceKey',p_evidence_key,
    'revision',p_expected_revision,'reference',reference,'bookings',cleaned,
    'reviewKey',encode(sha256(convert_to(jsonb_build_array(auth.uid(),p_event,p_provider,p_evidence_key,
      p_expected_revision,reference,cleaned)::text,'UTF8')),'hex'));
end $$;

create function public.save_admin_archived_timetable(
  p_event bigint,p_provider text,p_evidence_key text,p_expected_revision integer,p_reference text,p_bookings jsonb,p_review_key text
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare reviewed jsonb;
begin
  if auth.uid() is null or private.permission_actor_active() is distinct from true
    or public.is_super_admin(auth.email()) is distinct from true then
    raise exception 'Current platform super-admin access is required.' using errcode='42501';
  end if;
  -- Serialize staff saves on the same event and keep the exact source stable through confirmation.
  perform c.id from public.calendar c where c.id=p_event for no key update;
  perform r.record_key from private.rankedin_history_records r
    where r.kind='event' and r.record_key='published-tournament:'||p_provider for share;
  reviewed:=public.review_admin_archived_timetable(p_event,p_provider,p_evidence_key,p_expected_revision,p_reference,p_bookings);
  if p_review_key is null or reviewed->>'reviewKey' is distinct from p_review_key then
    raise exception 'The review does not match this exact timetable. Review it again.' using errcode='40001';
  end if;
  insert into private.admin_archived_tournament_timetables(event_id,revision,provider_id,evidence_key,source_reference,bookings,recorded_by)
  values(p_event,p_expected_revision+1,p_provider,p_evidence_key,reviewed->>'reference',reviewed->'bookings',auth.uid());
  return public.get_admin_archived_timetable(p_event,p_provider);
end $$;

revoke all on function private.admin_archived_timetable_source(bigint,text),public.get_admin_archived_timetable(bigint,text),
  public.review_admin_archived_timetable(bigint,text,text,integer,text,jsonb),
  public.save_admin_archived_timetable(bigint,text,text,integer,text,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.get_admin_archived_timetable(bigint,text),
  public.review_admin_archived_timetable(bigint,text,text,integer,text,jsonb),
  public.save_admin_archived_timetable(bigint,text,text,integer,text,jsonb,text) to authenticated;
notify pgrst,'reload schema';
