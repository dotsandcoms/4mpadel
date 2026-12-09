-- A verified gateway charge can still require registration review. An
-- already-paid entry is not proof that this particular charge was reconciled.
do $handover_payment_review$
declare
  definition text:=pg_get_functiondef('private.external_competition_handover_state(bigint,text,jsonb)'::regprocedure);
  anchor constant text:=$sql$case when nullif(p.metadata->>'participant_id','') is not null then not exists ($sql$;
  anchor_at integer:=strpos(definition,anchor);
begin
  if to_regprocedure('private.competition_handover_payment_metadata(public.payments)') is null
    or anchor_at=0 or strpos(substr(definition,anchor_at+length(anchor)),anchor)>0 then
    raise exception 'Could not identify the exact external handover payment review.';
  end if;
  execute replace(definition,anchor,
    $sql$case when p.metadata->>'registration_review_required'='true' then true
        when nullif(p.metadata->>'participant_id','') is not null then not exists ($sql$);
end
$handover_payment_review$;
