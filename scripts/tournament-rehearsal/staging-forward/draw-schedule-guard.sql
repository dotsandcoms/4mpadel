-- Add an opt-in staging-only route to the reviewed #71/#73 implementations.
-- Retain the installed named endpoints so existing Admin callers keep their
-- accepted request, matching receipts, and broader staging projections.
do $staging_fixed_pair_forward$
declare prerequisite record;
begin
  if current_setting('fourm.rehearsal_target',true) is distinct from 'isolated-staging' then
    raise exception 'The fixed-pair bridge requires the reviewed isolated staging target' using errcode='55000';
  end if;

  if not exists (select from pg_attribute a where a.attrelid=to_regclass('public.event_play_days')
      and a.attname='updated_at' and a.atttypid='timestamptz'::regtype and a.attnotnull and not a.attisdropped) then
    raise exception 'The staging court bridge requires the installed event play-day timestamp' using errcode='55000';
  end if;

  for prerequisite in select * from (values
    ('public.tm_host_draw_preparation(uuid,bigint,text,jsonb)','a2b277d5e3cf9ae5628426c5eae0251b',true,false),
    ('public.tm_host_schedule(uuid,bigint,text,jsonb)','e3310951b6b24b327791f9a442c9e071',true,false),
    ('private.tm_group_booking_review(bigint,uuid)','384eb7059c12d2b7d9df0adf426b7441',false,false),
    ('private.permission_actor_active()','3d0fe2fa06ecc85a959445087727ac54',true,true)
  ) v(signature,digest,client_callable,service_callable) loop
    if not exists (select from pg_proc p where p.oid=to_regprocedure(prerequisite.signature)
        and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))=prerequisite.digest
        and p.proconfig=array['search_path=""']
        and not has_function_privilege('anon',p.oid,'EXECUTE')
        and has_function_privilege('service_role',p.oid,'EXECUTE')=prerequisite.service_callable
        and has_function_privilege('authenticated',p.oid,'EXECUTE')=prerequisite.client_callable) then
      raise exception 'The installed staging definition of % needs review',prerequisite.signature using errcode='55000';
    end if;
  end loop;
end
$staging_fixed_pair_forward$;

-- RPC-only event enrollment. The migration does not authorize any event.
create table private.staging_fixed_pair_forward_events (
  event_id bigint primary key references public.calendar(id) on delete cascade,
  organisation_id uuid not null references public.organisations(id) on delete cascade
);
alter table private.staging_fixed_pair_forward_events enable row level security;
revoke all on table private.staging_fixed_pair_forward_events from public,anon,authenticated,service_role;

create function private.tm_require_staging_fixed_pair_event(p_organisation uuid,p_event bigint) returns void
language plpgsql stable set search_path='' as $$
begin
  if auth.jwt()->>'role' is distinct from 'authenticated'
    or not exists (select from private.staging_fixed_pair_forward_events e
      where e.event_id=p_event and e.organisation_id=p_organisation) then
    raise exception 'Choose the enrolled staging tournament and organiser' using errcode='42501';
  end if;
end $$;

revoke all on function private.tm_require_staging_fixed_pair_event(uuid,bigint)
from public,anon,authenticated,service_role;
