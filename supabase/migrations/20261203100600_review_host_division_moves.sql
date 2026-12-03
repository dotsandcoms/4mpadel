-- Review and move registrations through an exact approved host scope without
-- exposing payment records or the legacy administration permissions.
create function private.host_division_move_actor(p_event bigint,p_organisation uuid,p_lock boolean)
returns public.calendar language plpgsql security definer set search_path='' as $$
declare v_event public.calendar;
begin
  if p_event is null or p_event<=0 or p_organisation is null then
    raise exception 'Choose the exact event and its host organisation.' using errcode='22023';
  end if;
  if auth.uid() is null or private.permission_actor_active() is distinct from true then
    raise exception 'An active organiser session is required.' using errcode='42501';
  end if;

  if p_lock then
    perform 1 from public.organisations o join public.organisation_members m on m.organisation_id=o.id
      where o.id=p_organisation and o.status='approved' and m.role in ('owner','admin')
        and lower(btrim(m.user_email))=lower(btrim(auth.email())) for share of o,m;
  else
    perform 1 from public.organisations o join public.organisation_members m on m.organisation_id=o.id
      where o.id=p_organisation and o.status='approved' and m.role in ('owner','admin')
        and lower(btrim(m.user_email))=lower(btrim(auth.email()));
  end if;
  if not found then
    raise exception 'Current owner or administrator access to the approved host organisation is required.' using errcode='42501';
  end if;

  if p_lock then
    select * into v_event from public.calendar where id=p_event and organisation_id=p_organisation for update;
  else
    select * into v_event from public.calendar where id=p_event and organisation_id=p_organisation;
  end if;
  if v_event.id is null then
    raise exception 'The event is outside the reviewed organisation.' using errcode='42501';
  end if;
  return v_event;
end $$;

