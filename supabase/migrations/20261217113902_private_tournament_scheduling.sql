-- Fixed-pair tournament managers can use the same private planner as organisers.
-- Preserve all existing function privileges and checks. No event data is changed.
create function private.tm_schedule_first(p_event bigint) returns boolean
language sql stable set search_path='' as $$
  select exists(select from public.calendar c where c.id=p_event and c.is_manual
      and not coalesce(c.is_weekly,false) and not coalesce(c.is_league,false)
      and c.cancelled_at is null)
    and not exists (
      select from public.draws d join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
      where d.event_id=p_event and v.is_active is distinct from false and v.cancelled_at is null
        and d.status<>'archived' and (d.format not in ('knockout','group_only','group_knockout')
          or (d.status='draft' and d.draw_kind<>'main'))
    )
$$;
revoke all on function private.tm_schedule_first(bigint) from public,anon,authenticated,service_role;

-- Match the actual display order, never a random UUID ordering.
create function private.tm_schedule_groups(p_event bigint) returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'draw_id',d.id,'name',g.name)
    order by v.sort_order,g.display_order,g.name,g.id),'[]')
  from public.draw_groups g join public.draws d on d.id=g.draw_id
    join public.tournament_divisions v on v.id=d.division_id and v.event_id=d.event_id
  where d.event_id=p_event and d.status in ('draft','published','in_progress','completed')
    and d.format in ('group_only','group_knockout') and v.is_active is distinct from false and v.cancelled_at is null
$$;
revoke all on function private.tm_schedule_groups(bigint) from public,anon,authenticated,service_role;

-- Only a complete, current, privately saved plan can unlock draw release.
create function private.tm_schedule_review_ready(p_event bigint) returns boolean
language sql stable set search_path='' as $$
  select exists(select from public.tournament_schedules s where s.event_id=p_event
    and s.status='draft' and s.source_fingerprint=public.tm_source_fingerprint(p_event)
    and s.assignments<>'{}'::jsonb and private.tm_fixed_schedule_blockers(p_event)='[]'::jsonb)
$$;
revoke all on function private.tm_schedule_review_ready(bigint) from public,anon,authenticated,service_role;

-- Fail closed if the installed routines have diverged. Keep existing scope checks,
-- input locks, native seed validation, delivery consent and publication audit.
do $patch$
declare
  edit record;
  definition text;
