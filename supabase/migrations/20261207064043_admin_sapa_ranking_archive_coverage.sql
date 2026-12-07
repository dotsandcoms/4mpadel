-- Review the points breakdowns behind the last verified provider edition.
-- Each visible row is checked by the same reader used by the public ranking.
create function public.review_admin_sapa_ranking_archive_coverage(
  p_category text, p_search text default null, p_page integer default 1,
  p_expected_verified_at timestamptz default null
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  saved private.sapa_main_ranking_editions;
  search_term text := lower(btrim(coalesce(p_search, '')));
  age integer;
  ranking_type integer;
  report jsonb;
begin
  perform private.require_native_sapa_main_admin();
  if p_category is null or p_category not in ('men', 'women') or char_length(search_term) > 160
    or p_page is null or p_page not between 1 and 400 then
    raise exception 'Choose a valid SAPA Main category, search and page.' using errcode = '22023';
  end if;

  select * into saved from private.sapa_main_ranking_editions where category = p_category;
  if p_expected_verified_at is not null and saved.verified_at is distinct from p_expected_verified_at then
    raise exception 'The imported edition changed. Reload archive coverage before continuing.' using errcode = '40001';
  end if;
  if not found then return null; end if;

  age := case p_category when 'men' then 82 else 83 end;
  ranking_type := case p_category when 'men' then 3 else 4 end;
  with ranking_rows as materialized (
    select value, position, value->>'providerId' as provider, value->>'participantId' as participant
    from jsonb_array_elements(saved.ranking_rows) with ordinality r(value, position)
    where search_term = '' or strpos(lower(value->>'name'), search_term) > 0
      or lower(value->>'providerId') = search_term
  ), page_rows as materialized (
    select * from ranking_rows order by position offset (p_page - 1) * 25 limit 25
  ), covered as (
    select r.*, archive.value as archive, case
      when r.provider !~ '^R[0-9]{9}$' then 'unverified_identity'
      when linked.owners > 1 then 'shared_link'
      when linked.owners > linked.listed then 'hidden_profile'
      when archive.value is not null then 'verified'
      when job.job_key is null or job.kind <> 'points'
        or job.args->>'provider_id' is distinct from r.provider
        or job.args->>'participant_id' is distinct from r.participant
        or job.args->>'ranking_id' is distinct from '15809'
        or job.args->'age_group' is distinct from to_jsonb(age)
        or job.args->>'edition' is distinct from to_char(saved.edition, 'YYYY-MM-DD')
        or job.args->'rank' is distinct from r.value->'rank'
        or job.args->'points' is distinct from r.value->'points' then 'not_queued'
      when not job.enabled then 'blocked'
      when job.lease_until > now() then 'running'
      when job.attempts > 0 or job.issue = 'rate_limited' then 'retry'
      when job.issue is not null or job.completed_at is not null then 'needs_evidence'
      else 'queued'
    end as status
    from page_rows r
    cross join lateral (
      select count(*) as owners, count(listed.id) as listed
      from public.players p left join public.players_public listed on listed.id = p.id
      where p.approved is true and p.account_type = 'player' and upper(btrim(p.rankedin_id)) = r.provider
    ) linked
    left join private.rankedin_history_jobs job
      on job.job_key = 'points:published-sapa:' || r.provider || ':' || r.participant || ':' || age
    cross join lateral (
      select case when linked.owners <= 1 and linked.owners = linked.listed
        then public.get_public_player_ranking_results(r.provider, r.participant, '15809', age, ranking_type)
      end as value
      offset 0
    ) archive
  )
  select jsonb_build_object('category', p_category, 'edition', to_char(saved.edition, 'YYYY-MM-DD'),
    'verifiedAt', to_char(saved.verified_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'sourceCount', saved.source_count, 'page', p_page, 'total', (select count(*) from ranking_rows),
    'rows', coalesce(jsonb_agg(jsonb_build_object('providerId', provider, 'name', value->'name',
      'rank', value->'rank', 'status', status, 'resultCount', archive->'allCount') order by position), '[]'::jsonb))
  into report from covered;
  return report;
end $$;

revoke all on function public.review_admin_sapa_ranking_archive_coverage(text, text, integer, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.review_admin_sapa_ranking_archive_coverage(text, text, integer, timestamptz) to authenticated;
notify pgrst, 'reload schema';
