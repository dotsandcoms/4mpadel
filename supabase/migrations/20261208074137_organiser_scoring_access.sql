-- Event hosts may issue results-only access without gaining the platform access editor.
-- Use the same exact session/event gates as reviewed draw preparation on both
-- the tracked migration stack and the isolated Tournament Manager stack.
do $organiser_scoring_access$
begin

create function private.tm_scoring_host(p_organisation uuid, p_event bigint, p_lock boolean)
returns void language plpgsql set search_path = '' as $$
declare
  event public.calendar;
begin
  if p_organisation is null or p_event is null or private.permission_actor_active() is distinct from true then
    raise exception 'Current owner or admin access to this tournament is required' using errcode = '42501';
  end if;

  if p_lock then
    -- Pin the same live account and session checked by the permission helper
    -- while an exact grant is being changed.
    perform 1 from auth.users u join auth.sessions s on s.user_id = u.id
    where u.id = auth.uid() and s.id::text = auth.jwt()->>'session_id' for share of u, s nowait;
    if not found or private.permission_actor_active() is distinct from true then
      raise exception 'Current owner or admin access to this tournament is required' using errcode = '42501';
    end if;
    perform 1 from public.organisation_members m join public.organisations o on o.id = m.organisation_id
    where m.organisation_id = p_organisation and o.status = 'approved' and m.role in ('owner', 'admin')
      and lower(btrim(m.user_email)) = lower(btrim(auth.email())) for share of m, o nowait;
  else
    perform 1 from public.organisation_members m join public.organisations o on o.id = m.organisation_id
    where m.organisation_id = p_organisation and o.status = 'approved' and m.role in ('owner', 'admin')
      and lower(btrim(m.user_email)) = lower(btrim(auth.email()));
  end if;
  if not found then
    raise exception 'Current owner or admin access to this tournament is required' using errcode = '42501';
  end if;

  if p_lock then
    select c.* into event from public.calendar c
    where c.id = p_event and c.organisation_id = p_organisation for share nowait;
  else
    select c.* into event from public.calendar c where c.id = p_event and c.organisation_id = p_organisation;
  end if;
  if not found or event.is_manual is distinct from true or event.cancelled_at is not null
    or lower(coalesce(event.event_status, '')) in ('cancelled', 'canceled', 'withdrawn', 'archived')
    or coalesce(event.is_league, false) or coalesce(event.is_weekly, false) or coalesce(event.is_quick_event, false) then
    raise exception 'Current owner or admin access to this tournament is required' using errcode = '42501';
  end if;
end;
$$;

-- Treat a grant as organisation-owned only while the assignment still matches
-- the exact audited row. A later platform change takes it out of host control.
create function private.tm_current_host_scorers(p_event bigint, p_organisation uuid)
returns table(user_id uuid, email text, granted_at timestamptz, assignment jsonb, audit_id bigint)
language sql stable set search_path = '' set timezone = 'UTC' as $$
  select a.user_id, latest.details->>'email', a.updated_at, latest.details->'assignment', latest.id
  from public.tournament_access a
  join lateral (
    select l.id, l.action, l.details from public.tournament_audit l
    where l.event_id = a.event_id and l.details->>'userId' = a.user_id::text
      and l.action in ('access.host_scoring_granted', 'access.host_scoring_revoked')
    order by l.id desc limit 1
  ) latest on true
  where a.event_id = p_event and a.capabilities = array['results']::text[]
    and latest.action = 'access.host_scoring_granted' and latest.details->>'organisationId' = p_organisation::text
    and latest.details->>'email' is not null and latest.details->'assignment' = to_jsonb(a);
$$;

