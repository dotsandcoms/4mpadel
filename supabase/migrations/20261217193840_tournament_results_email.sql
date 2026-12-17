-- One automatic notification per participant and confirmed finish. No backfill.
-- The app already understands tournament_finished and its quiet hours/preferences.
-- Preserve the original division trigger for competitions outside Finish tournament.
do $move_push$
declare
  body text;
begin
  select pg_get_functiondef(p.oid) into body from pg_proc p
    where p.oid='public.notify_tournament_finalisation()'::regprocedure
      and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='5bc44b7a0a501261d0a1934ee59b2e6a';
  if body is null or strpos(body,'IF TG_OP=')=0 then
    raise exception 'Unexpected division notification predecessor';
  end if;
  execute replace(body,'IF TG_OP=', $guard$IF EXISTS (
    SELECT FROM public.calendar c WHERE c.id=NEW.event_id AND private.tm_finish_public_tournament(c)
  ) OR private.tm_tournament_finished_at(NEW.event_id) IS NOT NULL THEN RETURN NEW; END IF;
  IF TG_OP=$guard$);
end $move_push$;

create table private.tournament_result_emails (
  id uuid primary key default gen_random_uuid(),
  event_id bigint not null references private.tournament_finishes(event_id) on delete cascade,
  player_id bigint not null references public.players(id) on delete cascade,
  recipient_hash bytea not null,
  state text not null default 'pending' check(state in ('pending','leased','sent','held')),
  available_at timestamptz not null default now(),
  attempts integer not null default 0,
  lease uuid,
  payload_hash bytea,
  provider_id text,
  sent_at timestamptz,
  unique(event_id,player_id)
);
alter table private.tournament_result_emails enable row level security;
revoke all on private.tournament_result_emails from public,anon,authenticated,service_role;
create index tournament_result_emails_due on private.tournament_result_emails(available_at)
  where state in ('pending','leased');

