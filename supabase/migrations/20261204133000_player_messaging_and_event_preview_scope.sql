-- Both real event access and preview use the same explicit assignments.
create function messaging.assigned_event_manager(p_event bigint, p_email text) returns boolean
language sql stable security definer set search_path='' as $$
  select nullif(trim(p_email),'') is not null and exists(
    select 1 from public.calendar c where c.id=p_event and (
      lower(trim(c.organiser_email))=lower(trim(p_email))
      or exists(select 1 from unnest(c.event_co_admins) co_admin where lower(trim(co_admin))=lower(trim(p_email)))
      or exists(select 1 from public.organisation_members member where member.organisation_id=c.organisation_id
        and lower(trim(member.user_email))=lower(trim(p_email)) and member.role in ('owner','admin'))
      or exists(select 1 from public.organisations organisation join public.players creator on creator.id=organisation.created_by
        where organisation.id=c.organisation_id and lower(trim(creator.email))=lower(trim(p_email)))
      or exists(select 1 from public.admin_sidebar_permissions permission where lower(trim(permission.email))=lower(trim(p_email))
        and coalesce(permission.module_permissions->'event-mgmt'->'allowedEvents','[]'::jsonb) @> jsonb_build_array(p_event))
    )
  )
$$;
revoke all on function messaging.assigned_event_manager(bigint,text) from public,anon,authenticated,service_role;

create or replace function messaging.manager(p_event bigint) returns boolean
language sql stable security definer set search_path='' set timezone='Africa/Johannesburg' as $$
  select p_event is not null and auth.uid() is not null and exists(
    select 1 from public.calendar c where c.id=p_event and (
      coalesce(public.is_super_admin(auth.email()),false)
      or (coalesce(public.can_manage_event(p_event),false) and messaging.assigned_event_manager(p_event,auth.email()))
    )
  )
$$;

-- This RPC only previews the event picker. The target never becomes the
-- authenticated subject of messaging reads, moderation, or sends.
create function public.messaging_event_directory_preview(p_email text, p_query text default '') returns jsonb
language plpgsql security definer set search_path='' set timezone='Africa/Johannesburg' as $$
declare
  uid uuid := messaging.actor();
  target text := lower(trim(p_email));
  result jsonb;
begin
  if not coalesce(public.is_super_admin(auth.email()),false) then
    raise exception 'Messaging access denied.' using errcode='42501';
  end if;
  if not messaging.enabled_for(uid) then raise exception 'Messaging is getting ready.' using errcode='42501'; end if;
  if nullif(target,'') is null or length(target)>320 or length(coalesce(p_query,''))>120 then
    raise exception 'Choose a valid testing account or shorter search.';
  end if;
  select coalesce(jsonb_agg(item order by priority,distance,id),'[]'::jsonb) into result from (
    select e.id,(coalesce(e.end_date,e.start_date)::date<current_date)::int priority,abs(e.start_date::date-current_date) distance,
      jsonb_build_object('id',e.id,'title',e.event_name,'date',e.start_date,'endDate',e.end_date,
        'organisation',o.name,'venue',e.venue,'postingOpen',true,'accessMode','event_team') item
    from public.calendar e left join public.organisations o on o.id=e.organisation_id
    where messaging.assigned_event_manager(e.id,target) and messaging.event_sending_open(e.id)
      and position(lower(trim(coalesce(p_query,''))) in lower(concat_ws(' ',e.event_name,o.name,e.venue,e.start_date::text)))>0
    order by priority,distance,e.id limit 100
  ) events;
  return result;
end
$$;
revoke all on function public.messaging_event_directory_preview(text,text) from public,anon,authenticated,service_role;
grant execute on function public.messaging_event_directory_preview(text,text) to authenticated;

-- Retain current deployment-specific behavior and remove only player outreach
-- step-up clauses. Private evidence and event moderation use different actions.
do $migration$
declare
  patch record;
  definition text;
begin
  for patch in
    select * from (values
      ('messaging.admin_scope(text)', $old$ and coalesce(auth.jwt()->>'aal','')='aal2'$old$),
      ('messaging.group_access(uuid,uuid)', $old$ or (p_user=auth.uid() and auth.jwt()->>'aal' is distinct from 'aal2')$old$),
      ('messaging.create_group(jsonb,text,text)', $old$ and auth.jwt()->>'aal'='aal2'$old$),
      ('messaging.api(text,jsonb)', $old$  if auth.jwt()->>'aal' is distinct from 'aal2' then raise exception 'Verify your account with two-factor authentication to message players.' using errcode='42501'; end if;$old$),
      ('public.messaging_admin_inbox(jsonb)', $old$  if auth.jwt()->>'aal' is distinct from 'aal2' then
    raise exception 'Verify your account with two-factor authentication to message players.' using errcode='42501';
  end if;$old$)
    ) as changes(signature,old_clause)
  loop
    definition := pg_get_functiondef(patch.signature::regprocedure);
    if (length(definition)-length(replace(definition,patch.old_clause,'')))/length(patch.old_clause) <> 1 then
      raise exception 'Unexpected player messaging function definition for %',patch.signature;
    end if;
    execute replace(definition,patch.old_clause,'');
  end loop;
end $migration$;
