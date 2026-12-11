\set ON_ERROR_STOP on
do $$
begin
    if current_database() <> 'fourm_admin_host_division_move_test'
      or to_regprocedure('public.confirm_host_division_move(bigint,uuid,uuid[],uuid,text)') is null
      or to_regprocedure('private.worker_write()') is null then
        raise exception 'Run this after the reviewed organiser move and balance fixtures in their disposable database.';
    end if;
end $$;

create table if not exists public.draw_entries(id uuid primary key default gen_random_uuid(),draw_id uuid references public.draws,
  source_registration_id uuid references public.event_registrations,player_two_name text);
create table public.tournament_confirmations(event_id bigint,division_id uuid primary key,players_confirmed_at timestamptz,
  players_fingerprint text,revision integer,review jsonb);
create function public.tm_player_fingerprint(p_division uuid) returns text language sql stable as $$
    select md5(coalesce(jsonb_agg(to_jsonb(r) order by r.id)::text,'[]'))
    from public.event_registrations r where r.division_id = p_division
$$;
\ir ../supabase/migrations/20261209095530_reviewed_host_registration_withdrawal.sql

begin;
insert into public.calendar(id,event_status,organisation_id,event_name,registration_closes_at) values
  (920,'active','41000000-0000-4000-8000-000000000001','Synthetic Withdrawal Open',now()-interval '1 day'),
  (921,'active','41000000-0000-4000-8000-000000000001','Synthetic Withdrawal Funds',now()-interval '1 day');
insert into public.tournament_divisions(id,event_id,name,entry_fee) values
  (md5('withdrawal-920')::uuid,920,'Open',600),(md5('withdrawal-921')::uuid,921,'Open',600);
insert into public.event_registrations(id,event_id,division_id,division,email,full_name,partner_email,partner_name,payment_status) values
  (md5('withdrawal-one')::uuid,920,md5('withdrawal-920')::uuid,'Open','withdrawal-one@example.invalid','Withdraw One','withdrawal-two@example.invalid','Withdraw Two','pending'),
  (md5('withdrawal-two')::uuid,920,md5('withdrawal-920')::uuid,'Open','withdrawal-two@example.invalid','Withdraw Two','withdrawal-one@example.invalid','Withdraw One','pending'),
  (md5('withdrawal-remaining')::uuid,920,md5('withdrawal-920')::uuid,'Open','withdrawal-remaining@example.invalid','Unaffected Player',null,null,'pending'),
  (md5('withdrawal-cash')::uuid,921,md5('withdrawal-921')::uuid,'Open','withdrawal-cash@example.invalid','Cash Player',null,null,'paid'),
  (md5('withdrawal-gateway')::uuid,921,md5('withdrawal-921')::uuid,'Open','withdrawal-gateway@example.invalid','Gateway Player',null,null,'paid');
insert into public.draws(id,event_id,division_id,status,generated_at) values
  (md5('withdrawal-draw')::uuid,920,md5('withdrawal-920')::uuid,'draft',now()-interval '1 hour');
insert into public.draw_entries(draw_id,source_registration_id,player_two_name)
  values(md5('withdrawal-draw')::uuid,md5('withdrawal-one')::uuid,'Withdraw Two');
insert into public.payments(id,event_id,amount,reference,payment_method,metadata) values
  (md5('withdrawal-cash-payment')::uuid,921,600,'MANUAL-WITHDRAWAL','cash',jsonb_build_object(
    'source','manual_event_admin','registration_id',md5('withdrawal-cash')::uuid,'division','Open','email','withdrawal-cash@example.invalid')),
  (md5('withdrawal-gateway-payment')::uuid,921,600,'GATEWAY-WITHDRAWAL','paystack',jsonb_build_object(
    'source','manual_event','covers',jsonb_build_array(jsonb_build_object('type','entry','email','withdrawal-gateway@example.invalid','division','Open'))));

create function pg_temp.expect_withdrawal_failure(command text, expected text) returns void language plpgsql as $$
begin
    begin execute command; exception when others then
      if sqlstate is not distinct from expected then return; end if;
      raise;
    end;
    raise exception 'Expected withdrawal SQL state %',expected;
end $$;
create function pg_temp.host_withdrawal_actor() returns void language sql as $$
    select set_config('request.jwt.claims','{"sub":"31000000-0000-4000-8000-000000000001","email":"host@example.invalid","session_id":"32000000-0000-4000-8000-000000000001"}',true)
$$;
create temporary table withdrawal_tokens(mode text primary key,token text,receipt jsonb);
grant select,insert on withdrawal_tokens to authenticated;

