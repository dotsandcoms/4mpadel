-- The handoff itself uses fresh psql sessions. Save the disposable fixture's
-- expected scope and record versions so the script gets its own transaction.
create schema paid_handoff_fixture;
create table paid_handoff_fixture.scope as table paid_fixture;
create table paid_handoff_fixture.registration_ids as select id from public.event_registrations;

create function paid_handoff_fixture.preserved_records() returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object(
  'registrations',(select jsonb_agg(jsonb_build_array(to_jsonb(r),r.xmin::text) order by r.id)
    from public.event_registrations r
    where exists(select from paid_handoff_fixture.registration_ids original where original.id=r.id)
      or r.event_id is distinct from (select event_id from paid_handoff_fixture.scope)),
  'payments',(select jsonb_agg(jsonb_build_array(to_jsonb(p),p.xmin::text) order by p.id) from public.payments p),
  'aliases',(select jsonb_agg(jsonb_build_array(to_jsonb(a),a.xmin::text) order by a.app_reference) from private.native_checkout_references a),
  'quotes',(select jsonb_agg(jsonb_build_array(to_jsonb(q),q.xmin::text) order by q.payment_id) from private.event_checkout_security_quotes q),
  'holds',(select jsonb_agg(jsonb_build_array(to_jsonb(h),h.xmin::text) order by h.id) from private.event_checkout_holds h),
  'code',(select jsonb_agg(jsonb_build_array(to_jsonb(s),s.xmin::text) order by s.event_id) from public.event_access_settings s),
  'grants',(select jsonb_agg(jsonb_build_array(to_jsonb(g),g.xmin::text) order by g.id) from public.event_access_grants g),
  'players',(select jsonb_agg(jsonb_build_array(to_jsonb(p),p.xmin::text) order by p.id) from public.players p),
  'licences',(select jsonb_agg(jsonb_build_array(to_jsonb(l),l.xmin::text) order by l.player_id,l.season_year) from public.annual_licenses l),
  'draws',(select jsonb_agg(jsonb_build_array(to_jsonb(d),d.xmin::text) order by d.id) from public.draws d),
  'other_events',(select jsonb_agg(jsonb_build_array(to_jsonb(c),c.xmin::text) order by c.id)
    from public.calendar c where c.id<>(select event_id from paid_handoff_fixture.scope)),
  'other_divisions',(select jsonb_agg(jsonb_build_array(to_jsonb(d),d.xmin::text) order by d.id)
    from public.tournament_divisions d where d.id<>(select division_id from paid_handoff_fixture.scope))
 )
$$;

create function paid_handoff_fixture.all_records() returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object(
  'protected',paid_handoff_fixture.preserved_records(),
  'fixture_event',(select jsonb_build_array(to_jsonb(c),c.xmin::text) from public.calendar c
    where c.id=(select event_id from paid_handoff_fixture.scope)),
  'fixture_division',(select jsonb_build_array(to_jsonb(d),d.xmin::text) from public.tournament_divisions d
    where d.id=(select division_id from paid_handoff_fixture.scope)),
  'fixture_roster',(select jsonb_agg(jsonb_build_array(to_jsonb(r),r.xmin::text) order by r.id)
    from public.event_registrations r where r.event_id=(select event_id from paid_handoff_fixture.scope))
 )
$$;

create table paid_handoff_fixture.before as
select paid_handoff_fixture.preserved_records() as protected,
 to_jsonb(c)-array['registration_access','registration_closes_at','allow_payments_after_close'] as calendar,
 to_jsonb(d)-'entries_close_at' as division
from paid_handoff_fixture.scope f join public.calendar c on c.id=f.event_id join public.tournament_divisions d on d.id=f.division_id;
