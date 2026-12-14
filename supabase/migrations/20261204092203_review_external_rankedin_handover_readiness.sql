-- Use the same decision as final clearance without recording a proof.
create function public.review_admin_external_competition_handover_readiness(
  p_event bigint,p_actor uuid,p_session_id uuid,p_expected_provider_id text,p_review_token text,
  p_checked_at timestamptz,p_registration_closed_at timestamptz,p_roster_token text,p_roster jsonb
) returns boolean language plpgsql stable security definer set search_path='' as $$
declare review jsonb;
begin
  if private.admin_event_roster_guest_actor_active(p_actor,p_session_id) is distinct from true then
    raise exception 'A current platform administrator session is required.' using errcode='42501';
  end if;
  perform private.require_external_competition_handover_closure(p_checked_at,p_registration_closed_at);
  review:=private.event_competition_handover_review(p_event,p_actor);
  if review->>'state' is distinct from 'ready' or review->>'registrationSource' is distinct from 'rankedin'
    or p_expected_provider_id is null or review->>'providerId' is distinct from p_expected_provider_id
    or p_review_token is null or review->>'reviewToken' is distinct from p_review_token then
    raise exception 'The event or its RankedIn evidence changed. Review the handover again.' using errcode='40001';
  end if;
  if (p_roster is null)<>(p_roster_token is null) then
    raise exception 'Provide the exact verified RankedIn roster.' using errcode='22023';
  end if;
  if p_roster is not null then
    if private.admin_competition_handover_roster_state(p_event,p_actor,p_session_id,p_expected_provider_id,p_roster)
      ->>'rosterToken' is distinct from p_roster_token then
      raise exception 'The RankedIn roster or its 4M pair evidence changed. Review the handover again.'
        using errcode='40001',hint='roster_mismatch';
    end if;
  end if;
  perform private.external_competition_handover_state(p_event,p_expected_provider_id,p_roster);
  return true;
end $$;

revoke all on function public.review_admin_external_competition_handover_readiness(
  bigint,uuid,uuid,text,text,timestamptz,timestamptz,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.review_admin_external_competition_handover_readiness(
  bigint,uuid,uuid,text,text,timestamptz,timestamptz,text,jsonb) to service_role;
notify pgrst,'reload schema';
