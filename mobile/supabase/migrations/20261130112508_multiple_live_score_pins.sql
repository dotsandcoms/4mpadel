-- Older clients still use the one-pin actions. New clients explicitly request
-- per-match pins and opt in to multiple automatic Live Activities per device.
alter table live_scores.pins
  drop constraint pins_installation_id_key,
  add constraint pins_installation_match_key unique(installation_id,match_id);

alter table live_scores.auto_devices add column multiple_pins boolean not null default false;

create function live_scores.can_start_pin(p_installation uuid, p_owner uuid, p_match integer, p_multiple boolean)
returns boolean language sql stable set search_path='' as $$
  select not exists (
    select 1 from live_scores.pins p
    where p.installation_id=p_installation and p.expires_at>now()
      and (p.owner_id<>p_owner or not p_multiple or p.match_id=p_match)
  )
$$;
revoke all on function live_scores.can_start_pin(uuid,uuid,integer,boolean) from public,anon,authenticated,service_role;

create or replace function public.pro_live_score_admin(p_action text, p_data jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  pin uuid := (p_data->>'pin')::uuid;
  owner uuid := (p_data->>'owner')::uuid;
  installation uuid := (p_data->>'installation')::uuid;
  claim uuid := (p_data->>'lease')::uuid;
  affected integer;
  result jsonb;
begin
  case p_action
    when 'start', 'start_multi' then
      perform pg_advisory_xact_lock(hashtextextended(installation::text, 87123));
      if exists(select 1 from live_scores.pins p where p.installation_id=installation and p.owner_id<>owner) then
        return 'false';
      end if;
      if p_action='start' then
        delete from live_scores.pins p where p.installation_id=installation and p.match_id<>(p_data->>'match')::integer;
      end if;
      insert into live_scores.pins(id, owner_id, installation_id, match_id, platform, stop_hash, teams)
      values(pin, owner, installation, (p_data->>'match')::integer, p_data->>'platform', p_data->>'stopHash', p_data->'teams')
      on conflict (installation_id,match_id) do update
        set id=excluded.id, platform=excluded.platform, stop_hash=excluded.stop_hash, teams=excluded.teams,
          token=null, expires_at=excluded.expires_at, next_attempt_at=excluded.next_attempt_at,
          lease=null, last_score=null, last_sent_at=null
        where pins.owner_id=excluded.owner_id and pins.id is distinct from excluded.id
          and (p_action='start' or pins.expires_at<=now());
      -- A repeat of the same start resumes token registration without resetting delivery state.
      return to_jsonb(exists(select 1 from live_scores.pins p where p.id=pin and p.owner_id=owner and p.installation_id=installation));
    when 'token' then
      update live_scores.pins p set token=p_data->>'token',
        next_attempt_at=case when p.token is distinct from p_data->>'token' then now() else p.next_attempt_at end,
        lease=case when p.token is distinct from p_data->>'token' then null else p.lease end,
        last_score=case when p.token is distinct from p_data->>'token' then null else p.last_score end
      where p.id=pin and p.owner_id=owner and p.installation_id=installation and p.expires_at>now();
    when 'stop' then
      delete from live_scores.pins p where p.id=pin and p.owner_id=owner and p.installation_id=installation;
    when 'revoke' then
      delete from live_scores.pins p where p.id=pin and p.stop_hash=p_data->>'stopHash';
    when 'claim' then
      delete from live_scores.pins where expires_at<=now();
      with due as (
        select p.id from live_scores.pins p
        where p.token is not null and p.next_attempt_at<=now()
        order by p.next_attempt_at, p.id limit 120 for update skip locked
      ), claimed as (
        update live_scores.pins p set next_attempt_at=now()+interval '55 seconds', lease=gen_random_uuid()
        from due where p.id=due.id returning p.*
      )
      select coalesce(jsonb_agg(jsonb_build_object(
        'pin',id,'match',match_id,'platform',platform,'token',token,'teams',teams,'lease',lease,
        'lastScore',last_score,'lastSentAt',last_sent_at
      )),'[]'::jsonb) into result from claimed;
      return result;
    when 'current' then
      return to_jsonb(exists(select 1 from live_scores.pins p where p.id=pin and p.lease=claim and p.expires_at>now()));
    when 'sent' then
      update live_scores.pins p set last_score=p_data->'score', last_sent_at=now(), lease=null
      where p.id=pin and p.lease=claim;
    when 'finish' then
      delete from live_scores.pins p where p.id=pin and p.lease=claim;
    else raise exception 'Invalid live score operation';
  end case;
  get diagnostics affected = row_count;
  return to_jsonb(affected > 0);
end;
$$;

create or replace function public.pro_live_score_auto_admin(p_action text, p_data jsonb default '{}'::jsonb)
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
  device live_scores.auto_devices;
  reservation uuid;
  stop_key text;
  result jsonb;
begin
  case p_action
    when 'enable', 'enable_multi' then
      if not exists (select 1 from auth.sessions s where s.id=session and s.user_id=owner) then
        return 'false';
      end if;
      -- ActivityKit can retain the token when someone switches accounts on this device.
      perform pg_advisory_xact_lock(hashtextextended(start_token, 0));
      delete from live_scores.auto_devices d where d.token=start_token and d.installation_id<>installation;
      insert into live_scores.auto_devices as d (installation_id, owner_id, session_id, token, uses_input_push_token, multiple_pins)
      values (installation, owner, session, start_token, (p_data->>'inputPushToken')::boolean, p_action='enable_multi')
      on conflict (installation_id) do update set session_id=excluded.session_id, token=excluded.token,
        uses_input_push_token=excluded.uses_input_push_token, multiple_pins=excluded.multiple_pins
        where d.owner_id=excluded.owner_id;
      return to_jsonb(found);
    when 'disable' then
      perform pg_advisory_xact_lock(hashtextextended(installation::text, 87123));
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
          and live_scores.can_start_pin(d.installation_id,d.owner_id,match_id_value,d.multiple_pins)
      ));
    when 'manual', 'manual_multi' then
      if public.pro_live_score_admin(case when p_action='manual_multi' then 'start_multi' else 'start' end, p_data)
          <> 'true'::jsonb then return 'false'; end if;
      insert into live_scores.auto_seen (installation_id, match_id)
      values (installation, match_id_value) on conflict do nothing;
      return 'true';
    when 'opened', 'opened_multi' then
      perform pg_advisory_xact_lock(hashtextextended(installation::text, 87123));
      if not live_scores.can_start_pin(installation,owner,match_id_value,p_action='opened_multi') then return 'false'; end if;
      delete from live_scores.pins p where p.installation_id=installation and p.expires_at<=now();
      insert into live_scores.pins (id, owner_id, installation_id, match_id, platform, stop_hash, teams)
      select pin, owner, installation, match_id_value, p_data->>'platform', stop_hash_value, p_data->'teams'
      where not exists (
        select 1 from live_scores.auto_seen s where s.installation_id=installation and s.match_id=match_id_value
      )
      on conflict (installation_id,match_id) do nothing;
      if not found then return 'false'; end if;
      insert into live_scores.auto_seen (installation_id, match_id)
      values (installation, match_id_value) on conflict do nothing;
      if not found then
        delete from live_scores.pins p where p.id=pin;
        return 'false';
      end if;
      return 'true';
    when 'reserve' then
      result := '[]'::jsonb;
      for device in
        select d.* from live_scores.auto_devices d
        where exists (
          select 1 from public.pro_player_follows f
          where f.user_id=d.owner_id and f.category=p_data->>'category'
            and f.player_id in (select value::bigint from jsonb_array_elements_text(p_data->'players'))
        )
          and live_scores.can_start_pin(d.installation_id,d.owner_id,match_id_value,d.multiple_pins)
          and not exists (select 1 from live_scores.auto_seen s where s.installation_id=d.installation_id and s.match_id=match_id_value)
        order by d.installation_id limit 40 for update of d skip locked
      loop
        continue when not pg_try_advisory_xact_lock(hashtextextended(device.installation_id::text, 87123));
        -- Recheck after locking. The candidate query may have started before a foreground pin committed.
        continue when not live_scores.can_start_pin(device.installation_id,device.owner_id,match_id_value,device.multiple_pins);
        continue when exists (select 1 from live_scores.auto_seen s
          where s.installation_id=device.installation_id and s.match_id=match_id_value);
        reservation := gen_random_uuid();
        stop_key := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
        delete from live_scores.pins p where p.installation_id=device.installation_id
          and p.match_id=match_id_value and p.expires_at<=now();
        insert into live_scores.pins (id, owner_id, installation_id, match_id, platform, stop_hash, teams, expires_at)
        values (reservation, device.owner_id, device.installation_id, match_id_value, 'ios',
          encode(sha256(convert_to(stop_key, 'UTF8')), 'hex'), p_data->'teams', now()+interval '3 minutes')
        on conflict (installation_id,match_id) do nothing;
        continue when not found;
        insert into live_scores.auto_seen (installation_id, match_id, remote_pin_id)
        values (device.installation_id, match_id_value, reservation);
        result := result || jsonb_build_array(jsonb_build_object(
          'pin', reservation, 'installation', device.installation_id, 'startToken', device.token,
          'inputPushToken', device.uses_input_push_token, 'stopKey', stop_key));
      end loop;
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
