-- The national editions also contain public participants who have no 4M profile.
-- Seed their exact, dated result jobs separately from the linked-player catalogue.
create function public.rankedin_history_seed_sapa_points()
returns jsonb
language sql security definer set search_path = '' as $$
  with public_links as materialized (
    select upper(btrim(p.rankedin_id)) as provider,count(*) as approved,count(public_player.id) as listed
    from public.players p
    left join public.players_public public_player on public_player.id=p.id
    where p.approved is true and p.account_type='player' and p.rankedin_id is not null
    group by upper(btrim(p.rankedin_id))
  ), candidates as materialized (
    select 'points:published-sapa:'||identities.provider||':'||identities.participant||':'||identities.age as job_key,
      jsonb_build_object('provider_id',identities.provider,'participant_id',identities.participant,
        'age_group',identities.age,'ranking_id','15809','edition',to_char(edition.edition,'YYYY-MM-DD'),
        'rank',standing.value->'rank','points',standing.value->'points') as args
    from private.sapa_main_ranking_editions edition
    cross join lateral jsonb_array_elements(edition.ranking_rows) standing(value)
    cross join lateral (
      select standing.value->>'providerId' as provider,standing.value->>'participantId' as participant,
        case when edition.category='men' then 82 else 83 end as age
    ) identities
    left join public_links linked on linked.provider=identities.provider
    where identities.provider ~ '^R[0-9]{9}$' and identities.participant ~ '^[1-9][0-9]{0,18}$'
      and (linked.provider is null or (linked.approved=1 and linked.listed=1))
  ), retired as (
    update private.rankedin_history_jobs j
    set enabled=false,issue='unverified_sapa_main_scope'
    where j.job_key like 'points:published-sapa:%' and j.enabled
      and (j.lease_until is null or j.lease_until<=now())
      and not exists (select 1 from candidates c where c.job_key=j.job_key)
    returning 1
  ), queued as (
    insert into private.rankedin_history_jobs as j (job_key,kind,args)
    select c.job_key,'points',c.args from candidates c
    on conflict (job_key) do update
      set args=excluded.args,enabled=true,cursor_data='{}',attempts=0,next_attempt_at=now(),
        completed_at=null,lease_id=null,lease_until=null,issue=null
      where (j.enabled or j.issue='unverified_sapa_main_scope')
        and (j.args is distinct from excluded.args or not j.enabled)
        and (j.lease_until is null or j.lease_until<=now())
    returning 1
  )
  select jsonb_build_object('eligible',(select count(*) from candidates),
    'queued',(select count(*) from queued),'retired',(select count(*) from retired));
$$;

revoke all on function public.rankedin_history_seed_sapa_points() from public,anon,authenticated,service_role;
grant execute on function public.rankedin_history_seed_sapa_points() to service_role;
notify pgrst,'reload schema';
