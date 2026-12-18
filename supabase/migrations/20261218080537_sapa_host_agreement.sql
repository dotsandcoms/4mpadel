set local lock_timeout = '3s';

-- Retain the original player rules, actor, reason and timestamp. Earlier
-- decisions must never imply that the host agreed to these new terms.
alter table private.sapa_event_decisions
  add column host_agreement text,
  add column host_offer jsonb;

-- The old implementation still checks the current owner/admin, account,
-- review key and event state under lock. Only this wrapper may call it.
revoke execute on function private.decide_sapa_event(bigint,uuid,text,text) from authenticated;
drop function public.decide_sapa_event(bigint,uuid,text,text);

create function private.review_sapa_event(p_event_id bigint, p_review_key uuid, p_action text,
    p_reason text, p_agreement text, p_confirmed boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  result jsonb;
begin
  -- SHA-256 of the canonical UTF-8 text, including the exact confirmation.
  -- Reject outdated tabs and old clients that only displayed player rules.
  if p_action in ('accept','decline') and
     (encode(sha256(convert_to(p_agreement,'UTF8')),'hex') is distinct from
       '4d0f355f03eaa817593495aa434c1d708981e95f1d71d556169881e8cf642281'
      or (p_action='accept' and p_confirmed is not true)) then
    raise exception 'Refresh the host agreement and confirm your authority before accepting.';
  end if;
  result := private.decide_sapa_event(p_event_id,p_review_key,p_action,p_reason);
  if p_action in ('accept','decline') then
    update private.sapa_event_decisions d
      set host_agreement=p_agreement,
          host_offer=jsonb_build_object('organisation_id',c.organisation_id,'event',c.event_name,
            'tier',c.sapa_status,'start',c.start_date,'end',c.end_date,'confirmed',p_action='accept')
      from public.calendar c
      where c.id=p_event_id and d.event_id=c.id and d.review_key=p_review_key;
    if not found then raise exception 'Missing agreement decision'; end if;
  end if;
  return result;
end $$;

-- The existing four-argument call remains valid for the later entry review.
create function public.decide_sapa_event(p_event_id bigint, p_review_key uuid, p_action text,
    p_reason text default null, p_agreement text default null, p_confirmed boolean default false)
returns jsonb language sql security invoker set search_path='' as $$
  select private.review_sapa_event(p_event_id,p_review_key,p_action,p_reason,p_agreement,p_confirmed)
$$;
revoke all on function private.review_sapa_event(bigint,uuid,text,text,text,boolean),
  public.decide_sapa_event(bigint,uuid,text,text,text,boolean) from public,anon,authenticated,service_role;
grant execute on function private.review_sapa_event(bigint,uuid,text,text,text,boolean),
  public.decide_sapa_event(bigint,uuid,text,text,text,boolean) to authenticated;

-- One invitation per review. No backfill, no HTTP inside a calendar write.
create table private.sapa_host_emails (
  id uuid primary key,
  event_id bigint not null references public.calendar(id) on delete cascade,
  recipient_hash bytea not null,
  state text not null default 'pending' check (state in ('pending','leased','sent','held')),
  available_at timestamptz not null default now(),
  attempts integer not null default 0,
  lease uuid,
  first_attempt_at timestamptz,
  payload_hash bytea,
  provider_id text,
  sent_at timestamptz
);
alter table private.sapa_host_emails enable row level security;
revoke all on private.sapa_host_emails from public,anon,authenticated,service_role;
create index sapa_host_emails_ready on private.sapa_host_emails(available_at)
  where state in ('pending','leased');

-- Do not fan out to the whole organisation. The contact must be able to
-- respond in the host workspace, even if an event editor supplied the email.
create function private.sapa_host_email_details(e public.calendar) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('email',contact.email,'summary',jsonb_build_object(
    'id',e.id::text,'event',e.event_name,'host',o.name,'tier',e.sapa_status,
    'start',e.start_date,'end',e.end_date))
  from public.organisations o
  cross join lateral (select lower(coalesce(nullif(btrim(e.organiser_email),''),btrim(o.contact_email))) email) contact
  where o.id=e.organisation_id and o.status='approved'
    and e.sapa_rules_status='pending' and e.sapa_review_key is not null
    and e.cancelled_at is null and e.event_status is distinct from 'cancelled'
    and e.is_visible is false and private.sapa_licence(e.sapa_status)
    and contact.email ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9-]+([.][a-z0-9-]+)+$'
    and exists(select from public.organisation_members m where m.organisation_id=o.id
      and m.role in ('owner','admin') and lower(m.user_email)=contact.email)
$$;

create function private.queue_sapa_host_email() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  details jsonb;
begin
  if not coalesce(public.is_super_admin(auth.email()) and private.permission_actor_active(),false) then
    return new;
  end if;
  details := private.sapa_host_email_details(new);
  if details is null then
    raise exception 'Use the email address of an owner or admin of the host organisation to send the agreement.';
  end if;
  insert into private.sapa_host_emails(id,event_id,recipient_hash)
    values(new.sapa_review_key,new.id,sha256(convert_to(details->>'email','UTF8')))
    on conflict (id) do nothing;
  return new;
end $$;

-- The lifecycle guard already rotates keys for changes of host, dates, tier
-- and player rules. A corrected contact or event name on a pending offer must
-- also invalidate its old email and any review still open in another tab.
create function private.refresh_sapa_host_offer() returns trigger
language plpgsql set search_path='' as $$
begin
  new.sapa_review_key := gen_random_uuid();
  return new;
