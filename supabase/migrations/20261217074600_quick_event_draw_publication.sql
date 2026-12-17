-- Publishing a draw does not enter the tournament finish / ranking workflow.
-- Preserve that workflow's stricter policy and all existing access grants.
create function private.tm_public_draw_event(event public.calendar)
returns boolean language sql stable set search_path='' as $$
  select event.id is not null and event.is_manual is true and event.is_visible is true
    and event.cancelled_at is null and event.is_league is not true and event.is_weekly is not true
    and lower(btrim(coalesce(event.event_status,''))) not in
      ('draft','pending','private','cancelled','canceled','withdrawn','archived','finished','completed')
    and coalesce(nullif(btrim(event.registration_access),''),'public')='public'
    and coalesce(nullif(btrim(event.sanction_status),''),'approved')='approved'
$$;
revoke all on function private.tm_public_draw_event(public.calendar) from public,anon,authenticated,service_role;

-- Keep the exact-event grant separate from scoring. A global or empty
-- allowedEvents list never grants publication to a custom account.
create function private.tm_assigned_draw_publisher(p_event bigint, p_lock boolean)
returns boolean language plpgsql set search_path='' as $$
begin
  if p_event is null or p_event<=0 or auth.jwt()->>'role' is distinct from 'authenticated'
    or private.permission_actor_active() is not true then return false; end if;

  if p_lock then
    perform from auth.users u join auth.sessions s on s.user_id=u.id
    where u.id=auth.uid() and u.email_confirmed_at is not null
      and s.id=case when pg_input_is_valid(auth.jwt()->>'session_id','uuid') then (auth.jwt()->>'session_id')::uuid end
      and (s.not_after is null or s.not_after>clock_timestamp())
    for share of u,s nowait;
    if not found then return false; end if;

    perform from public.admin_sidebar_permissions p
    where lower(p.email)=lower(auth.email()) and p.role='custom'
      and p.module_permissions->'event-mgmt'->'allowedEvents' @> jsonb_build_array(p_event)
    for share nowait;
    if not found then return false; end if;

    perform from public.calendar c where c.id=p_event for update nowait;
    if not found then return false; end if;
  end if;

  return exists (select from auth.users u where u.id=auth.uid() and u.email_confirmed_at is not null)
    and exists (select from public.admin_sidebar_permissions p
      where lower(p.email)=lower(auth.email()) and p.role='custom'
        and p.module_permissions->'event-mgmt'->'allowedEvents' @> jsonb_build_array(p_event))
    and exists (select from public.calendar c where c.id=p_event and private.tm_public_draw_event(c));
end $$;
revoke all on function private.tm_assigned_draw_publisher(bigint,boolean) from public,anon,authenticated,service_role;

-- Only switch the gates used by the reviewed publication transaction and
-- its fixture projection. Fail atomically if any expected dependency changed.
do $quick$
declare patch record; definition text;
begin
  for patch in select * from (values
    ('private.draw_publication_access(bigint,uuid,boolean)'::regprocedure,
     $old$elsif private.tm_assigned_draw_score_allowed(p_event) is true then
    if p_lock then perform private.tm_lock_assigned_draw_score_event(p_event); end if;
  else$old$,
     $new$elsif private.tm_assigned_draw_publisher(p_event,p_lock) is not true then$new$),
    ('public.tm_draw_publication(bigint,uuid,uuid,text,boolean)'::regprocedure,
      'private.tm_finish_public_tournament(event)','private.tm_public_draw_event(event)'),
    ('private.draw_player_fixtures(uuid)'::regprocedure,
      'private.tm_finish_public_tournament(c)','private.tm_public_draw_event(c)'),
    ('public.tm_host_rotation_preparation(uuid,bigint,text,jsonb)'::regprocedure,
      'private.tm_finish_public_tournament(event)','private.tm_public_draw_event(event)'),
    ('public.tm_host_rotation_preparation(uuid,bigint,text,jsonb)'::regprocedure,
      'private.tm_assigned_draw_score_allowed(p_event)','private.tm_assigned_draw_publisher(p_event,false)')
  ) edits(routine,original,replacement) loop
    definition:=pg_get_functiondef(patch.routine);
    if cardinality(string_to_array(definition,patch.original))<>2 then
      raise exception 'Review the installed publication dependency %',patch.routine using errcode='55000';
    end if;
    execute replace(definition,patch.original,patch.replacement);
  end loop;
end $quick$;
