begin;

-- Use the reviewed planner so a later deployment cannot replace a newer worker contract.
do $match_alert_planner_predecessor$
begin
    if not exists (select from pg_proc p
        where p.oid=to_regprocedure('public.plan_tournament_push(bigint,text,text,text,text,text,text,text,jsonb,timestamptz,timestamptz)')
          and p.prosecdef and p.proconfig=array['search_path=public']
          and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))='9c1f39285566deef4a6917fbb6c719dc') then
        raise exception 'Could not identify the reviewed tournament notification planner' using errcode='55000';
    end if;
end;
$match_alert_planner_predecessor$;

-- A last-minute booking change must be eligible even if the old slot is the
-- time players know. Keep the ordinary delay for other bookings and the same job key.
create or replace function public.plan_tournament_push(
    p_event bigint, p_email text, p_topic text, p_revision text, p_type text,
    p_title text, p_body text, p_path text, p_data jsonb,
    p_fire timestamptz, p_expire timestamptz
) returns void
language plpgsql security definer set search_path = '' as $$
declare
    previous public.tournament_notification_jobs;
    match_state jsonb;
    scheduled_start timestamptz;
    previous_start timestamptz;
    fire_at timestamptz := p_fire;
    expires_at timestamptz := p_expire;
    job_data jsonb := p_data;
    job_body text := p_body;
begin
    if nullif(btrim(p_email),'') is null or p_expire<=now() or p_fire is null then return; end if;

    if p_type in ('schedule_published','schedule_changed','tournament_live')
        and p_data->>'audience'='match' and p_data->>'scheduled' is distinct from 'true'
        and p_topic='match-update:'||(p_data->>'match_id') then
        match_state := public.notification_match_state((p_data->>'match_id')::uuid);
        if match_state->>'event_id'=p_event::text and md5(match_state::text)=p_data->>'state' then
            if p_type='tournament_live' and match_state->>'status'='in_progress' then
                -- Score changes and another player's eligibility don't obsolete this player's start alert.
                job_data := p_data || jsonb_build_object('urgent_match_alert',true,
                    'match_start_state',md5((match_state-array['scores','recipients'])::text));
                if nullif(btrim(match_state->>'court'),'') is not null then
                    job_body := rtrim(p_body,'.') || ' on ' || (match_state->>'court') || '.';
                end if;
                fire_at := now();
                expires_at := least(p_expire,now()+interval '5 minutes');
            elsif p_type in ('schedule_published','schedule_changed')
                and match_state->>'status' in ('pending','scheduled','cancelled') then
                scheduled_start := nullif(match_state->>'start','')::timestamptz;
                if p_type='schedule_changed' then
                    -- Refresh plans announcements before replacing the previous published snapshot.
                    select nullif(s.state->>'start','')::timestamptz into previous_start
                    from public.notification_match_snapshots s
                    where s.match_id=(p_data->>'match_id')::uuid and s.state->>'event_id'=p_event::text;
                end if;
                if scheduled_start between now()-interval '2 minutes' and now()+interval '2 minutes'
                    or previous_start between now()-interval '2 minutes' and now()+interval '2 minutes' then
                    job_data := p_data || jsonb_build_object('urgent_match_alert',true);
                    fire_at := now();
                    expires_at := now()+interval '5 minutes';
                end if;
            end if;
        end if;
    end if;

    select * into previous from public.tournament_notification_jobs
    where event_id=p_event and email=lower(btrim(p_email)) and topic=p_topic for update;
    if previous.revision is distinct from p_revision and previous.outbox_id is not null then
        update public.push_outbox set obsolete=true where id=previous.outbox_id and status<>'sent';
    end if;
    insert into public.tournament_notification_jobs(event_id,email,topic,revision,type,title,body,path,data,fire_at,expires_at)
    values(p_event,lower(btrim(p_email)),p_topic,p_revision,p_type,p_title,job_body,p_path,job_data,fire_at,expires_at)
    on conflict(event_id,email,topic) do update set
        revision=excluded.revision,type=excluded.type,title=excluded.title,body=excluded.body,path=excluded.path,
        data=excluded.data,fire_at=excluded.fire_at,expires_at=excluded.expires_at,active=true;