begin
  for edit in select * from (values
    ('public.tm_snapshot(bigint)',
     $old$ RETURN result;$old$,
     $new$ IF prep AND 'schedule'=ANY(caps) AND private.tm_schedule_first(p_event) THEN
   result:=result||jsonb_build_object('privateSchedulePlanning',true,
     'privateScheduleBlockers',private.tm_fixed_schedule_blockers(p_event),
     'scheduleGroups',private.tm_schedule_groups(p_event),
     'automaticPlacementRoutes',private.tm_fixed_schedule_automatic_routes(p_event));
 END IF;
 RETURN result;$new$),

    ('public.tm_host_schedule(uuid,bigint,text,jsonb)',
     $old$'hostSchedule',true,$old$,
     $new$'hostSchedule',true,'scheduleGroups',private.tm_schedule_groups(p_event),$new$),

    -- Platform preparation without an organiser licence snapshot has its own
    -- confirmation checks. Never bypass the organiser or native licence check.
    ('private.tm_fixed_schedule_blockers(bigint)',
     $old$or c.review->>'_host_licences' is distinct from private.tm_fixed_draw_licences(p_event,v.id)$old$,
     $new$or ((c.review ? '_host_licences' or d.scoring_rules ? 'native_seed_edition'
                    or not (coalesce(public.tm_capabilities(p_event) && array['draws','schedule'],false)
                        or private.tm_assigned_draw_publisher(p_event,false)))
                and c.review->>'_host_licences' is distinct from private.tm_fixed_draw_licences(p_event,v.id))$new$),

    -- Only the canonical bracket keys accepted by the graph above qualify.
    -- A qualifier occupies one slot per elimination round. Keep rest between
    -- rounds, across draws, on actual matches and on all placement routes.
    ('private.tm_fixed_schedule_validate(bigint,jsonb,jsonb,boolean)',
     $old$bool_or(a.players && b.players)$old$,
     $new$bool_or(a.players && b.players and not (
            a.key ~ ':future:r[0-9]+-m[0-9]+$' and b.key ~ ':future:r[0-9]+-m[0-9]+$'
            and split_part(a.key,'-m',1)=split_part(b.key,'-m',1)))$new$),

    -- The organiser may explicitly allow immediate turnarounds within one
    -- group. Actual overlaps, cross-group rest and stage breaks still apply.
    ('private.tm_fixed_schedule_validate(bigint,jsonb,jsonb,boolean)',
     $old$            player_keys:=public.tm_match_players(match_row.id);$old$,
     $new$            if match_row.stage='group' and p_settings->'groupCourts' ? match_row.group_id::text
                and p_settings->'groupCourts'->>match_row.group_id::text is distinct from assignment.value->>'court_name' then
                raise exception 'Keep each group on its assigned court or change the group court setting';
            end if;
            player_keys:=public.tm_match_players(match_row.id);$new$),

    ('private.tm_fixed_schedule_validate(bigint,jsonb,jsonb,boolean)',
     $old$      and a.starts<b.finishes+rest and a.finishes+rest>b.starts;$old$,
     $new$      and a.starts<b.finishes+rest and a.finishes+rest>b.starts
      and not (coalesce(p_settings->'backToBackGroups'='true'::jsonb,false)
        and (a.starts>=b.finishes or b.starts>=a.finishes)
        and exists (
          select from public.draw_matches x join public.draw_matches y on x.draw_id=y.draw_id and x.group_id=y.group_id
          where x.id=case when position(':future:' in a.key)=0 then a.key::uuid end
            and y.id=case when position(':future:' in b.key)=0 then b.key::uuid end
            and x.stage='group' and y.stage='group'
        ));$new$),

    ('private.tm_fixed_schedule_settings(bigint,jsonb)',
     $old$when 'duration' then case$old$,
     $new$when 'backToBackGroups' then jsonb_typeof(value)='boolean'
            when 'groupCourts' then case when jsonb_typeof(value)='object' then not exists (
                select from jsonb_each(value) choice
                where jsonb_typeof(choice.value)<>'string' or choice.value#>>'{}' !~ '^Court [1-9][0-9]{0,3}$'
                   or not exists (select from jsonb_array_elements(private.tm_schedule_groups(p_event)) g
                     where g->>'id'=choice.key)) end
            when 'stageDurations' then case when jsonb_typeof(value)='object' then not exists (
                select from jsonb_each(value) stage where stage.key !~ '^(group|r[1-9][0-9]?)$'
                  or jsonb_typeof(stage.value)<>'number'
                  or case when stage.value#>>'{}' ~ '^[0-9]{1,4}$'
                    then (stage.value#>>'{}')::integer not between 1 and 1440 else true end) end
            when 'duration' then case$new$),

    ('public.tm_save_schedule(bigint,integer,text,jsonb,jsonb,jsonb)',
     $old$ PERFORM public.tm_require(p_event,'schedule');$old$,
     $new$ PERFORM public.tm_require(p_event,'schedule');
 IF private.tm_schedule_first(p_event) AND public.tm_capabilities(p_event) && ARRAY['players','seeds','draws'] THEN
   IF p_settings->'backToBackGroups'='true'::jsonb AND NOT EXISTS (
      SELECT FROM public.tournament_schedules t WHERE t.event_id=p_event AND t.settings->'backToBackGroups'='true'::jsonb
   ) THEN
     PERFORM public.tm_require(p_event,'settings');
   END IF;
   IF jsonb_typeof(p_settings) IS DISTINCT FROM 'object'
      OR (p_settings ? 'groupCourts' AND NOT private.tm_fixed_schedule_settings(p_event,p_settings) ? 'groupCourts')
      OR (p_settings ? 'stageDurations' AND NOT private.tm_fixed_schedule_settings(p_event,p_settings) ? 'stageDurations') THEN
     RAISE EXCEPTION 'Check the match minutes for each stage' USING ERRCODE='22023';
   END IF;
   PERFORM private.tm_fixed_schedule_save(p_event,p_expected,p_source,p_assignments,p_fixtures,
     private.tm_fixed_schedule_settings(p_event,p_settings));
   SELECT * INTO STRICT s FROM public.tournament_schedules WHERE event_id=p_event;
   RETURN to_jsonb(s);
 END IF;$new$),

    ('public.tm_publish_schedule(bigint,integer)',
     $old$ PERFORM public.tm_validate_schedule(p_event,s.assignments,s.fixtures,s.settings);$old$,
     $new$ IF private.tm_schedule_first(p_event) AND
    s.fixtures=private.tm_fixed_schedule_fixtures(p_event,s.assignments,s.fixtures) THEN
   PERFORM private.tm_fixed_schedule_publish(p_event,p_expected,s.source_fingerprint);
   RETURN;
 END IF;
 PERFORM public.tm_validate_schedule(p_event,s.assignments,s.fixtures,s.settings);$new$),

    ('private.draw_publication_token(public.draws)',
     $old$select s.published_revision from public.tournament_schedules s where s.event_id=d.event_id$old$,
     $new$select jsonb_build_array(s.published_revision,s.revision,s.source_fingerprint)
       from public.tournament_schedules s where s.event_id=d.event_id$new$),

    ('public.tm_draw_publication(bigint,uuid,uuid,text,boolean)',
     $old$  available boolean;$old$,
     $new$  available boolean;
  previous_source text;
  previous_inputs text;$new$),

    ('public.tm_draw_publication(bigint,uuid,uuid,text,boolean)',
     $old$    insert into private.draw_player_alerts(draw_id,enabled)$old$,
     $new$    if draft.status='draft' and private.tm_schedule_first(p_event) then
      perform private.tm_fixed_schedule_lock_inputs(p_event);
      if not private.tm_schedule_review_ready(p_event) then
        raise exception 'Save a current private schedule before publishing the draw' using errcode='40001';
      end if;
      perform private.tm_fixed_schedule_validate(p_event,s.assignments,s.settings,true)
        from public.tournament_schedules s where s.event_id=p_event;
    end if;
    insert into private.draw_player_alerts(draw_id,enabled)$new$),

    -- A platform-regenerated organiser draft may carry legacy contact fields.
    -- Redact them before either publication path. Other unexpected metadata
    -- still fails the organiser's existing empty-snapshot guard.
    ('public.tm_draw_publication(bigint,uuid,uuid,text,boolean)',
     $old$      if draft.format='americano' and prep.review ? '_host_licences' then$old$,
     $new$      update public.draw_entries set snapshot=snapshot-'registration_email'-'partner_email'
        where draw_id=p_draw and snapshot ?| array['registration_email','partner_email'];
      if draft.format<>'americano' then
        select s.source_fingerprint,private.tm_fixed_draw_publication_inputs(p_event,p_draw)
          into previous_source,previous_inputs from public.tournament_schedules s
          where s.event_id=p_event and s.status='draft' and s.source_fingerprint=public.tm_source_fingerprint(p_event)
          for update nowait;
      end if;
      if draft.format='americano' and prep.review ? '_host_licences' then$new$),

    ('public.tm_draw_publication(bigint,uuid,uuid,text,boolean)',
     $old$        -- Older platform drafts contain contacts in publicly readable snapshots.
        update public.draw_entries set snapshot=snapshot-'registration_email'-'partner_email'
          where draw_id=p_draw and snapshot ?| array['registration_email','partner_email'];$old$,
     $new$        -- Contact fields were removed before selecting the publication path.$new$),

    ('public.tm_draw_publication(bigint,uuid,uuid,text,boolean)',
     $old$    end if;
    perform public.tm_log(p_event,'draw.player_alerts'$old$,
     $new$      if previous_source is not null and previous_inputs=private.tm_fixed_draw_publication_inputs(p_event,p_draw) then
        update public.tournament_schedules s set source_fingerprint=public.tm_source_fingerprint(p_event)
        where s.event_id=p_event and s.status='draft' and s.source_fingerprint=previous_source;
      end if;
    end if;
    perform public.tm_log(p_event,'draw.player_alerts'$new$),

    ('public.tm_draw_publication(bigint,uuid,uuid,text,boolean)',
     $old$'available',available,'draws',result$old$,
     $new$'available',available,'draws',result,
    'scheduleRequired',private.tm_schedule_first(p_event),
    'scheduleReady',private.tm_schedule_review_ready(p_event),
    'scheduleRevision',(select s.revision from public.tournament_schedules s where s.event_id=p_event)$new$)
  ) as patches(signature,before_text,after_text) loop
    definition:=pg_get_functiondef(edit.signature::regprocedure);
    if cardinality(string_to_array(definition,edit.before_text))<>2 then
      raise exception 'Unexpected definition for %',edit.signature;
    end if;
    execute replace(definition,edit.before_text,edit.after_text);
  end loop;
end $patch$;
