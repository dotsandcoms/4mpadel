\set ON_ERROR_STOP on
do $$ begin
  assert (select evidence from paid_full_test.before)=paid_full_test.nationals_evidence(),
    'The combined path changed the existing tournament roster, scores or official points';
  assert (select jsonb_array_length(evidence#>'{points,divisions,0,rows}')=94 from paid_full_test.before);
  assert (select to_jsonb(p)=original.receipt and p.xmin::text=original.receipt_version
    from paid_full_test.original_payment original join public.payments p on p.id=original.payment_id),
    'The completed tournament changed the original verified receipt';
  assert (select original.paid_rows=(
      select jsonb_agg(jsonb_build_array(to_jsonb(r),r.xmin::text) order by r.id)
      from public.event_registrations r where r.event_id=original.event_id and r.payment_status='paid')
    from paid_full_test.original_payment original),
    'Draws, scheduling or scoring changed the verified pair';
end $$;
\echo PASS: the original receipt, paid pair and 94 existing signed-out Nationals awards are unchanged
