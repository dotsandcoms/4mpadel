-- Inside round-robin-rankings.sql's local rollback only. Simulate the
-- publication clock without changing event dates, eligibility or the policy.
do $$
declare
  signature regprocedure;
  definition text;
begin
  foreach signature in array array[
    'private.native_sapa_main_ranking_payload_key(text,date,text,jsonb)'::regprocedure,
    'public.list_admin_native_sapa_award_divisions(text,date,date,date,integer,integer,text)'::regprocedure,
    'public.review_admin_native_sapa_ranking_edition(text,date,uuid[],text,integer)'::regprocedure,
    'private.plan_admin_native_sapa_ranking_edition(text,date,uuid[],integer)'::regprocedure
  ] loop
    definition:=pg_get_functiondef(signature);
    definition:=replace(definition,$clock$(current_timestamp at time zone 'Africa/Johannesburg')::date$clock$, $day$date '2027-01-01'$day$);
    execute replace(definition,$clock$(now() at time zone 'Africa/Johannesburg')::date$clock$, $day$date '2027-01-01'$day$);
  end loop;
end $$;
do $$
declare
  divisions uuid[];
  day_of_issue date;
  cap int;
  plan jsonb;
  receipt jsonb;
  breakdown jsonb;
  rev int;
begin
  perform test_fixture.claims(6,6);
  assert not has_function_privilege('anon','private.sapa_main_event_limit(date)','execute');
  select array_agg(id order by event_id desc) into divisions from public.tournament_divisions where event_id between 960101 and 960112;
  assert cardinality(divisions)=12;
  assert private.native_sapa_award_division('men','2027-12-10',divisions[1])->>'issue' like '%rolling 12-month%';
  for day_of_issue,cap in values (date '2026-12-31',8),(date '2027-01-01',10) loop
    assert public.list_admin_native_sapa_award_divisions('men',day_of_issue,'2026-12-01',day_of_issue)->>'policy'
      =format('sapa_main_best_%s_rolling_12_months',cap);
    perform test_fixture.expect_state(format('select public.review_admin_native_sapa_ranking_edition(%L,%L,%L,%L,%s)',
      'men',day_of_issue,divisions,'Test',18-cap),'22023');
    plan:=private.plan_admin_native_sapa_ranking_edition('men',day_of_issue,divisions[1:2],cap);
    assert plan#>>'{standings,0,points}'='96' and jsonb_array_length(plan->'tieBreaks')=0;
    plan:=public.review_admin_native_sapa_ranking_edition('men',day_of_issue,divisions,'Test',cap);
    assert (plan->>'countedLimit')::int=cap and jsonb_array_length(plan->'tieBreaks')=8;
    assert (plan#>>'{standings,0,points}')::int=120+(cap-1)*48;
    assert (plan#>>'{standings,2,points}')::int=72+(cap-1)*29;
    receipt:=public.confirm_admin_native_sapa_ranking_edition('men',day_of_issue,(plan->>'reviewToken')::uuid,true);
    rev:=(receipt->>'editionRevision')::int;
    assert (select count(*)=8 and bool_and(n=12 and included=cap and smallest>=largest_excluded)
      from (select player_id,count(*) n,count(*) filter(where counted) included,
        min(points) filter(where counted) smallest,max(points) filter(where not counted) largest_excluded
        from private.native_ranking_breakdown_rows where category='men' and edition_revision=rev group by player_id) s);
    -- Point the public reader at this synthetic edition within the rollback.
    insert into private.native_sapa_public_editions(category,edition_revision,breakdown_revision,actor_id,session_id,review_key)
      values ('men',rev,1,auth.uid(),test_fixture.session(6),repeat('a',64))
      on conflict(category) do update set edition_revision=excluded.edition_revision;
    breakdown:=public.get_public_native_ranking_breakdown('men','960001',rev);
    assert jsonb_array_length(breakdown->'rows')=12 and (breakdown->>'points')::int=120+(cap-1)*48;
    assert (select count(*)=cap and bool_and((r->>'eventId')::int<=960101+cap and r->>'eventId'<>'960102')
      from jsonb_array_elements(breakdown->'rows') r where (r->>'counted')::boolean);
  end loop;
end $$;
\echo SAPA best 8 and best 10 review, publication and public breakdown passed.
