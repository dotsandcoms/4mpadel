-- Local-only extension for the already completed fictional opt-in event.
savepoint test_enrolled_public_points;
update public.calendar set sapa_status='Major' where id=9951;
select pg_temp.forward_claims(6,'platform@example.test',7) as platform_claims \gset
update public.tournament_divisions v set ranking_tier_id=r.id,ranking_category=1
from public.ranking_tiers r where r.code='major' and v.event_id=9951;
do $$begin
  assert (select ranking_category=1 and ranking_tier_id is not null from public.tournament_divisions where event_id=9951);
end $$;

create temp table bridge_award_context as
select d.event_id,d.division_id,d.id draw_id from public.draws d where d.event_id=9951 and draw_kind='main';
grant select on bridge_award_context to authenticated;
set local role authenticated;
select pg_temp.forward_claims(1,'organiser@example.test',1) as organiser_claims \gset
select pg_temp.schedule_error($$select public.review_admin_native_ranking_awards(event_id,division_id,draw_id,'{}')
   from bridge_award_context$$,'42501');
select pg_temp.forward_claims(6,'platform@example.test',7) as platform_claims \gset
do $$
declare event_row bridge_award_context; review jsonb; receipt jsonb;
begin
  select * into strict event_row from bridge_award_context;
  review:=public.review_admin_native_ranking_awards(event_row.event_id,event_row.division_id,event_row.draw_id,'{}');
  assert review->>'state'='ready',review::text;
  receipt:=public.confirm_admin_native_ranking_awards(event_row.event_id,event_row.division_id,event_row.draw_id,(review->>'reviewToken')::uuid);
  assert receipt->>'awardCount'='4';
  assert receipt=public.confirm_admin_native_ranking_awards(event_row.event_id,event_row.division_id,event_row.draw_id,(review->>'reviewToken')::uuid);
end $$;
reset role;

set local role anon;
do $$begin
  assert jsonb_array_length(public.get_event_points_sheet(9951)#>'{divisions,0,rows}')=4;
  assert (select array_agg((row->>'points')::integer order by (row->>'points')::integer desc)
    from jsonb_array_elements(public.get_event_points_sheet(9951)#>'{divisions,0,rows}') row)
    =array[2600,2600,1560,1560];
  assert (select same_day_points from forward_before)=public.get_event_points_sheet(9981);
end $$;
reset role;
rollback to savepoint test_enrolled_public_points;
\echo PASS: verified staging awards on the same enrolled event and unchanged Nationals public points
