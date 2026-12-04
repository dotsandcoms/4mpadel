-- Existing verified awards can be recaptured for slot review without changing
-- the award format or withdrawing the published archive while it refreshes.
create or replace function private.admin_migration_award_identity_refresh(p_event public.calendar,p_provider text)
returns boolean language sql stable set search_path='' as $$
  select coalesce(p_event.id>0 and p_event.is_league is distinct from true
    and p_event.is_quick_event is distinct from true and p_event.is_weekly is distinct from true
    and p_event.is_visible is distinct from false and p_event.cancelled_at is null
    and coalesce(p_event.registration_access,'public')='public'
    and coalesce(p_event.sanction_status,'approved')='approved'
    and coalesce(lower(btrim(p_event.sapa_status)),'') not in ('','none')
    and lower(coalesce(p_event.event_status,'')) not in ('draft','pending','private','withdrawn','cancelled','canceled')
    and coalesce(p_event.end_date,p_event.start_date)<=(now() at time zone 'Africa/Johannesburg')::date
    and coalesce(p_event.end_date,p_event.start_date)+interval '12 months'>(now() at time zone 'Africa/Johannesburg')::date
    and exists (
      select from private.rankedin_history_records a
      where a.kind='event' and a.record_key='published-tournament:'||p_provider and a.event_key='tournament:'||p_provider
        and a.data->'providerId'=to_jsonb(p_provider) and a.data->'version'='1'::jsonb
        and a.data->>'pointsStatus'='verified' and a.data#>'{points,rankingId}'='15809'::jsonb
        and (not (a.data ? 'rankingAwardEvidenceStatus') or (
          a.data->>'rankingAwardEvidenceStatus'='verified' and (
            a.data#>'{rankingAwardEvidence,version}'='0'::jsonb or (
              a.data#>'{rankingAwardEvidence,version}'='1'::jsonb
              and a.data#>'{rankingAwardEvidence,identityReviewContextVersion}' is null))))
    ),false)
$$;
