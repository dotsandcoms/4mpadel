-- Shared disposable Nationals data and the real staged organiser draw preparation.
\ir rehearsal-nationals-roster.sql

-- Use the existing organiser APIs to store the same topology as the full reference.
set local role authenticated;
select pg_temp.claims(1, 'organiser@example.test', 1) as auth_fixture \gset
do $$
declare division jsonb;
begin
  for division in select value from nationals_scheduling_fixture, jsonb_array_elements(fixture->'divisions') loop
    perform public.tm_host_draw_preparation(pg_temp.actor_id(101), 9981, 'confirm', jsonb_build_object(
      'p_division', division->>'id', 'p_kind','players', 'p_expected',0, 'p_payload','{}'::jsonb));
    perform public.tm_host_draw_preparation(pg_temp.actor_id(101), 9981, 'confirm', jsonb_build_object(
      'p_division', division->>'id', 'p_kind','format_and_seeds', 'p_expected',1,
      'p_payload',jsonb_build_object('configuration',division->'configuration','seeds',division->'seeds')));
    perform public.tm_host_draw_preparation(pg_temp.actor_id(101), 9981, 'save_draw', jsonb_build_object(
      'p_division',division->>'id','p_expected',3,'p_draw',division->'draft'));
  end loop;
end $$;
reset role;