-- The historic draw tables do not carry the same lifecycle columns as the
-- native workspace. A saved legacy draw with no draft marker is public.
create function private.host_division_move_assert_unpublished(
  p_event public.calendar,p_divisions uuid[],p_entries uuid[]
) returns void language plpgsql security definer set search_path='' as $$
declare v_link jsonb; v_provider text;
begin
  perform 1 from public.draws d where d.event_id=p_event.id and d.division_id=any(p_divisions) order by d.id for update;
  perform 1 from public.draw_matches m join public.draws d on d.id=m.draw_id
    where d.event_id=p_event.id and d.division_id=any(p_divisions) order by m.id for update of m;
  perform 1 from public.tournament_draws d where d.division_id=any(p_divisions) order by d.id for update;
  perform 1 from public.tournament_matches m where m.division_id=any(p_divisions) order by m.id for update;
  perform 1 from public.tournament_schedules where event_id=p_event.id for update;
  if exists (
    select 1 from public.draws d where d.event_id=p_event.id and d.division_id=any(p_divisions)
      and (d.status in ('published','in_progress','completed') or d.published_at is not null or d.completed_at is not null)
  ) or exists (
    select 1 from public.tournament_finalisations f where f.event_id=p_event.id and f.division_id=any(p_divisions)
  ) or exists (
    select 1 from public.tournament_draws d where d.division_id=any(p_divisions)
      and (d.metadata->>'published_at' is not null or d.metadata->>'is_published'='true'
        or coalesce(d.metadata->>'status','')<>'draft')
  ) then
    raise exception 'An affected division has a published draw or final results. Use the draw correction workflow.' using errcode='40001';
  end if;

  if exists (
    select 1 from public.tournament_matches m where m.division_id=any(p_divisions)
      and (m.scheduled_time is not null or nullif(btrim(m.score),'') is not null or m.winner_reg_id is not null
        or lower(coalesce(m.status,'')) in ('scheduled','in_progress','played','completed','finished','walkover','retired')
        or m.team_1_reg_id=any(p_entries) or m.team_2_reg_id=any(p_entries))
  ) or exists (
    select 1 from public.draw_matches m join public.draws d on d.id=m.draw_id
      where d.event_id=p_event.id and d.division_id=any(p_divisions)
      and (m.scheduled_start is not null or m.scheduled_end is not null
        or (m.entry_one_id is not null and m.entry_two_id is not null
          and (m.status not in ('pending','scheduled') or m.result_type is not null or m.winner_entry_id is not null))
        or exists(select 1 from public.draw_match_sets s where s.match_id=m.id))
  ) or exists (
    select 1 from public.draws d cross join lateral jsonb_array_elements(
      case when jsonb_typeof(d.scoring_rules#>'{americano,fixtures}')='array'
        then d.scoring_rules#>'{americano,fixtures}' else '[]'::jsonb end
    ) f where d.event_id=p_event.id and d.division_id=any(p_divisions)
      and (f->>'scheduled_start' is not null or f->>'scheduled_end' is not null or f->>'score' is not null)
  ) or exists (
    select 1 from private.host_rotation_draft_schedules r join public.draws d on d.id=r.draw_id
      where d.event_id=p_event.id and d.division_id=any(p_divisions) and r.bookings<>'[]'::jsonb
  ) or exists (
    select 1 from public.tournament_schedules s where s.event_id=p_event.id
      and (exists(
        select 1 from public.draw_matches m join public.draws d on d.id=m.draw_id
        where d.event_id=p_event.id and d.division_id=any(p_divisions) and s.published_assignments ? m.id::text
      ) or (s.status='published' and exists(
        select 1 from jsonb_array_elements(s.fixtures) f where exists(
          select 1 from public.tournament_divisions v where v.id=any(p_divisions) and v.id::text=f->>'division_id'
        ) or exists(
          select 1 from public.draws d where d.event_id=p_event.id and d.division_id=any(p_divisions) and d.id::text=f->>'draw_id'
        )
      )))
  ) then
    raise exception 'An affected division has booked fixtures, recorded scores or a published timetable. Review its draw and courts first.' using errcode='40001';
  end if;

  v_link:=private.admin_migration_event_link(p_event.rankedin_id::text,p_event.rankedin_url,p_event.is_league,p_event.is_quick_event);
  v_provider:=v_link->>'providerId';
  if v_link->>'conflict'='true' then
    raise exception 'Review the event’s conflicting provider link before moving entries.' using errcode='40001';
  end if;
  if v_provider is not null and private.event_handover_has_provider_publication(p_event.id,v_provider) then
    raise exception 'The linked tournament already has published competition records.' using errcode='40001';
  end if;
end $$;

create function private.host_division_move_review(
  p_event bigint,p_organisation uuid,p_entries uuid[],p_target uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_event public.calendar;
  v_first public.event_registrations;
  v_source public.tournament_divisions;
  v_target public.tournament_divisions;
  v_source_id uuid;
  v_source_fee numeric;
  v_target_fee numeric;
  v_division uuid;
  v_entries jsonb;
  v_visible_entries jsonb;
  v_versions jsonb;
  v_drafts jsonb;
  v_emails text[];
  v_partners text[];
  v_selected bigint;
  v_matching bigint;
  v_token text;
begin
  if p_target is null or p_entries is null or array_ndims(p_entries) is distinct from 1
    or array_lower(p_entries,1) is distinct from 1 or cardinality(p_entries) not between 1 and 2
    or array_position(p_entries,null) is not null
    or cardinality(p_entries)<>(select count(distinct id) from unnest(p_entries) id) then
    raise exception 'Choose one solo entry or both registrations of one linked team.' using errcode='22023';
  end if;

  v_event:=private.host_division_move_actor(p_event,p_organisation,false);
  select * into v_first from public.event_registrations where event_id=p_event and id=p_entries[1];
  if not found then raise exception 'The selected entry is no longer part of this event.' using errcode='40001'; end if;
  if v_first.division_id is null then
    select count(*),(array_agg(id order by id))[1] into v_matching,v_source_id
    from public.tournament_divisions where event_id=p_event and name=v_first.division;
    if v_matching<>1 then
      raise exception 'Resolve the legacy entry to one exact source division first.' using errcode='40001';
    end if;
  else
    v_source_id:=v_first.division_id;
  end if;
  if v_source_id=p_target then
    raise exception 'Choose a different division for this move.' using errcode='22023';
  end if;

  -- Coordinate with Tournament Manager and the legacy draw generators before
  -- taking the Calendar lock used by checkout, capacity and the installed move.
  perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
  for v_division in select id from unnest(array[v_source_id,p_target]) ids(id) order by id loop
    perform pg_advisory_xact_lock(hashtextextended(v_division::text,0));
  end loop;
  perform pg_advisory_xact_lock(hashtextextended('draw-courts:'||p_event,0));
  v_event:=private.host_division_move_actor(p_event,p_organisation,true);
  if v_event.is_manual is distinct from true or v_event.is_league is true or v_event.cancelled_at is not null
    or v_event.event_status in ('cancelled','canceled','withdrawn','completed','finished')
    or exists(select 1 from private.native_team_leagues where event_id=p_event)
    or exists(select 1 from private.native_club_leagues where event_id=p_event) then
    raise exception 'Choose an active 4M tournament with standard divisions.' using errcode='40001';
  end if;
  perform 1 from public.tournament_divisions where event_id=p_event and id=any(array[v_source_id,p_target])
    order by id for update;
  select * into v_source from public.tournament_divisions where event_id=p_event and id=v_source_id;
  select * into v_target from public.tournament_divisions where event_id=p_event and id=p_target;
  if v_source.id is null or v_target.id is null or v_source.is_active is false or v_target.is_active is false
    or v_source.cancelled_at is not null or v_target.cancelled_at is not null then
    raise exception 'Choose two current divisions in this tournament.' using errcode='40001';
  end if;
  v_source_fee:=coalesce(v_source.entry_fee,0);
  v_target_fee:=coalesce(v_target.entry_fee,0);
  if not (v_source_fee between 0 and 90071992547409.91 and v_target_fee between 0 and 90071992547409.91) then
    raise exception 'Review the saved division fees before moving entries.' using errcode='40001';
  end if;

  perform private.host_division_move_assert_unpublished(v_event,array[v_source_id,p_target],p_entries);
  perform 1 from public.event_registrations where event_id=p_event order by id for update;
  if exists(select 1 from public.event_registrations r where r.event_id=p_event
    and r.id=any(p_entries) and r.division_id is null)
    and (select count(*) from public.tournament_divisions where event_id=p_event and name=v_source.name)<>1 then
    raise exception 'Resolve the legacy entry to one exact source division first.' using errcode='40001';
  end if;

  select count(*),array_agg(lower(btrim(r.email)) order by selected.position),
    array_agg(lower(btrim(coalesce(r.partner_email,''))) order by selected.position),
    jsonb_agg(jsonb_build_array(r.id,r.xmin::text) order by selected.position),
    jsonb_agg(jsonb_build_object('id',r.id,'email',lower(btrim(r.email)),
      'partner_email',lower(btrim(coalesce(r.partner_email,''))),'division',r.division,'division_id',r.division_id,
      'status',r.status,'payment_status',r.payment_status) order by selected.position),
    jsonb_agg(jsonb_build_object('id',r.id,'name',coalesce(nullif(btrim(r.full_name),''),'Player'),
      'status',r.status,'paymentStatus',r.payment_status,'nextPaymentStatus',
      case when v_target_fee>v_source_fee and r.payment_status='paid' then 'pending' else r.payment_status end)
      order by selected.position)
  into v_selected,v_emails,v_partners,v_versions,v_entries,v_visible_entries
  from unnest(p_entries) with ordinality selected(id,position)
  join public.event_registrations r on r.id=selected.id and r.event_id=p_event
  where lower(coalesce(r.status,'')) not in ('withdrawn','cancelled','canceled','removed')
    and nullif(btrim(r.email),'') is not null
    and (r.division_id=v_source_id or (r.division_id is null and r.division=v_source.name));
  if v_selected<>cardinality(p_entries) then
    raise exception 'The reviewed entries changed or do not share one exact source division.' using errcode='40001';
  end if;
  if (v_selected=1 and v_partners[1]<>'') or (v_selected=2 and
      (v_emails[1]=v_emails[2] or v_partners[1]<>v_emails[2] or v_partners[2]<>v_emails[1]))
    or exists (
      select 1 from public.event_registrations r where r.event_id=p_event and not(r.id=any(p_entries))
        and lower(coalesce(r.status,''))<>'withdrawn'
        and (r.division_id=v_source_id or (r.division_id is null and r.division=v_source.name))
        and (lower(btrim(r.email))=any(v_emails) or lower(btrim(r.partner_email))=any(v_emails))
    ) then
    raise exception 'Review the complete reciprocal team before moving these entries.' using errcode='40001';
  end if;
  if exists (
    select 1 from public.event_registrations r where r.event_id=p_event and not(r.id=any(p_entries))
      and lower(coalesce(r.status,''))<>'withdrawn'
      and (r.division_id=p_target or (r.division_id is null and lower(btrim(r.division))=lower(btrim(v_target.name))))
      and (lower(btrim(r.email))=any(v_emails) or lower(btrim(r.partner_email))=any(v_emails))
  ) then
    raise exception 'A moving player already has an entry or reserved place in the target division.' using errcode='40001';
  end if;

  select jsonb_agg(jsonb_build_array(d.id,d.updated_at,d.generated_at) order by d.id) into v_drafts
    from public.draws d where d.event_id=p_event and d.division_id=any(array[v_source_id,p_target]) and d.status='draft';
  v_token:=encode(sha256(convert_to(jsonb_build_array('host-division-move-v1',auth.uid(),p_event,p_organisation,
    v_event.event_status,v_source_id,v_source.name,v_source_fee,p_target,v_target.name,v_target_fee,
    v_entries,v_versions,v_visible_entries,v_drafts)::text,'UTF8')),'hex');

  return jsonb_build_object('scope',jsonb_build_object('eventId',p_event::text,'organisationId',p_organisation::text,
      'source',jsonb_build_object('id',v_source_id::text,'name',v_source.name,'feeCents',round(v_source_fee*100)),
      'target',jsonb_build_object('id',p_target::text,'name',v_target.name,'feeCents',round(v_target_fee*100)),
      'entries',v_visible_entries,'reviewToken',v_token),
    'sourceFee',v_source_fee,'targetFee',v_target_fee,'rawEntries',v_entries);
end $$;

create function public.review_host_division_move(p_event bigint,p_organisation uuid,p_entries uuid[],p_target uuid)
returns jsonb language sql security definer set search_path='' as $$
  select private.host_division_move_review(p_event,p_organisation,p_entries,p_target)->'scope'
$$;

create function public.confirm_host_division_move(
  p_event bigint,p_organisation uuid,p_entries uuid[],p_target uuid,p_review_token text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_review jsonb; v_scope jsonb; v_source uuid; v_expected_entries jsonb;
begin
  if p_review_token is null or p_review_token !~ '^[a-f0-9]{64}$' then
    raise exception 'Review the exact entries and fees before confirming.' using errcode='22023';
  end if;
  v_review:=private.host_division_move_review(p_event,p_organisation,p_entries,p_target);
  v_scope:=v_review->'scope';
  if v_scope->>'reviewToken' is distinct from p_review_token then
    raise exception 'The reviewed entries, divisions, or fees changed. Review the move again.' using errcode='40001';
  end if;
  v_source:=(v_scope#>>'{source,id}')::uuid;
  v_expected_entries:=v_review->'rawEntries';

  perform private.require_host_division_move_checkout_clear(p_event,v_source,p_target,v_review->'rawEntries');
  -- Older reciprocal pairs can mix one canonical division ID with one exact
  -- legacy name. Normalize that one row inside this transaction so the
  -- installed atomic transfer can compare both entries by division ID.
  if cardinality(p_entries)=2
    and exists(select 1 from jsonb_array_elements(v_expected_entries) x where x->>'division_id' is null)
    and exists(select 1 from jsonb_array_elements(v_expected_entries) x where x->>'division_id' is not null) then
    update public.event_registrations set division_id=v_source
      where event_id=p_event and id=any(p_entries) and division_id is null;
    select jsonb_agg(case when value->>'division_id' is null then jsonb_set(value,'{division_id}',to_jsonb(v_source))
      else value end order by position) into v_expected_entries
    from jsonb_array_elements(v_expected_entries) with ordinality entries(value,position);
  end if;

  perform public.admin_reviewed_move_registration_division(p_event,p_target,v_expected_entries,
    (v_review->>'sourceFee')::numeric,(v_review->>'targetFee')::numeric);
  perform private.apply_host_division_move_receipts(p_event,v_source,p_target,p_entries,v_review->'rawEntries');
  perform private.note_host_division_move_balance_review(p_event,p_target,v_review->'rawEntries');
  perform private.queue_host_division_move_emails(p_event,p_organisation,v_source,p_target,p_entries,p_review_token);

  -- Saved private drafts remain available to inspect and regenerate. Their
  -- previous roster cannot be published after moving these registrations.
  update public.draws d set scoring_rules=d.scoring_rules||'{"host_division_move_roster_stale":true}'::jsonb,
    updated_at=clock_timestamp()
    where d.event_id=p_event and d.division_id=any(array[v_source,p_target]) and d.status='draft';
  return v_scope||jsonb_build_object('moved',true);
end $$;

create function private.guard_host_division_move_draft()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if old.scoring_rules->'host_division_move_roster_stale'='true'::jsonb then
    if new.status in ('published','in_progress','completed') or new.published_at is distinct from old.published_at then
      raise exception 'Entries moved divisions. Regenerate this draft with the current roster before publishing.' using errcode='40001';
    end if;
    if new.generated_at is not distinct from old.generated_at or new.generated_at is null then
      new.scoring_rules:=new.scoring_rules||'{"host_division_move_roster_stale":true}'::jsonb;
    end if;
  end if;
  return new;
end $$;
create trigger guard_host_division_move_draft before update of status,published_at,scoring_rules,generated_at on public.draws
  for each row execute function private.guard_host_division_move_draft();

revoke all on function private.host_division_move_actor(bigint,uuid,boolean),
  private.host_division_move_assert_unpublished(public.calendar,uuid[],uuid[]),
  private.host_division_move_review(bigint,uuid,uuid[],uuid),private.guard_host_division_move_draft()
  from public,anon,authenticated,service_role;
revoke all on function public.review_host_division_move(bigint,uuid,uuid[],uuid),
  public.confirm_host_division_move(bigint,uuid,uuid[],uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.review_host_division_move(bigint,uuid,uuid[],uuid),
  public.confirm_host_division_move(bigint,uuid,uuid[],uuid,text) to authenticated;
notify pgrst,'reload schema';