end;
$$;

-- Keep all installed audience, opt-out, quiet-hour and expiry checks, including
-- the original exact score revision check for score and reminder notifications.
do $match_start_delivery_revision$
declare
    target regprocedure := to_regprocedure('public.push_delivery_context(uuid)');
    definition text := pg_get_functiondef(target);
    predecessor constant text := $old$valid:=valid AND md5(m::text)=j.data->>'state' AND EXISTS($old$;
    replacement constant text := $new$valid:=valid AND (
    CASE WHEN j.type='tournament_live' AND j.data ? 'match_start_state'
      THEN m->>'status'='in_progress' AND md5((m-array['scores','recipients'])::text)=j.data->>'match_start_state'
      ELSE md5(m::text)=j.data->>'state' END
   ) AND EXISTS($new$;
begin
    if definition is null or length(definition)-length(replace(definition,predecessor,''))<>length(predecessor) then
        raise exception 'Could not identify the installed match notification delivery check' using errcode='55000';
    end if;
    execute replace(definition,predecessor,replacement);
end;
$match_start_delivery_revision$;

revoke all on function public.plan_tournament_push(bigint,text,text,text,text,text,text,text,jsonb,timestamptz,timestamptz)
    from public,anon,authenticated;
grant execute on function public.plan_tournament_push(bigint,text,text,text,text,text,text,text,jsonb,timestamptz,timestamptz)
    to service_role;

-- Materialise urgent jobs before the producer's 500-job cap. Delivery and
-- recipient eligibility are rechecked by the existing worker afterwards.
do $urgent_match_producer$
declare
    target regprocedure := to_regprocedure('public.refresh_tournament_notifications()');
    definition text := pg_get_functiondef(target);
    original constant text := 'ORDER BY fire_at LIMIT 500 FOR UPDATE SKIP LOCKED';
    replacement constant text := $new$ORDER BY CASE WHEN data->>'urgent_match_alert'='true' THEN 0 ELSE 1 END,
        fire_at,id LIMIT 500 FOR UPDATE SKIP LOCKED$new$;
begin
    if definition is null or length(definition)-length(replace(definition,original,''))<>length(original) then
        raise exception 'Could not identify the installed tournament job queue ordering' using errcode='55000';
    end if;
    execute replace(definition,original,replacement);
end;
$urgent_match_producer$;

-- Expand and claim time-sensitive first sends before older routine work and
-- provider receipts. Preserve the installed recipient scope and token matching.
do $urgent_match_delivery_queue$
declare
    target regprocedure := to_regprocedure('public.claim_push_deliveries(text[])');
    definition text := pg_get_functiondef(target);
    expansion constant text := 'ORDER BY created_at LIMIT 100 FOR UPDATE SKIP LOCKED';
    claim constant text := 'ORDER BY d.available_at LIMIT 20 FOR UPDATE OF d SKIP LOCKED';
    urgent_expansion constant text := $new$ORDER BY CASE
       WHEN data->>'urgent_match_alert'='true' AND NOT obsolete AND expires_at>now() AND not_before<=now() THEN 0
       ELSE 1 END, created_at LIMIT 100 FOR UPDATE SKIP LOCKED$new$;
    urgent_claim constant text := $new$ORDER BY CASE
       WHEN d.ticket_id IS NULL AND o.data->>'urgent_match_alert'='true'
         AND NOT o.obsolete AND o.expires_at>now() AND o.not_before<=now() THEN 0
       ELSE 1 END, d.available_at LIMIT 20 FOR UPDATE OF d SKIP LOCKED$new$;
begin
    if definition is null or length(definition)-length(replace(definition,expansion,''))<>length(expansion)
        or length(definition)-length(replace(definition,claim,''))<>length(claim) then
        raise exception 'Could not identify the installed push queue ordering' using errcode='55000';
    end if;
    execute replace(replace(definition,expansion,urgent_expansion),claim,urgent_claim);
end;
$urgent_match_delivery_queue$;

commit;
