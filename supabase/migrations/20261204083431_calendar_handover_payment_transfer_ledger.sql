-- The handover reads the canonical replacement ledger without installing the
-- unrelated replacement feature or rewriting any payment metadata.
do $verified_transfer_ledger$
declare
  ledger regclass := to_regclass('private.verified_payment_entry_transfers');
begin
  if ledger is null then
    create table private.verified_payment_entry_transfers (
      payment_id uuid not null references public.payments(id) on delete cascade,
      registration_id uuid not null,
      cover_position integer not null check (cover_position > 0),
      event_id bigint not null,
      division_id uuid,
      division text,
      email text not null,
      primary key (payment_id,registration_id),
      unique (payment_id,cover_position)
    );
    alter table private.verified_payment_entry_transfers enable row level security;
    revoke all on private.verified_payment_entry_transfers from public,anon,authenticated,service_role;
    ledger := 'private.verified_payment_entry_transfers'::regclass;
  end if;

  if (select relkind='r' and relrowsecurity from pg_class where oid=ledger) is distinct from true
    or (select jsonb_agg(jsonb_build_array(attname,format_type(atttypid,atttypmod),attnotnull) order by attnum)
        from pg_attribute where attrelid=ledger and attnum>0 and not attisdropped) is distinct from
       '[["payment_id","uuid",true],["registration_id","uuid",true],["cover_position","integer",true],["event_id","bigint",true],
         ["division_id","uuid",false],["division","text",false],["email","text",true]]'::jsonb
    or not exists (select from pg_constraint where conrelid=ledger and contype='p' and conkey=array[1,2]::smallint[])
    or not exists (select from pg_constraint where conrelid=ledger and contype='u' and conkey=array[1,3]::smallint[])
    or not exists (
      select from pg_constraint where conrelid=ledger and contype='c' and convalidated
        and conkey=array[3]::smallint[] and pg_get_expr(conbin,conrelid)='(cover_position > 0)')
    or not exists (
      select from pg_constraint where conrelid=ledger and contype='f' and convalidated
        and conkey=array[1]::smallint[] and confrelid='public.payments'::regclass and confdeltype='c'
        and confkey=array[(select attnum from pg_attribute
          where attrelid='public.payments'::regclass and attname='id' and not attisdropped)]::smallint[])
    or exists (
      select from pg_roles where rolname in ('anon','authenticated','service_role')
        and (has_any_column_privilege(oid,ledger,'SELECT,INSERT,UPDATE,REFERENCES')
          or has_table_privilege(oid,ledger,'DELETE,TRUNCATE,TRIGGER'))) then
    raise exception 'The installed payment transfer ledger does not match the reviewed handover contract.' using errcode='55000';
  end if;
end
$verified_transfer_ledger$;
