-- Run inside sapaRankingPoints.sql. Extend its four-team fixture with the
-- quarterfinals and saved side switches of an eight-team group knockout.
savepoint winner_routes;
do $test$
declare
  draw uuid := (select id from draws where event_id=3);
  final_id uuid;
  playoff_id uuid;
  semi_one uuid;
  semi_two uuid;
  review jsonb;
  blocked text := 'The draw has inconsistent results or advancement. Review the bracket first.';
begin
  assert not has_function_privilege('authenticated','private.plan_admin_native_ranking_awards(uuid,jsonb,boolean)','execute');
  update draws set format='group_knockout' where id=draw;
  update draw_matches set round_number=round_number+1 where draw_id=draw;
  select id into strict final_id from draw_matches where draw_id=draw and round_code='final';
  select id into strict playoff_id from draw_matches where draw_id=draw and stage='placement';
  select id into strict semi_one from draw_matches where draw_id=draw and round_code='semi' and bracket_position=1;
  select id into strict semi_two from draw_matches where draw_id=draw and round_code='semi' and bracket_position=2;
  insert into players(id,name,email) select i,'Player '||i,i||'@example.invalid' from generate_series(5,8) i;
  insert into draw_entries(draw_id,team_name,player_one_id,player_one_name)
    select draw,name,id,name from players where id between 5 and 8;
  insert into draw_matches(draw_id,stage,round_code,round_label,round_number,bracket_position,
      entry_one_id,entry_two_id,winner_entry_id,loser_entry_id,status,result_type,winner_to_match_id,winner_to_slot)
    select draw,'knockout','qf','Quarterfinals',1,q.pos,w.id,l.id,w.id,l.id,'completed','played',q.dest,q.slot
    from (values (1,3,semi_one,2),(2,1,semi_one,1),(3,2,semi_two,1),(4,4,semi_two,2)) q(pos,winner,dest,slot)
    join draw_entries w on w.draw_id=draw and w.player_one_id=q.winner
    join draw_entries l on l.draw_id=draw and l.player_one_id=q.pos+4;
  update draw_matches set winner_to_match_id=final_id,winner_to_slot=3-bracket_position,
      loser_to_match_id=playoff_id,loser_to_slot=bracket_position where id in (semi_one,semi_two);
  update draw_matches set entry_one_id=entry_two_id,entry_two_id=entry_one_id where id=final_id;
  review:=pg_temp.review_draw(3);
  assert review->>'state'='ready' and jsonb_array_length(review->'rows')=8,review::text;
  assert not exists(select from player_ranking_points where event_id=3);

  -- An incorrect destination, a duplicate side, a half-link and a winner
  -- on the wrong side must all fail, even with a complete set of scores.
  update draw_matches set winner_to_match_id=playoff_id where id=semi_one;
  assert pg_temp.review_draw(3)->>'issue'=blocked;
  update draw_matches set winner_to_match_id=final_id,winner_to_slot=1 where id=semi_one;
  assert pg_temp.review_draw(3)->>'issue'=blocked;
  update draw_matches set winner_to_slot=null where id=semi_one;
  assert pg_temp.review_draw(3)->>'issue'=blocked;
  update draw_matches set winner_to_match_id=null,winner_to_slot=null where id in (semi_one,semi_two);
  assert pg_temp.review_draw(3)->>'issue'=blocked;
  update draw_matches set winner_to_match_id=final_id,winner_to_slot=3-bracket_position where id in (semi_one,semi_two);
  update draw_matches set entry_one_id=entry_two_id,entry_two_id=entry_one_id where id=final_id;
  assert pg_temp.review_draw(3)->>'issue'=blocked;
  update draw_matches set entry_one_id=entry_two_id,entry_two_id=entry_one_id where id=final_id;
  update draw_matches set loser_entry_id=null where id=semi_one;
  assert pg_temp.review_draw(3)->>'issue'=blocked;
  update draw_matches set loser_entry_id=entry_two_id where id=semi_one;
  update draw_matches set loser_to_slot=2 where id=semi_one;
  assert pg_temp.review_draw(3)->>'issue' like '%invalid placement playoff%';
  update draw_matches set loser_to_slot=1 where id=semi_one;

  -- Only the explicit confirmation writes points, in finishing order.
  perform pg_temp.award_draw(3,pg_temp.review_draw(3));
  assert (select array_agg(points order by player_id) from player_ranking_points
    where event_id=3 and player_id<=4)=array[200,120,96,72];
  assert (select count(*) from player_ranking_points where event_id=3)=8;
end $test$;
rollback to winner_routes;