create function public.tm_host_scoring_access(
  p_organisation uuid, p_event bigint, p_action text, p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  actor uuid := auth.uid();
  target auth.users;
  current_grant record;
  address text := lower(btrim(p_payload->>'email'));
  writing boolean := p_action in ('grant', 'revoke');
  granting boolean := p_action in ('review_grant', 'grant');
  operation text := case when granting then 'grant' else 'revoke' end;
  expected text := p_payload->>'reviewToken';
  receipt jsonb := jsonb_build_object('eventId', p_event::text, 'organisationId', p_organisation);
  assignment jsonb;
  target_id uuid;
  provenance bigint;
  access_revision bigint;
  token text;
begin
  -- Authorise before taking a tournament lock, then recheck under the shared
  -- Tournament Manager lock before touching any grants or access evidence.
  perform private.tm_scoring_host(p_organisation, p_event, false);
  if p_action is null or p_action not in ('list', 'review_grant', 'grant', 'review_revoke', 'revoke')
    or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'Choose a scoring access action' using errcode = '22023';
  end if;

  if p_action = 'list' then
    if p_payload <> '{}'::jsonb then
      raise exception 'The scoring access list takes no filters' using errcode = '22023';
    end if;
    return receipt || jsonb_build_object('scorers', coalesce((
      select jsonb_agg(jsonb_build_object('email', g.email, 'grantedAt', g.granted_at) order by g.email)
      from private.tm_current_host_scorers(p_event, p_organisation) g
    ), '[]'::jsonb));
  end if;

  if jsonb_typeof(p_payload->'email') is distinct from 'string' or length(address) > 254
    or address !~ '^[^@[:space:][:cntrl:]]+@[^@[:space:][:cntrl:]]+$'
    or (writing and (jsonb_typeof(p_payload->'reviewToken') is distinct from 'string'
      or length(expected) <> 64 or expected !~ '^[0-9a-f]+$'
      or p_payload - array['email', 'reviewToken'] <> '{}'::jsonb))
    or (not writing and p_payload - 'email' <> '{}'::jsonb) then
    raise exception 'Provide the exact account email and required review evidence' using errcode = '22023';
  end if;

  -- Do not assign a new scorer until reviewed scoring and the legacy Start
  -- guard are installed. Listing and revoking existing grants stay available.
  if granting and (
    to_regprocedure('private.tm_check_host_scorer_result(bigint,uuid,jsonb)') is null
    or to_regprocedure('private.tm_host_scorer_read_denied(bigint)') is null
    or (select count(*) from pg_catalog.pg_proc f
        where f.oid in (
          to_regprocedure('public.tm_record_live_score(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)'),
          to_regprocedure('public.tm_record_reviewed_result(bigint,uuid,uuid,timestamptz,timestamptz,jsonb)')
        )
          and f.prosecdef
          and pg_catalog.has_function_privilege('authenticated', f.oid, 'EXECUTE')
          and not pg_catalog.has_function_privilege('anon', f.oid, 'EXECUTE')
          and not pg_catalog.has_function_privilege('service_role', f.oid, 'EXECUTE')) <> 2
  ) then
    raise exception 'Reviewed scoring is unavailable for new assignments' using errcode = '55000';
  end if;

  if writing then
    perform pg_advisory_xact_lock(hashtextextended('tm:' || p_event, 0));
    perform private.tm_scoring_host(p_organisation, p_event, true);
  end if;

  if granting then
    -- Confirm the whole identity, including duplicate addresses, before any
    -- eligibility check. Never return a user ID or other account information.
    begin
      select u.* into strict target from auth.users u where lower(btrim(u.email)) = address for share nowait;
    exception when no_data_found or too_many_rows then
      target := null;
    end;

    if target.id is not null and target.id <> actor and target.email_confirmed_at is not null and target.deleted_at is null
      and not coalesce(target.is_anonymous, false) and (target.banned_until is null or target.banned_until < now())
      and public.is_super_admin(address) is distinct from true
      and not exists (select 1 from public.admin_sidebar_permissions a
        where lower(btrim(a.email)) = address and a.role = 'super_admin')
      and not exists (select 1 from public.organisation_members m where m.organisation_id = p_organisation
        and m.role in ('owner', 'admin') and lower(btrim(m.user_email)) = address)
      and not exists (select 1 from public.tournament_access a where a.event_id = p_event and a.user_id = target.id)
      and not exists (select 1 from private.tm_current_host_scorers(p_event, p_organisation) g where g.email = address) then
      target_id := target.id;
    end if;
  else
    -- Revocation uses the host's original grant email even if the target has
    -- since changed their login address. Never disclose the new identity.
    select g.* into current_grant from private.tm_current_host_scorers(p_event, p_organisation) g
    where g.email = address;
    if found then
      target_id := current_grant.user_id;
      provenance := current_grant.audit_id;
      assignment := current_grant.assignment;
      if writing then
        perform 1 from public.tournament_access a where a.event_id = p_event and a.user_id = target_id
          and to_jsonb(a) = assignment for update nowait;
        if not found then target_id := null; end if;
      end if;
    end if;
  end if;

  if target_id is null then
    if writing then
      raise exception 'Scoring access changed. Review the current assignment again.' using errcode = '40001';
    end if;
    raise exception 'Scoring access is unavailable for this email.' using errcode = 'P0002';
  end if;

  -- Bind the review to this session, exact assignment and current access
  -- revision, including grant/revoke cycles that restore an empty assignment.
  select max(a.id) into access_revision from public.tournament_audit a
  where a.event_id = p_event and a.action like 'access.%';
  token := encode(sha256(convert_to(jsonb_build_array('host-scoring-access', p_event, p_organisation, actor,
    auth.jwt()->>'session_id', operation, address, target_id, assignment, provenance, access_revision)::text, 'UTF8')), 'hex');
  receipt := receipt || jsonb_build_object('email', address);
  if not writing then
    return receipt || jsonb_build_object('action', operation, 'reviewToken', token);
  end if;
  if token is distinct from expected then
    raise exception 'Scoring access changed. Review the current assignment again.' using errcode = '40001';
  end if;

  if granting then
    insert into public.tournament_access as a(event_id, user_id, capabilities, updated_at, updated_by)
    values (p_event, target_id, array['results'], clock_timestamp(), actor)
    on conflict (event_id, user_id) do nothing returning to_jsonb(a) into assignment;
    if not found then
      raise exception 'Scoring access changed. Review the current assignment again.' using errcode = '40001';
    end if;
    perform public.tm_log(p_event, 'access.host_scoring_granted', jsonb_build_object(
      'organisationId', p_organisation, 'userId', target_id, 'email', address, 'assignment', assignment));
    return receipt || jsonb_build_object('status', 'granted');
  end if;

  delete from public.tournament_access a where a.event_id = p_event and a.user_id = target_id and to_jsonb(a) = assignment;
  if not found then
    raise exception 'Scoring access changed. Review the current assignment again.' using errcode = '40001';
  end if;
  perform public.tm_log(p_event, 'access.host_scoring_revoked', jsonb_build_object(
    'organisationId', p_organisation, 'userId', target_id, 'email', address, 'grantAuditId', provenance));
  return receipt || jsonb_build_object('status', 'revoked');
exception when lock_not_available then
  raise exception 'Scoring access changed. Review the current assignment again.' using errcode = '40001';
end;
$$;

revoke all on function private.tm_scoring_host(uuid, bigint, boolean), private.tm_current_host_scorers(bigint, uuid),
  public.tm_host_scoring_access(uuid, bigint, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.tm_host_scoring_access(uuid, bigint, text, jsonb) to authenticated;

end;
$organiser_scoring_access$;