do $$
declare
    org constant uuid := '41000000-0000-4000-8000-000000000001';
    ids constant uuid[] := array[md5('withdrawal-one')::uuid,md5('withdrawal-two')::uuid];
    cash_ids constant uuid[] := array[md5('withdrawal-cash')::uuid];
    gateway_ids constant uuid[] := array[md5('withdrawal-gateway')::uuid];
    reviewed jsonb; confirmed jsonb; token text;
begin
    assert not has_table_privilege('authenticated','private.host_registration_withdrawals','select');
    assert not has_function_privilege('authenticated','public.claim_host_registration_withdrawal_refunds(text,uuid)','execute');
    assert not has_function_privilege('anon','public.review_host_registration_withdrawal(uuid,bigint,uuid[],text)','execute');
    set local role authenticated;
    perform set_config('request.jwt.claims','{"sub":"31000000-0000-4000-8000-000000000004","email":"viewer@example.invalid","session_id":"32000000-0000-4000-8000-000000000004"}',true);
    assert not public.host_registration_withdrawal_available(920,org);
    perform pg_temp.expect_withdrawal_failure(format('select public.review_host_registration_withdrawal(%L,920,%L,%L)',org,ids,'no_refund'),'42501');
    perform pg_temp.host_withdrawal_actor();
    assert public.host_registration_withdrawal_available(920,org);
    assert not public.host_registration_withdrawal_available(202,org);
    perform pg_temp.expect_withdrawal_failure(format('select public.review_host_registration_withdrawal(%L,920,%L,%L)',org,ids[1:1],'refund'),'40001');
    reviewed := public.review_host_registration_withdrawal(org,920,ids,'no_refund');
    assert reviewed->>'eventId' = '920' and reviewed->>'mode' = 'no_refund' and jsonb_array_length(reviewed->'entries') = 2;
    assert not reviewed ? 'privateEntries' and not (reviewed->'entries'->0) ? 'email';
    token := reviewed->>'reviewToken';
    reset role;
    update public.event_registrations set payment_status = 'paid' where id = ids[2];
    set local role authenticated;
    perform pg_temp.expect_withdrawal_failure(format('select public.confirm_host_registration_withdrawal(%L,920,%L,%L,%L)',org,ids,'no_refund',token),'40001');
    assert (select count(*) = 2 from public.event_registrations where id = any(ids) and status = 'registered');
    reviewed := public.review_host_registration_withdrawal(org,920,ids,'no_refund');
    token := reviewed->>'reviewToken';
    confirmed := public.confirm_host_registration_withdrawal(org,920,ids,'no_refund',token);
    assert confirmed->>'state' = 'completed' and confirmed->'entries' = to_jsonb(ids) and confirmed->>'totalRefunded' = '0';
    assert public.confirm_host_registration_withdrawal(org,920,ids,'no_refund',token) = confirmed;
    assert (select count(*) = 2 from public.event_registrations where id = any(ids) and status = 'withdrawn');
    assert (select status = 'registered' from public.event_registrations where id = md5('withdrawal-remaining')::uuid);
    reviewed := public.review_host_registration_withdrawal(org,921,cash_ids,'cash_refund');
    confirmed := public.confirm_host_registration_withdrawal(org,921,cash_ids,'cash_refund',reviewed->>'reviewToken');
    assert confirmed->>'state' = 'processing';
    insert into withdrawal_tokens values ('cash_refund',reviewed->>'reviewToken',confirmed);
    reviewed := public.review_host_registration_withdrawal(org,921,gateway_ids,'refund');
    reset role;
    update public.payments set amount = 599 where id = md5('withdrawal-gateway-payment')::uuid;
    set local role authenticated;
    perform pg_temp.expect_withdrawal_failure(format('select public.confirm_host_registration_withdrawal(%L,921,%L,%L,%L)',org,gateway_ids,'refund',reviewed->>'reviewToken'),'40001');
    reviewed := public.review_host_registration_withdrawal(org,921,gateway_ids,'refund');
    confirmed := public.confirm_host_registration_withdrawal(org,921,gateway_ids,'refund',reviewed->>'reviewToken');
    assert confirmed->>'state' = 'processing';
    insert into withdrawal_tokens values ('refund',reviewed->>'reviewToken',confirmed);
    reset role;
end $$;