-- Use only players in the actual main draws, including both partners. Reuse
-- the existing verified, unambiguous account lookup. No contact data from
-- the browser, display names, or the public draw is trusted for delivery.
create function private.tournament_result_recipients(p_event bigint,p_player bigint default null)
returns table(player_id bigint, name text, email text, recipient_hash bytea)
language sql stable set search_path='' as $$
  with draws as materialized (
    select d.id,d.division_id,d.format,d.scoring_rules from public.draws d
    join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
    where d.event_id=p_event and d.status='completed' and d.draw_kind='main'
      and v.is_active and v.cancelled_at is null
  ), roster as (
    select d.division_id,side.id
    from draws d join public.draw_entries e on e.draw_id=d.id and e.status='active'
    cross join lateral (values(e.player_one_id),(e.player_two_id)) side(id)
    where d.format<>'americano'
    union
    select d.division_id,p.id from draws d
    cross join lateral jsonb_array_elements(private.draw_rules_with_saved_roster(d.id,d.scoring_rules)#>'{americano,players}') person
    join public.players p on lower(btrim(p.email))=lower(btrim(person->>'email'))
    where d.format='americano'
  ), participants as materialized (
    select distinct p.id,p.name from roster a join public.players p on p.id=a.id and (p_player is null or p.id=p_player)
    join public.event_registrations r on r.event_id=p_event and r.division_id=a.division_id
      and lower(btrim(p.email)) in (lower(btrim(r.email)),lower(btrim(r.partner_email)))
      and lower(btrim(coalesce(r.status,''))) not in ('withdrawn','cancelled','canceled')
  ), verified as materialized (
    select p.*,private.annual_license_email_recipient(p.id) contact from participants p
  )
  select p.id,p.name,p.contact->>'email',sha256(convert_to(p.contact::text,'UTF8'))
    from verified p where p.contact is not null
$$;

create function private.queue_tournament_results() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  event public.calendar;
  recipient record;
begin
  select * into strict event from public.calendar where id=new.event_id;
  if not private.tm_finish_public_tournament(event) then return new; end if;
  for recipient in select * from private.tournament_result_recipients(new.event_id) loop
    insert into private.tournament_result_emails(event_id,player_id,recipient_hash)
      values(new.event_id,recipient.player_id,recipient.recipient_hash) on conflict do nothing;
    perform public.plan_tournament_push(new.event_id,recipient.email,'tournament-finished',new.event_id::text,
      'tournament_finished','Your tournament results are ready',
      'Thanks for playing in '||left(event.event_name,110)||'! Tap to see the final results.',
      '/events/'||new.event_id||'?tab=Results',jsonb_build_object('audience','participant'),
      new.finished_at,new.finished_at+interval '24 hours');
  end loop;
  return new;
end $$;
create trigger queue_tournament_results after insert on private.tournament_finishes
  for each row execute function private.queue_tournament_results();

-- Only public standings and published team names go into the common body.
-- A knockout uses the main final. Separate pools never create a false champion.
create function private.tournament_result_summary(p_event bigint) returns jsonb
language sql stable set search_path='' as $$
  with draws as materialized (
    select d.id,d.format,d.scoring_rules,v.name,v.sort_order,
      v.ranking_tier_id is not null and v.ranking_category is not null ranked
    from public.draws d join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
    where d.event_id=p_event and v.is_active and v.cancelled_at is null
      and d.draw_kind='main' and d.status='completed'
  ), places as (
    select d.id,s.position place,s.entry_id,s.won,s.played,
      case when (select count(*) from public.draw_groups x where x.draw_id=d.id)>1 then g.name end pool
    from draws d join public.draw_standings s on s.draw_id=d.id
    join public.draw_groups g on g.id=s.group_id and g.draw_id=d.id
    where d.format='group_only' and not s.requires_manual_resolution and s.position between 1 and 4
    union all
    select d.id,side.place,side.id,null,null,null from draws d join public.draw_matches m on m.draw_id=d.id
    cross join lateral (values(1,m.winner_entry_id),(2,m.loser_entry_id)) side(place,id)
    where d.format in ('knockout','group_knockout') and m.stage='knockout'
      and m.round_number=(select max(x.round_number) from public.draw_matches x where x.draw_id=d.id and x.stage='knockout')
      and m.status in ('completed','walkover','retired') and m.winner_entry_id is not null
  ), tables as (
    select d.*, (select jsonb_agg(jsonb_build_object('place',s.place,'group',s.pool,'won',s.won,'played',s.played,
        'name',coalesce(nullif(concat_ws(' & ',nullif(e.player_one_name,''),nullif(e.player_two_name,'')),''),e.team_name))
        order by s.pool,s.place,e.id)
      from places s join public.draw_entries e on e.id=s.entry_id and e.draw_id=s.id where s.id=d.id) standings
    from draws d
  )
  select jsonb_build_object('event',c.event_name,'venue',c.venue,'slug',c.slug,'date',coalesce(c.end_date,c.start_date),
    'matches',(select count(*) from public.draw_matches m join public.draws d on d.id=m.draw_id
      where d.event_id=c.id and d.status='completed' and m.status in ('completed','retired')
        and (m.americano_fixture_key is not null or (m.entry_one_id is not null and m.entry_two_id is not null))),
    'divisions',(select jsonb_agg(jsonb_build_object('name',t.name,'ranked',t.ranked,'rows',coalesce(t.standings,'[]'),
      'rotation',case when t.format='americano' then t.scoring_rules->'americano' end) order by t.sort_order,t.id) from tables t))
  from public.calendar c where c.id=p_event and private.tm_finish_public_tournament(c)
    and private.tm_tournament_finished_at(p_event) is not null and exists(select from draws)
    and not exists(select from jsonb_array_elements(private.tm_tournament_finish_review(c,null)->'divisions') r
      where r->'finalised' is distinct from 'true'::jsonb)
$$;

-- Claim in small batches. A retry uses the same provider key and identical
-- payload. Hold changed recipients, corrections and ambiguous deliveries.
create function public.tournament_result_email_jobs(p_action text,p_data jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  job private.tournament_result_emails;
  batch jsonb:='[]';
  details jsonb;
  payload bytea;
begin
  if auth.jwt()->>'role' is distinct from 'service_role' then
    raise exception 'Worker access required' using errcode='42501';
  end if;
  if p_action='claim' then
    for job in select * from private.tournament_result_emails
      where state in ('pending','leased') and available_at<=clock_timestamp()
      order by available_at,id limit 10 for update skip locked
    loop
      select jsonb_build_object('name',p.name,'email',p.email,'summary',s.summary)
        into details from private.tournament_result_recipients(job.event_id,job.player_id) p
        cross join lateral (select private.tournament_result_summary(job.event_id) summary) s
        where p.recipient_hash=job.recipient_hash and s.summary is not null;
      if details is null or job.attempts>=8
          or private.tm_tournament_finished_at(job.event_id)<clock_timestamp()-interval '23 hours' then
        update private.tournament_result_emails set state='held',lease=null where id=job.id;
        continue;
      end if;
      update private.tournament_result_emails set state='leased',lease=gen_random_uuid(),
        attempts=attempts+1,available_at=clock_timestamp()+interval '5 minutes'
        where id=job.id returning * into job;
      batch:=batch||jsonb_build_array(jsonb_build_object('id',job.id,'lease',job.lease,'details',details));
    end loop;
    return batch;
  end if;
  select * into job from private.tournament_result_emails
    where id=(p_data->>'id')::uuid and lease=(p_data->>'lease')::uuid
      and state='leased' and available_at>clock_timestamp() for update;
  if not found then return null; end if;
  if p_action='prepare' then
    payload:=sha256(convert_to(p_data->>'payload','UTF8'));
    if payload is null or (job.payload_hash is not null and job.payload_hash<>payload)
      or not exists(select from private.tournament_result_recipients(job.event_id,job.player_id) p
        where p.recipient_hash=job.recipient_hash and p.email=p_data->>'email')
      or private.tournament_result_summary(job.event_id) is distinct from p_data->'summary' then
      update private.tournament_result_emails set state='held',lease=null where id=job.id;
      return null;
    end if;
    update private.tournament_result_emails set payload_hash=payload where id=job.id;
  elsif p_action='sent' and job.payload_hash is not null and nullif(p_data->>'providerId','') is not null then
    update private.tournament_result_emails set state='sent',lease=null,sent_at=clock_timestamp(),
      provider_id=left(p_data->>'providerId',160) where id=job.id;
  elsif p_action='retry' then
    update private.tournament_result_emails set state='pending',lease=null,
      available_at=clock_timestamp()+make_interval(secs=>least(3600,30*(1<<job.attempts))) where id=job.id;
  else
    raise exception 'Invalid delivery action' using errcode='22023';
  end if;
  return 'true'::jsonb;
end $$;

-- Follow the licence scheduler convention. No player details or credentials
-- are stored in the cron command. No HTTP request runs inside the finish.
create function private.dispatch_tournament_result_emails() returns bigint
language plpgsql security definer set search_path='' as $$
declare
  endpoint text;
  credential text;
begin
  if not exists(select from private.tournament_result_emails
    where state in ('pending','leased') and available_at<=clock_timestamp()) then return null; end if;
  select decrypted_secret into endpoint from vault.decrypted_secrets where name='push_worker_url' limit 1;
  select decrypted_secret into credential from vault.decrypted_secrets where name='push_worker_secret' limit 1;
  if coalesce(endpoint,'') !~ '^https://[^/]+/functions/v1/deliver-push$' or nullif(credential,'') is null then
    return null;
  end if;
  return net.http_post(url:=regexp_replace(endpoint,'/deliver-push$','/deliver-tournament-results'),
    headers:=jsonb_build_object('Authorization','Bearer '||credential,'Content-Type','application/json'),
    body:='{}'::jsonb,timeout_milliseconds:=120000);
end $$;
revoke all on function private.tournament_result_recipients(bigint,bigint),private.queue_tournament_results(),
  private.tournament_result_summary(bigint),private.dispatch_tournament_result_emails(),
  public.tournament_result_email_jobs(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.tournament_result_email_jobs(text,jsonb) to service_role;

do $scheduler$
begin
  if exists(select from pg_extension where extname='pg_cron')
    and exists(select from pg_extension where extname='pg_net')
    and to_regclass('vault.decrypted_secrets') is not null then
    perform cron.schedule('tournament-results-email-delivery','* * * * *','select private.dispatch_tournament_result_emails()');
  end if;
end $scheduler$;
notify pgrst,'reload schema';
