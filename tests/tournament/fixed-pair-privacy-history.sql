-- Fictional historical public roster, from before contacts moved to private storage.
update public.draws
set format='americano',scoring_rules='{
  "americano":{"variant":"individual","rounds":1,"points":24,"courts":1,
    "players":[{"id":"83000000-0000-4000-8000-000000000421","name":"Historical player","email":"historical@example.invalid"}],
    "fixtures":[{"id":"r1-m1","round":1,"court":1,"score":[16,8]}]}}'
where id=test_fixture.draw_object(302);

create temp table historical_americano_baseline as
select public.tm_result_fingerprint(test_fixture.draw_object(202)) result_fingerprint,
  public.tm_source_fingerprint(940032) source_fingerprint;
