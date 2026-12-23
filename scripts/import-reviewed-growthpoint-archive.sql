-- Run the generated file as an authorised archive operator after approval.
-- The file contains the exact verified public publication of tournament 75314.
\set ON_ERROR_STOP on
begin;
set local lock_timeout='3s';
create temporary table reviewed_growthpoint_input (body bytea not null) on commit drop;
insert into pg_temp.reviewed_growthpoint_input values (decode(:'growthpoint_archive_hex','hex'));
\unset growthpoint_archive_hex
do $archive_growthpoint$
declare
  input bytea:=(select body from pg_temp.reviewed_growthpoint_input);
  publication jsonb;
  inserted boolean;
begin
  if encode(sha256(input),'hex') is distinct from '9e1e333e4d0be7f9c7cd1ef8f88d5382b5af583837e3ce14642877f298432430' then
    raise exception 'The generated publication differs from the reviewed archive' using errcode='22023';
  end if;
  publication:=jsonb_strip_nulls(convert_from(input,'UTF8')::jsonb);

  perform 1 from public.calendar c
  where c.id=479 and c.rankedin_id::text='75314' and c.is_visible
    and c.registration_access='public'
    and c.end_date < (now() at time zone 'Africa/Johannesburg')::date
    and c.rankedin_url ~* '^https://(www\.)?rankedin\.com/(?:[a-z]{2}/)?tournament/75314([/?#]|$)'
  for share;
  if not found then
    raise exception 'The reviewed Growthpoint Calendar record or its saved link changed' using errcode='40001';
  end if;
  if exists(select 1 from public.calendar c where c.id<>479 and (
    c.rankedin_id::text='75314' or c.rankedin_url ~* '^https://(www\.)?rankedin\.com/(?:[a-z]{2}/)?tournament/75314([/?#]|$)')) then
    raise exception 'Another Calendar event links to this publication' using errcode='40001';
  end if;

  insert into private.rankedin_history_records(kind,record_key,event_key,data,last_seen_at)
  values('event','published-tournament:75314','tournament:75314',publication,(publication->>'capturedAt')::timestamptz)
  on conflict(kind,record_key) do nothing;
  inserted:=found;
  if not inserted then
    perform 1 from private.rankedin_history_records
    where kind='event' and record_key='published-tournament:75314'
      and event_key='tournament:75314' and data=publication
    for share;
    if not found then
      raise exception 'A different publication is already stored for Growthpoint' using errcode='40001';
    end if;
  end if;
end;
$archive_growthpoint$;

select jsonb_build_object('eventId',479,'providerId',data->>'providerId','capturedAt',data->>'capturedAt',
  'publishedClasses',jsonb_array_length(data->'classes'),'publishedResults',jsonb_array_length(data->'matches'))
  as archive_receipt
from private.rankedin_history_records where kind='event' and record_key='published-tournament:75314';
commit;
