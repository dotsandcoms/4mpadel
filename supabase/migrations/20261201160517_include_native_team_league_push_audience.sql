-- Resolve published league rosters through the same exact public calendar gate.
-- The existing resolver remains the single authority for preview and send.
CREATE OR REPLACE FUNCTION private.push_broadcast_audience(
 p_event_ids bigint[], p_player_ids bigint[], p_payment text, p_partner text, p_excluded_emails text[]
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE result jsonb;
BEGIN
 PERFORM private.require_broadcast_admin();
 IF p_payment IS NULL OR p_payment NOT IN ('all','paid','pending') OR
    p_partner IS NULL OR p_partner NOT IN ('all','has_partner','solo') THEN
  RAISE EXCEPTION 'Invalid audience filter';
 END IF;
 IF coalesce(cardinality(p_event_ids),0) > 100 OR coalesce(cardinality(p_player_ids),0) > 1000
    OR coalesce(cardinality(p_excluded_emails),0) > 10000 THEN
  RAISE EXCEPTION 'Audience selection is too large';
 END IF;
 WITH registrations AS (
  SELECT r.* FROM public.event_registrations r
  WHERE r.event_id = ANY(p_event_ids) AND lower(coalesce(r.status,'')) <> 'withdrawn'
   AND (p_payment = 'all' OR (p_payment = 'paid') = (lower(coalesce(r.payment_status,'pending')) = 'paid'))
   AND (p_partner = 'all' OR (p_partner = 'has_partner') =
       (nullif(trim(r.partner_name),'') IS NOT NULL OR nullif(trim(r.partner_email),'') IS NOT NULL))
 ), candidates AS (
  SELECT lower(trim(address)) email FROM registrations r
  CROSS JOIN LATERAL unnest(ARRAY[r.email,r.partner_email]) address
  WHERE NOT EXISTS (
   SELECT 1 FROM public.event_registrations w WHERE w.event_id = r.event_id
    AND w.division_id IS NOT DISTINCT FROM r.division_id AND lower(w.status) = 'withdrawn'
    AND lower(trim(w.email)) = lower(trim(address))
    AND NOT EXISTS (SELECT 1 FROM public.event_registrations a WHERE a.event_id = w.event_id
     AND a.division_id IS NOT DISTINCT FROM w.division_id AND lower(trim(a.email)) = lower(trim(w.email))
     AND lower(coalesce(a.status,'')) <> 'withdrawn')
  )
  UNION
  SELECT lower(trim(t.email)) FROM public.tournament_participants t
  WHERE t.event_id = ANY(p_event_ids) AND p_payment = 'all' AND p_partner = 'all'
   AND NOT EXISTS (SELECT 1 FROM public.event_registrations w WHERE w.event_id = t.event_id
    AND lower(trim(w.email)) = lower(trim(t.email)) AND lower(w.status) = 'withdrawn'
    AND NOT EXISTS (SELECT 1 FROM public.event_registrations a WHERE a.event_id = w.event_id
     AND lower(trim(a.email)) = lower(trim(w.email)) AND lower(coalesce(a.status,'')) <> 'withdrawn'))
  UNION
  SELECT lower(trim(p.email))
  FROM unnest(p_event_ids) e(event_id)
  CROSS JOIN LATERAL jsonb_array_elements(public.get_public_native_team_league(e.event_id)->'teams') t(team)
  CROSS JOIN LATERAL jsonb_array_elements(t.team->'players') m(member)
  JOIN public.players p ON p.id=(m.member->>'id')::bigint AND p.approved IS TRUE AND p.account_type='player'
  WHERE p_payment='all' AND p_partner='all'
  UNION
  SELECT lower(trim(p.email)) FROM public.players p WHERE p.id = ANY(p_player_ids)
 ), recipients AS (
  SELECT c.email, coalesce(nullif(p.name,''), c.email) name,
   CASE WHEN p.notification_prefs->>'push_enabled' = 'false' OR p.notification_prefs->>'admin_broadcast' = 'false'
    THEN 'disabled' WHEN NOT EXISTS (SELECT 1 FROM public.player_push_tokens t
     WHERE lower(trim(t.email)) = c.email AND t.token_kind = 'expo') THEN 'no_device' ELSE 'ready' END availability
  FROM candidates c
  LEFT JOIN LATERAL (SELECT player.name, player.notification_prefs FROM public.players player
   WHERE lower(trim(player.email)) = c.email ORDER BY player.id LIMIT 1) p ON true
  WHERE c.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
   AND NOT EXISTS (SELECT 1 FROM unnest(p_excluded_emails) excluded WHERE lower(trim(excluded)) = c.email)
 ) SELECT jsonb_build_object(
  'total', count(*), 'ready', count(*) FILTER (WHERE availability = 'ready'),
  'disabled', count(*) FILTER (WHERE availability = 'disabled'),
  'no_device', count(*) FILTER (WHERE availability = 'no_device'),
  'fingerprint', md5(coalesce(string_agg(email || ':' || availability, ',' ORDER BY email),'')),
  'recipients', coalesce(jsonb_agg(to_jsonb(recipients) ORDER BY email),'[]'::jsonb)
 ) INTO result FROM recipients;
 RETURN result;
END $$;

REVOKE ALL ON FUNCTION private.push_broadcast_audience(bigint[],bigint[],text,text,text[])
  FROM PUBLIC, anon, authenticated, service_role;
