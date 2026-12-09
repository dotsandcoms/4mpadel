-- Preserve provenance after removing the active link used by existing clients.
create table private.event_competition_handovers (
  event_id bigint primary key check (event_id>0),
  provider_id text not null unique,
  original_rankedin_id text,
  original_rankedin_url text,
  event_name text not null,
  event_slug text,
  start_date date not null,
  handed_over_by uuid not null,
  handed_over_at timestamptz not null default clock_timestamp(),
  review_token text not null
);
alter table private.event_competition_handovers enable row level security;
revoke all on table private.event_competition_handovers from public,anon,authenticated,service_role;

create function private.event_handover_tournament_ids(p_id text,p_url text,p_league boolean)
returns setof text language sql immutable set search_path='' as $$
  -- Inspect both fields separately. A conflicting link can still reuse the
  -- exact tournament identity in either field.
  select distinct link.value->>'providerId' from (values
    (private.admin_migration_event_link(p_id,null,p_league,false)),
    (private.admin_migration_event_link(null,p_url,p_league,false))
  ) link(value) where link.value->>'eventType'='tournament' and link.value->>'providerId' is not null
$$;

create function private.event_handover_published_provider_classes(p_classes jsonb)
returns boolean language sql immutable set search_path='' as $$
  select exists(select from jsonb_array_elements(case when jsonb_typeof(p_classes)='array' then p_classes else '[]'::jsonb end) c
    where c->>'HasResults'='true' or ((c->>'IsPublished'='true' or c->>'ShowDraws'='true')
      and case when jsonb_typeof(c->'TournamentDraws')='array' then jsonb_array_length(c->'TournamentDraws')>0 else false end))
$$;

create function private.event_handover_has_provider_publication(p_event bigint,p_provider text)
returns boolean language sql stable set search_path='' as $$
  select exists(select from public.rankedin_results_cache c where c.event_id=p_event
    and (nullif(btrim(c.rankedin_id::text),'') is null or btrim(c.rankedin_id::text)=p_provider)
    and (c.has_draw is true or c.has_results is true or private.event_handover_published_provider_classes(c.classes)))
  or exists(select from public.rankedin_cache c
    where c.url='https://api.rankedin.com/v1/tournament/GetClassesAndDrawNamesAsync/?tournamentId='||p_provider
    and private.event_handover_published_provider_classes(c.payload))
  or exists(select from private.rankedin_history_records r where r.kind='event' and r.event_key='tournament:'||p_provider
    and r.record_key='published-tournament:'||p_provider and r.data->'providerId'=to_jsonb(p_provider)
    and private.event_handover_published_provider_classes(r.data->'classes'))
$$;

create function private.require_event_competition_handover_admin()
returns uuid language plpgsql stable set search_path='' as $$
declare actor uuid:=auth.uid();
begin
  if actor is null or private.permission_actor_active() is distinct from true
    or public.is_super_admin(auth.email()) is distinct from true then
    raise exception 'A current platform administrator session is required.' using errcode='42501';
  end if;
  return actor;
end $$;

