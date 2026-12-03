-- Commit the exact player notices with the move. The email service accepts a
-- saved review reference and never takes recipients or content from the browser.
create table private.host_division_move_emails (
  id uuid primary key default gen_random_uuid(),
  event_id bigint not null references public.calendar(id) on delete cascade,
  organisation_id uuid not null,
  registration_id uuid not null,
  target_division_id uuid not null,
  review_token text not null check (review_token ~ '^[0-9a-f]{64}$'),
  notice jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  accepted_at timestamptz,
  provider_id text,
  unique(event_id,organisation_id,review_token,registration_id)
);
alter table private.host_division_move_emails enable row level security;
revoke all on private.host_division_move_emails from public,anon,authenticated,service_role;
create index host_division_move_emails_entry on private.host_division_move_emails(event_id,registration_id,created_at);

create function private.queue_host_division_move_emails(
  p_event bigint,p_organisation uuid,p_source uuid,p_target uuid,p_entries uuid[],p_review_token text
) returns void language sql security definer set search_path='' as $$
  insert into private.host_division_move_emails(event_id,organisation_id,registration_id,target_division_id,review_token,notice)
  select c.id,c.organisation_id,r.id,target.id,p_review_token,jsonb_build_object(
    'to',lower(btrim(r.email)), 'eventName',coalesce(nullif(btrim(c.event_name),''),'your event'),
    'playerName',coalesce(nullif(btrim(r.full_name),''),'Player'), 'fromDivision',source.name, 'toDivision',target.name,
    'feeChange',case when coalesce(target.entry_fee,0)>coalesce(source.entry_fee,0) then 'higher'
      when coalesce(target.entry_fee,0)<coalesce(source.entry_fee,0) then 'lower' else 'same' end,
    'paymentPending',lower(coalesce(r.payment_status,'')) in ('pending','unpaid','partially_paid')
  )
  from public.calendar c
  join public.event_registrations r on r.event_id=c.id
  join public.tournament_divisions target on target.event_id=c.id and target.id=r.division_id and target.id=p_target
  join public.tournament_divisions source on source.event_id=c.id and source.id=p_source
  where c.id=p_event and c.organisation_id=p_organisation and r.id=any(p_entries)
  on conflict(event_id,organisation_id,review_token,registration_id) do nothing
$$;

create function public.get_host_division_move_notices(p_event bigint,p_organisation uuid,p_review_token text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare event public.calendar;
begin
  event:=private.host_division_move_actor(p_event,p_organisation,false);
  if event.event_status='cancelled' then
    raise exception 'The event has been cancelled.' using errcode='40001';
  end if;
  return (
    with exact as (
      select n.*, exists(select 1 from public.event_registrations r
        where r.id=n.registration_id and r.event_id=n.event_id and r.division_id=n.target_division_id
          and lower(coalesce(r.status,''))<>'withdrawn' and lower(btrim(r.email))=n.notice->>'to')
        and not exists(select 1 from private.host_division_move_emails newer where newer.event_id=n.event_id
          and newer.registration_id=n.registration_id and newer.created_at>n.created_at) as still_current
      from private.host_division_move_emails n
      where n.event_id=p_event and n.organisation_id=p_organisation and n.review_token=p_review_token
    )
    select jsonb_build_object('eventId',p_event::text,'organisationId',p_organisation::text,
      'accepted',count(*) filter(where accepted_at is not null),
      'pending',count(*) filter(where accepted_at is null),
      'notices',coalesce(jsonb_agg(notice||jsonb_build_object('id',id) order by id) filter(where
        accepted_at is null and still_current and created_at>now()-interval '23 hours'
        and notice->>'to' ~ '^[^[:space:]@<>(),]+@[^[:space:]@<>(),]+\.[^[:space:]@<>(),]+$'),'[]'::jsonb))
    from exact having count(*)>0
  );
end $$;

create function public.record_host_division_move_email(p_notice uuid,p_provider_id text)
returns boolean language sql security definer set search_path='' as $$
  with saved as (
    update private.host_division_move_emails
    set accepted_at=clock_timestamp(),provider_id=p_provider_id
    where id=p_notice and accepted_at is null
      and p_provider_id ~ '^[a-z0-9-]{1,128}$'
    returning 1
  ) select exists(select 1 from saved) or exists(select 1 from private.host_division_move_emails
    where id=p_notice and accepted_at is not null and provider_id=p_provider_id)
$$;

revoke all on function private.queue_host_division_move_emails(bigint,uuid,uuid,uuid,uuid[],text),
  public.get_host_division_move_notices(bigint,uuid,text),public.record_host_division_move_email(uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.get_host_division_move_notices(bigint,uuid,text) to authenticated;
grant execute on function public.record_host_division_move_email(uuid,text) to service_role;
notify pgrst,'reload schema';
