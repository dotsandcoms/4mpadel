create table live_scores.auto_devices (
  installation_id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null references auth.sessions(id) on delete cascade,
  token text not null unique check (length(token) between 20 and 1024 and token ~ '^[0-9a-f]+$'),
  uses_input_push_token boolean not null
);
create table live_scores.auto_seen (
  installation_id uuid not null,
  match_id integer not null check (match_id > 0),
  remote_pin_id uuid,
  seen_at timestamptz not null default now(),
  primary key (installation_id, match_id)
);
alter table live_scores.auto_devices enable row level security;
alter table live_scores.auto_seen enable row level security;
revoke all on live_scores.auto_devices, live_scores.auto_seen from public, anon, authenticated, service_role;
create index live_score_auto_devices_owner on live_scores.auto_devices(owner_id);
create index live_score_auto_devices_session on live_scores.auto_devices(session_id);
create index live_score_auto_seen_expiry on live_scores.auto_seen(seen_at);

create function public.pro_live_score_auto_admin(p_action text, p_data jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  pin uuid := (p_data->>'pin')::uuid;
  owner uuid := (p_data->>'owner')::uuid;
  installation uuid := (p_data->>'installation')::uuid;
  session uuid := (p_data->>'session')::uuid;
  match_id_value integer := (p_data->>'match')::integer;
  stop_hash_value text := p_data->>'stopHash';
  start_token text := p_data->>'startToken';
  saved live_scores.pins;
  result jsonb;
begin
  case p_action
    when 'enable' then
      if not exists (select 1 from auth.sessions s where s.id=session and s.user_id=owner) then
        return 'false';
      end if;
      -- ActivityKit can retain the token when someone switches accounts on this device.
      perform pg_advisory_xact_lock(hashtextextended(start_token, 0));
      delete from live_scores.auto_devices d where d.token=start_token and d.installation_id<>installation;
      insert into live_scores.auto_devices as d (installation_id, owner_id, session_id, token, uses_input_push_token)
      values (installation, owner, session, start_token, (p_data->>'inputPushToken')::boolean)
      on conflict (installation_id) do update set session_id=excluded.session_id, token=excluded.token,
        uses_input_push_token=excluded.uses_input_push_token where d.owner_id=excluded.owner_id;
      return to_jsonb(found);
    when 'disable' then
      delete from live_scores.auto_devices d where d.installation_id=installation and d.owner_id=owner;
      delete from live_scores.pins p where p.installation_id=installation and p.owner_id=owner
        and exists (select 1 from live_scores.auto_seen s where s.installation_id=installation
          and s.match_id=p.match_id and s.remote_pin_id=p.id);
      return 'true';
    when 'needed' then
      if match_id_value is null then
        delete from live_scores.auto_seen where seen_at<now()-interval '14 days';
      end if;
      return to_jsonb(exists (
        select 1 from live_scores.auto_devices d
        where exists (select 1 from public.pro_player_follows f where f.user_id=d.owner_id and (
          match_id_value is null or (f.category=p_data->>'category' and f.player_id in (
            select value::bigint from jsonb_array_elements_text(p_data->'players')
          ))
        ))
          and not exists (select 1 from live_scores.auto_seen s where s.installation_id=d.installation_id and s.match_id=match_id_value)
          and not exists (select 1 from live_scores.pins p where p.installation_id=d.installation_id and p.expires_at>now())
      ));
    when 'manual' then
      if public.pro_live_score_admin('start', p_data) <> 'true'::jsonb then return 'false'; end if;
      insert into live_scores.auto_seen (installation_id, match_id)
      values (installation, match_id_value) on conflict do nothing;
      return 'true';
    when 'opened' then
      delete from live_scores.pins p where p.installation_id=installation and p.expires_at<=now();
      insert into live_scores.pins (id, owner_id, installation_id, match_id, platform, stop_hash, teams)
      select pin, owner, installation, match_id_value, p_data->>'platform', stop_hash_value, p_data->'teams'
      where not exists (
        select 1 from live_scores.auto_seen s where s.installation_id=installation and s.match_id=match_id_value
      )
      on conflict (installation_id) do nothing;
      if not found then return 'false'; end if;
      insert into live_scores.auto_seen (installation_id, match_id)
      values (installation, match_id_value) on conflict do nothing;
      if not found then
        delete from live_scores.pins p where p.id=pin;
        return 'false';
      end if;
      return 'true';
    when 'reserve' then
      -- The same unique installation slot also protects manual and foreground pins.
      with eligible as materialized (
        select d.*, gen_random_uuid() as pin_id,
          replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') as stop_key
        from live_scores.auto_devices d
        where exists (select 1 from public.pro_player_follows f where f.user_id=d.owner_id
          and f.category=p_data->>'category' and f.player_id in (
            select value::bigint from jsonb_array_elements_text(p_data->'players')
          ))
          and not exists (select 1 from live_scores.pins p where p.installation_id=d.installation_id and p.expires_at>now())
          and not exists (select 1 from live_scores.auto_seen s where s.installation_id=d.installation_id and s.match_id=match_id_value)
        order by d.installation_id limit 40 for update of d skip locked
      ), reserved as (
        insert into live_scores.pins (id, owner_id, installation_id, match_id, platform, stop_hash, teams, expires_at)
        select e.pin_id, e.owner_id, e.installation_id, match_id_value, 'ios',
          encode(sha256(convert_to(e.stop_key, 'UTF8')), 'hex'), p_data->'teams', now()+interval '3 minutes'
        from eligible e
        on conflict (installation_id) do update set id=excluded.id, owner_id=excluded.owner_id,
          match_id=excluded.match_id, platform=excluded.platform, stop_hash=excluded.stop_hash, teams=excluded.teams,
          expires_at=excluded.expires_at, token=null, next_attempt_at=now(), lease=null, last_score=null, last_sent_at=null
        where pins.expires_at<=now()
        returning id, installation_id
      ), seen as (
        insert into live_scores.auto_seen (installation_id, match_id, remote_pin_id)
        select r.installation_id, match_id_value, r.id from reserved r on conflict do nothing
        returning installation_id
      )
      select coalesce(jsonb_agg(jsonb_build_object(
        'pin', r.id, 'installation', r.installation_id, 'startToken', e.token,
        'inputPushToken', e.uses_input_push_token, 'stopKey', e.stop_key
      )), '[]'::jsonb) into result
      from reserved r join eligible e on e.pin_id=r.id join seen s on s.installation_id=r.installation_id;
      return result;
    when 'current' then
      return to_jsonb(exists (
        select 1 from live_scores.pins p join live_scores.auto_devices d
          on d.installation_id=p.installation_id and d.owner_id=p.owner_id
        where p.id=pin and p.expires_at>now() and d.token=start_token
          and exists (select 1 from public.pro_player_follows f where f.user_id=d.owner_id
            and f.category=p_data->>'category' and f.player_id in (
              select value::bigint from jsonb_array_elements_text(p_data->'players')
            ))
      ));
    when 'failed' then
      -- Clear the slot, but don't send another start to this device for this match after an ambiguous delivery failure.
      delete from live_scores.pins p where p.id=pin and p.token is null returning p.* into saved;
      if found and (p_data->>'invalid')::boolean then
        delete from live_scores.auto_devices d where d.installation_id=saved.installation_id and d.token=start_token;
      end if;
      -- A device can retry a definite APNs rejection with a refreshed token.
      if saved.id is not null and (p_data->>'retryable')::boolean then
        delete from live_scores.auto_seen s where s.installation_id=saved.installation_id and s.match_id=saved.match_id;
      end if;
      return 'true';
    when 'remote_token' then
      update live_scores.pins p set token=p_data->>'token',
        expires_at=case when p.token is null then now()+interval '8 hours' else p.expires_at end,
        next_attempt_at=case when p.token is distinct from p_data->>'token' then now() else p.next_attempt_at end,
        lease=case when p.token is distinct from p_data->>'token' then null else p.lease end,
        last_score=case when p.token is distinct from p_data->>'token' then null else p.last_score end
      where p.id=pin and p.platform='ios' and p.stop_hash=stop_hash_value and p.expires_at>now()
        and exists (select 1 from live_scores.auto_devices d where d.installation_id=p.installation_id and d.owner_id=p.owner_id)
        and exists (select 1 from live_scores.auto_seen s where s.installation_id=p.installation_id and s.match_id=p.match_id and s.remote_pin_id=p.id);
      return to_jsonb(found);
    when 'revoke' then
      delete from live_scores.pins p where p.id=pin and p.stop_hash=stop_hash_value returning p.* into saved;
      if found then
        insert into live_scores.auto_seen (installation_id, match_id)
        values(saved.installation_id, saved.match_id) on conflict do nothing;
      end if;
      return 'true';
    else raise exception 'Invalid automatic live score operation';
  end case;
end;
$$;
revoke all on function public.pro_live_score_auto_admin(text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.pro_live_score_auto_admin(text,jsonb) to service_role;