end $$;
revoke all on function private.refresh_sapa_host_offer() from public,anon,authenticated,service_role;
create trigger zzz_refresh_sapa_host_offer before update of organiser_email,event_name on public.calendar
  for each row when (old.sapa_rules_status='pending' and new.sapa_rules_status='pending'
    and old.sapa_review_key=new.sapa_review_key and
    (lower(btrim(old.organiser_email)),old.event_name) is distinct from
    (lower(btrim(new.organiser_email)),new.event_name))
  execute function private.refresh_sapa_host_offer();

-- Explicit submission from either event builder also covers an existing
-- pending event when SAPA chooses to send its first invitation.
create trigger queue_sapa_host_email after insert or update of sapa_rules_status on public.calendar
  for each row when (new.sapa_rules_status='pending' and new.cancelled_at is null
    and new.event_status is distinct from 'cancelled')
  execute function private.queue_sapa_host_email();

-- Claim in small batches. A retry uses the same provider key and identical
-- payload. Hold changed recipients, corrections and ambiguous deliveries.
create function public.sapa_host_email_jobs(p_action text,p_data jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  job private.sapa_host_emails;
  batch jsonb:='[]';
  details jsonb;
  payload bytea;
begin
  if auth.jwt()->>'role' is distinct from 'service_role' then
    raise exception 'Worker access required' using errcode='42501';
  end if;
  if p_action='claim' then
    for job in select * from private.sapa_host_emails
      where state in ('pending','leased') and available_at<=clock_timestamp()
      order by available_at,id limit 10 for update skip locked
    loop
      select private.sapa_host_email_details(c) into details
        from public.calendar c where c.id=job.event_id and c.sapa_review_key=job.id;
      if details is null or job.attempts>=8
          or job.recipient_hash<>sha256(convert_to(details->>'email','UTF8'))
          or job.first_attempt_at<clock_timestamp()-interval '23 hours' then
        update private.sapa_host_emails set state='held',lease=null where id=job.id;
        continue;
      end if;
      update private.sapa_host_emails set state='leased',lease=gen_random_uuid(),
        first_attempt_at=coalesce(first_attempt_at,clock_timestamp()),
        attempts=attempts+1,available_at=clock_timestamp()+interval '5 minutes'
        where id=job.id returning * into job;
      batch:=batch||jsonb_build_array(jsonb_build_object('id',job.id,'lease',job.lease,'details',details));
    end loop;
    return batch;
  end if;
  select * into job from private.sapa_host_emails
    where id=(p_data->>'id')::uuid and lease=(p_data->>'lease')::uuid
      and state='leased' and available_at>clock_timestamp() for update;
  if not found then return null; end if;
  if p_action='prepare' then
    select private.sapa_host_email_details(c) into details
      from public.calendar c where c.id=job.event_id and c.sapa_review_key=job.id;
    payload:=sha256(convert_to(p_data->>'payload','UTF8'));
    if payload is null or (job.payload_hash is not null and job.payload_hash<>payload)
      or details is null or job.recipient_hash<>sha256(convert_to(details->>'email','UTF8'))
      or details->>'email' is distinct from p_data->>'email'
      or details->'summary' is distinct from p_data->'summary' then
      update private.sapa_host_emails set state='held',lease=null where id=job.id;
      return null;
    end if;
    update private.sapa_host_emails set payload_hash=payload where id=job.id;
  elsif p_action='sent' and job.payload_hash is not null and nullif(p_data->>'providerId','') is not null then
    update private.sapa_host_emails set state='sent',lease=null,sent_at=clock_timestamp(),
      provider_id=left(p_data->>'providerId',160) where id=job.id;
  elsif p_action='retry' then
    update private.sapa_host_emails set state='pending',lease=null,
      available_at=clock_timestamp()+make_interval(secs=>least(3600,30*(1<<job.attempts))) where id=job.id;
  else
    raise exception 'Invalid delivery action' using errcode='22023';
  end if;
  return 'true'::jsonb;
end $$;

-- Follow the licence scheduler convention. No contact details or credentials
-- are stored in the cron command. No HTTP request runs inside the event save.
create function private.dispatch_sapa_host_emails() returns bigint
language plpgsql security definer set search_path='' as $$
declare
  endpoint text;
  credential text;
begin
  if not exists(select from private.sapa_host_emails
    where state in ('pending','leased') and available_at<=clock_timestamp()) then return null; end if;
  select decrypted_secret into endpoint from vault.decrypted_secrets where name='push_worker_url' limit 1;
  select decrypted_secret into credential from vault.decrypted_secrets where name='push_worker_secret' limit 1;
  if coalesce(endpoint,'') !~ '^https://[^/]+/functions/v1/deliver-push$' or nullif(credential,'') is null then
    return null;
  end if;
  return net.http_post(url:=regexp_replace(endpoint,'/deliver-push$','/deliver-sapa-host-agreements'),
    headers:=jsonb_build_object('Authorization','Bearer '||credential,'Content-Type','application/json'),
    body:='{}'::jsonb,timeout_milliseconds:=120000);
end $$;
revoke all on function private.sapa_host_email_details(public.calendar),
  private.queue_sapa_host_email(),private.dispatch_sapa_host_emails(),
  public.sapa_host_email_jobs(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.sapa_host_email_jobs(text,jsonb) to service_role;

do $scheduler$
begin
  if exists(select from pg_extension where extname='pg_cron')
    and exists(select from pg_extension where extname='pg_net')
    and to_regclass('vault.decrypted_secrets') is not null then
    perform cron.schedule('sapa-host-email-delivery','* * * * *','select private.dispatch_sapa_host_emails()');
  end if;
end $scheduler$;
notify pgrst,'reload schema';