create function private.event_competition_handover_receipt(p_receipt private.event_competition_handovers)
returns jsonb language sql stable strict set search_path='' as $$
  select jsonb_build_object('eventId',p_receipt.event_id::text,'eventName',p_receipt.event_name,
    'startDate',to_char(p_receipt.start_date,'YYYY-MM-DD'),'state','complete','providerId',p_receipt.provider_id,
    'reason',null,'reviewToken',null,
    'handedOverAt',to_char(p_receipt.handed_over_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
$$;

create function private.event_competition_handover_review(p_event bigint,p_actor uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  c public.calendar;
  receipt private.event_competition_handovers;
  source jsonb;
  provider text;
  blocker text;
  state text;
  token text;
begin
  select * into receipt from private.event_competition_handovers h where h.event_id=p_event;
  if found then return private.event_competition_handover_receipt(receipt); end if;
  select * into c from public.calendar row where row.id=p_event;
  source:=private.admin_migration_event_link(c.rankedin_id::text,c.rankedin_url,c.is_league,c.is_quick_event);
  provider:=source->>'providerId';

  if c.id is null then blocker:='This Calendar event is unavailable.';
  elsif c.is_manual is distinct from true then blocker:='This event uses external registration.';
  elsif c.is_league is true or c.is_weekly is true or c.is_quick_event is true then
    blocker:='Only a fixed-pair 4M tournament can be handed over here.';
  elsif lower(coalesce(c.event_status,'')) in ('cancelled','canceled','finished','completed','archived','live','in_progress')
    or c.cancelled_at is not null or c.start_date is null
    or c.start_date not between (clock_timestamp() at time zone 'Africa/Johannesburg')::date+1 and date '9999-12-31' then
    blocker:='The event must start on a future South African date and remain open for preparation.';
  elsif source->'conflict' is distinct from 'false'::jsonb or source->>'eventType' is distinct from 'tournament' then
    blocker:='The saved RankedIn link is conflicting or could not be verified.';
  elsif provider is not null then
    if exists(select from private.event_competition_handovers h where h.provider_id=provider)
      or exists(select from public.calendar other where other.id<>p_event
        and (btrim(other.rankedin_id::text)=provider or other.rankedin_url ilike '%/tournament/'||provider||'%')
        and provider in (select private.event_handover_tournament_ids(other.rankedin_id::text,other.rankedin_url,
          other.is_league))) then
      blocker:='This RankedIn tournament is already linked to another Calendar event.';
    elsif not exists(select from public.tournament_divisions v where v.event_id=p_event
      and v.is_active is distinct from false and v.cancelled_at is null) then
      blocker:='Add an active tournament division in 4M before handing over.';
    elsif exists(select from public.tournament_divisions v where v.event_id=p_event and v.is_active is distinct from false
      and v.cancelled_at is null and (
        exists(select from public.draws d where d.division_id=v.id and d.event_id=p_event
          and d.format not in ('knockout','group_only','group_knockout') and d.status is distinct from 'archived')
        or exists(select from public.tournament_confirmations t where t.division_id=v.id and t.event_id=p_event
          and t.configuration->>'format' not in ('knockout','group_only','group_knockout'))
        or exists(select from public.draw_player_reviews r where r.division_id=v.id and r.event_id=p_event
          and r.state#>>'{workflow,format}' not in ('knockout','group_only','group_knockout')))) then
      blocker:='A division uses a format that is outside this fixed-pair handover.';
    elsif private.event_handover_has_provider_publication(p_event,provider) then
      blocker:='A published RankedIn draw or result is already recorded. Keep its original source.';
    end if;
  end if;
  if blocker is not null then state:='blocked';
  elsif provider is null then state:='unlinked';
  else
    state:='ready';
    token:=encode(sha256(convert_to(jsonb_build_array('event-competition-handover',p_actor,to_jsonb(c),provider)::text,'UTF8')),'hex');
  end if;
  return jsonb_build_object('eventId',p_event::text,'eventName',coalesce(nullif(btrim(c.event_name),''),'Event #'||p_event::text),
    'startDate',case when c.start_date between date '0001-01-01' and date '9999-12-31' then to_char(c.start_date,'YYYY-MM-DD') end,
    'state',state,'providerId',provider,'reason',blocker,'reviewToken',token,'handedOverAt',null);
end $$;

create function public.review_admin_event_competition_handover(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_event_competition_handover_admin();
begin
  if p_event is null or p_event<1 then raise exception 'Choose an exact Calendar event.' using errcode='22023'; end if;
  return private.event_competition_handover_review(p_event,actor);
end $$;

create function public.confirm_admin_event_competition_handover(p_event bigint,p_review_token text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.require_event_competition_handover_admin();
  c public.calendar;
  current_review jsonb;
  receipt private.event_competition_handovers;
  provider text;
begin
  if p_event is null or p_event<1 or p_review_token is null or p_review_token !~ '^[a-f0-9]{64}$' then
    raise exception 'Review this Calendar handover before confirming it.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
  -- Stabilise local publication evidence. The class cache trigger writes the
  -- results cache, so take these locks in the same order, before Calendar.
  lock table public.rankedin_cache,public.rankedin_results_cache,private.rankedin_history_records in share mode;
  select * into c from public.calendar row where row.id=p_event for update;
  select * into receipt from private.event_competition_handovers h where h.event_id=p_event;
  if found and receipt.review_token=p_review_token and receipt.handed_over_by=actor then
    return private.event_competition_handover_receipt(receipt);
  end if;
  provider:=private.admin_migration_event_link(c.rankedin_id::text,c.rankedin_url,c.is_league,c.is_quick_event)->>'providerId';
  if provider is not null then
    perform pg_advisory_xact_lock(hashtextextended('competition-handover:rankedin:'||provider,0));
  end if;
  current_review:=private.event_competition_handover_review(p_event,actor);
  if current_review->>'state' is distinct from 'ready' or current_review->>'reviewToken' is distinct from p_review_token then
    raise exception 'The event or its RankedIn evidence changed. Review the handover again.' using errcode='40001';
  end if;

  insert into private.event_competition_handovers(event_id,provider_id,original_rankedin_id,original_rankedin_url,
    event_name,event_slug,start_date,handed_over_by,review_token)
  values(p_event,provider,c.rankedin_id::text,c.rankedin_url,current_review->>'eventName',c.slug,c.start_date,actor,p_review_token)
  returning * into receipt;
  update public.calendar set rankedin_id=null,rankedin_url=null where id=p_event;
  return private.event_competition_handover_receipt(receipt);
end $$;

create function private.guard_event_competition_handover()
returns trigger language plpgsql security definer set search_path='' as $$
declare provider text;
begin
  if tg_op='UPDATE' and row(new.id,new.rankedin_id,new.rankedin_url,new.is_manual,new.is_league,new.is_quick_event,new.is_weekly)
    is not distinct from row(old.id,old.rankedin_id,old.rankedin_url,old.is_manual,old.is_league,old.is_quick_event,old.is_weekly) then
    return new;
  end if;
  if exists(select from private.event_competition_handovers h where h.event_id=new.id
    or (tg_op='UPDATE' and h.event_id=old.id)) then
    if nullif(btrim(new.rankedin_id::text),'') is not null or nullif(btrim(new.rankedin_url),'') is not null
      or new.is_manual is distinct from true or new.is_league is true or new.is_quick_event is true or new.is_weekly is true
      or (tg_op='UPDATE' and new.id is distinct from old.id)
      or (tg_op='INSERT' and not exists(select from public.calendar c where c.id=new.id)) then
      raise exception 'This tournament is run in 4M. Its original RankedIn link is kept in history.' using errcode='23514';
    end if;
    -- Older event forms may submit empty link fields in a wider metadata save.
    new.rankedin_id:=null;
    new.rankedin_url:=null;
    return new;
  end if;
  for provider in select id from private.event_handover_tournament_ids(new.rankedin_id::text,new.rankedin_url,
    new.is_league) id order by id::bigint loop
    perform pg_advisory_xact_lock(hashtextextended('competition-handover:rankedin:'||provider,0));
    if exists(select from private.event_competition_handovers h where h.provider_id=provider) then
      raise exception 'This RankedIn tournament has already moved to 4M.' using errcode='23514';
    end if;
  end loop;
  return new;
end $$;

create trigger guard_event_competition_handover before insert or update of id,rankedin_id,rankedin_url,is_manual,is_league,is_quick_event,is_weekly
on public.calendar for each row execute function private.guard_event_competition_handover();

create function public.get_public_event_competition_handover(p_provider_id text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  if p_provider_id is null or p_provider_id !~ '^[1-9][0-9]{0,18}$'
    or (char_length(p_provider_id)=19 and p_provider_id collate "C">'9223372036854775807') then
    raise exception 'Choose an exact RankedIn tournament ID.' using errcode='22023';
  end if;
  select case when c.id is null then '{"status":"unavailable"}'::jsonb
    else jsonb_build_object('status','moved','eventId',c.id::text,'slug',nullif(btrim(c.slug),'')) end into result
  from private.event_competition_handovers h left join public.calendar c on c.id=h.event_id
    and c.is_manual is true and c.is_visible is distinct from false
    and lower(coalesce(c.event_status,'')) not in ('cancelled','canceled','archived')
    and c.cancelled_at is null and coalesce(c.registration_access,'public')='public'
    and coalesce(c.sanction_status,'approved')='approved'
  where h.provider_id=p_provider_id;
  return result;
end $$;

-- A released handover takes precedence for old cached-results clients too.
-- Keep archive and worker access intact, while hiding the provider cache through
-- the public API for this exact Calendar record.
create function private.event_handover_allows_provider_cache(p_event bigint)
returns boolean language sql stable security definer set search_path='' as $$
  select not exists(select from private.event_competition_handovers h where h.event_id=p_event)
$$;

create policy event_handover_public_provider_cache on public.rankedin_results_cache as restrictive
for select to anon,authenticated using (private.event_handover_allows_provider_cache(event_id));

revoke all on function private.event_handover_tournament_ids(text,text,boolean),
  private.event_handover_published_provider_classes(jsonb),private.event_handover_has_provider_publication(bigint,text),
  private.require_event_competition_handover_admin(),private.event_competition_handover_receipt(private.event_competition_handovers),
  private.event_competition_handover_review(bigint,uuid),private.guard_event_competition_handover(),
  private.event_handover_allows_provider_cache(bigint),public.review_admin_event_competition_handover(bigint),
  public.confirm_admin_event_competition_handover(bigint,text),public.get_public_event_competition_handover(text)
  from public,anon,authenticated,service_role;
-- Grant confirmation only after the live provider clearance is installed.
grant execute on function public.review_admin_event_competition_handover(bigint) to authenticated;
grant execute on function public.get_public_event_competition_handover(text) to anon,authenticated,service_role;
grant execute on function private.event_handover_allows_provider_cache(bigint) to anon,authenticated;
notify pgrst,'reload schema';
