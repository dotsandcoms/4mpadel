-- Run inside the dashboard fixture transaction, with its paid Full and temporary sales.
savepoint sapa_payment_fixture;
select pg_temp.expect((
  select m->>'new_full' = '1' and m->>'renewals' = '1' and m->>'total' = '2'
    and m->>'due_cents' = '40000' and m->'license_years'->0->>'license_year' = '2027'
  from jsonb_array_elements(sapa_license_reconciliation(2026)->'months') m
  where m->>'month' = to_char(license_today(), 'YYYY-MM-01')
), 'SAPA separates new and renewed Full sales by purchase month, excluding temporary and free licenses');
select pg_temp.expect(
  coalesce((select sum((m->>'refunded')::integer)
    from jsonb_array_elements(sapa_license_reconciliation(2026)->'months') m), 0) = 0,
  'the temporary refund does not leak into the SAPA report'
);
select pg_temp.expect(not has_function_privilege('anon', 'public.sapa_license_reconciliation(integer)', 'execute'),
  'anonymous clients cannot read SAPA reconciliation');
select pg_temp.expect(not has_table_privilege('authenticated', 'public.sapa_license_payments', 'select'),
  'authenticated clients cannot read the payment table directly');

set local role authenticated;
select record_sapa_license_payment(
  '00000000-0000-0000-0000-000000000040', license_today(), 45000, ' SAPA bank reference ',
  jsonb_build_array(
    jsonb_build_object('purchase_month', to_char(license_today(), 'YYYY-MM-01'), 'amount_cents', 40000),
    jsonb_build_object('purchase_month', '2026-02-01', 'amount_cents', 5000)
  )
);
select record_sapa_license_payment(
  '00000000-0000-0000-0000-000000000040', license_today(), 45000, 'SAPA bank reference',
  jsonb_build_array(
    jsonb_build_object('purchase_month', '2026-02-01', 'amount_cents', 5000),
    jsonb_build_object('purchase_month', to_char(license_today(), 'YYYY-MM-01'), 'amount_cents', 40000)
  )
);
select pg_temp.expect((
  select m->>'paid_cents' = '40000' and m->>'balance_cents' = '0'
  from jsonb_array_elements(sapa_license_reconciliation(2026)->'months') m
  where m->>'month' = to_char(license_today(), 'YYYY-MM-01')
), 'a saved allocation reconciles only the corresponding purchase month');
select pg_temp.expect((
  select m->>'paid_cents' = '5000' and m->>'balance_cents' = '-5000'
  from jsonb_array_elements(sapa_license_reconciliation(2026)->'months') m where m->>'month' = '2026-02-01'
), 'an amount applied to a different month stays visible as a credit');
select pg_temp.expect((
  select count(*) = 1 and bool_and(p->>'amount_cents' = '45000' and p->>'bank_reference' = 'SAPA bank reference'
    and jsonb_array_length(p->'allocations') = 2)
  from jsonb_array_elements(sapa_license_reconciliation(2026)->'payments') p
), 'one bank transfer is recorded once, even if retried with reordered allocations');

do $$begin
  begin
    perform record_sapa_license_payment(
      '00000000-0000-0000-0000-000000000041', license_today(), 6000, null,
      '[{"purchase_month":"2026-02-01","amount_cents":5000}]');
    raise exception 'An unbalanced payment was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform record_sapa_license_payment(
      '00000000-0000-0000-0000-000000000040', license_today(), 6000, null,
      '[{"purchase_month":"2026-02-01","amount_cents":6000}]');
    raise exception 'The wrong payload could reuse a previously saved transaction ID';
  exception when unique_violation then null;
  end;
end $$;
select pg_temp.expect(jsonb_array_length(sapa_license_reconciliation(2026)->'payments') = 1,
  'invalid or conflicting payment attempts leave the ledger unchanged');

set test.email='new@test.test';
do $$begin
  begin perform sapa_license_reconciliation(2026); raise exception 'Non-admin read succeeded';
  exception when insufficient_privilege then null; end;
  begin
    perform record_sapa_license_payment(
      '00000000-0000-0000-0000-000000000042', license_today(), 1000, null,
      '[{"purchase_month":"2026-02-01","amount_cents":1000}]');
    raise exception 'Non-admin write succeeded';
  exception when insufficient_privilege then null; end;
end $$;
rollback to sapa_payment_fixture;