do $$
begin
    assert (select scoring_rules->>'host_registration_withdrawal_roster_stale' = 'true' from public.draws where id = md5('withdrawal-draw')::uuid);
    update public.draws set generated_at = clock_timestamp(),scoring_rules = '{}' where id = md5('withdrawal-draw')::uuid;
    perform pg_temp.expect_withdrawal_failure($q$update public.draws set status='published' where id=md5('withdrawal-draw')::uuid$q$,'40001');
    delete from public.draw_entries where draw_id = md5('withdrawal-draw')::uuid;
    insert into public.draw_entries(draw_id,source_registration_id) values(md5('withdrawal-draw')::uuid,md5('withdrawal-remaining')::uuid);
    update public.draws set status = 'published' where id = md5('withdrawal-draw')::uuid;
    assert (select not scoring_rules ? 'host_registration_withdrawal_roster_stale' from public.draws where id = md5('withdrawal-draw')::uuid);
end $$;

do $$
declare
    draft constant uuid := md5('moved-into-draw')::uuid;
    original constant uuid := md5('withdrawal-remaining')::uuid;
    arrival constant uuid := md5('withdrawal-arrival')::uuid;
    division constant uuid := md5('withdrawal-920')::uuid;
    publish constant text := $q$update public.draws set status='published' where id=md5('moved-into-draw')::uuid$q$;
begin
    insert into public.draws(id,event_id,division_id,status,generated_at) values(draft,920,division,'draft',now());
    insert into public.draw_entries(draw_id,source_registration_id) values(draft,original);
    insert into public.tournament_confirmations values(920,division,now(),public.tm_player_fingerprint(division),2,'{"excluded":[]}');
    update public.draws set scoring_rules = '{"host_division_move_roster_stale":true,"preparation_revision":2}' where id = draft;
    insert into public.event_registrations(id,event_id,division_id,division,email,full_name,payment_status)
        values(arrival,920,division,'Open','arrival@example.invalid','New Entrant','paid');
    delete from public.draw_entries where draw_id = draft;
    insert into public.draw_entries(draw_id,source_registration_id) values(draft,original);
    update public.draws set generated_at = clock_timestamp(),scoring_rules = '{"preparation_revision":2}' where id = draft;
    perform pg_temp.expect_withdrawal_failure(publish,'40001');
    update public.tournament_confirmations c set players_fingerprint=public.tm_player_fingerprint(c.division_id) where c.division_id = division;
    perform pg_temp.expect_withdrawal_failure(publish,'40001');
    update public.tournament_confirmations c set review=jsonb_build_object('excluded',jsonb_build_array(arrival)) where c.division_id = division;
    execute publish;
    assert (select not scoring_rules ? 'host_division_move_roster_stale' from public.draws where id = draft);
end $$;

do $$
declare
    actor constant uuid := '31000000-0000-4000-8000-000000000001';
    token text;
    claim jsonb;
    finished jsonb;
begin
    select t.token into token from withdrawal_tokens t where mode = 'cash_refund';
    perform set_config('request.jwt.claims','{"role":"service_role"}',true);
    claim := public.claim_host_registration_withdrawal_refunds(token,actor);
    assert claim->>'mode' = 'cash_refund' and claim#>>'{entries,0,id}' = md5('withdrawal-cash')::uuid::text;
    assert public.claim_host_registration_withdrawal_refunds(token,actor) is null;
    finished := public.finish_host_registration_withdrawal_refunds(token,actor,'needs_review',0,'["Finance review"]');
    assert finished->>'state' = 'needs_review';
    assert exists(select from public.event_activity_log where action = 'admin.withdrawal_refund_review'
      and details->>'operation_id' = claim->>'operationId' and details->>'state' = 'needs_review');
    select t.token into token from withdrawal_tokens t where mode = 'refund';
    claim := public.claim_host_registration_withdrawal_refunds(token,actor);
    assert claim->>'mode' = 'refund' and public.claim_host_registration_withdrawal_refunds(token,actor) is null;
    insert into public.payment_refunds(payment_id,event_registration_id,paystack_reference,amount,status,metadata)
      values(md5('withdrawal-gateway-payment')::uuid,md5('withdrawal-gateway')::uuid,'GATEWAY-WITHDRAWAL',600,'processing',
        jsonb_build_object('host_withdrawal_operation_id',claim->>'operationId','method','paystack'));
    finished := public.finish_host_registration_withdrawal_refunds(token,actor,'processing',0,'[]');
    assert finished->>'state' = 'processing';
    update public.payment_refunds set status = 'processed' where metadata->>'host_withdrawal_operation_id' = claim->>'operationId';
    perform pg_temp.host_withdrawal_actor();
    finished := public.confirm_host_registration_withdrawal('41000000-0000-4000-8000-000000000001',921,
      array[md5('withdrawal-gateway')::uuid],'refund',token);
    assert finished->>'state' = 'completed' and finished->>'totalRefunded' = '600';
end $$;
rollback;
\echo 'Reviewed organiser withdrawals commit the exact roster once, preserve draw readiness and reconcile the saved refund receipt.'
