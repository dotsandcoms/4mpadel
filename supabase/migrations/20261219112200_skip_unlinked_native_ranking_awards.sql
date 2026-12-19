-- Store the administrator's choice with the reviewed plan so confirmation
-- recomputes the same recipient set against the locked draw and award ledger.
alter table private.admin_native_ranking_award_reviews
  add column skip_unlinked boolean not null default false;

-- Completion readers match each unlinked slot to an exact confirmed receipt.
create function private.confirmed_native_award_skips(p_event bigint,p_division uuid,p_draw uuid)
returns jsonb language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(distinct s.slot),'[]'::jsonb)
  from private.admin_native_ranking_award_reviews r
  cross join lateral jsonb_array_elements(case when jsonb_typeof(r.receipt->'skippedProfiles')='array'
    then r.receipt->'skippedProfiles' else '[]'::jsonb end) s(slot)
  where r.event_id=p_event and r.division_id=p_division and r.draw_id=p_draw
    and r.skip_unlinked and r.confirmed_at is not null
    and r.receipt->'version'='1'::jsonb and r.receipt->>'eventId'=p_event::text
    and r.receipt->>'divisionId'=p_division::text and r.receipt->>'drawId'=p_draw::text
    and r.receipt->>'reviewToken'=r.token::text
    and r.receipt->>'confirmedAt'=to_char(r.confirmed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
$$;

-- Extend the deployed routines after the SAPA pricing and round-robin updates.
-- Retain their completion rules, scope checks and receipt logic on every host.
do $extend_award_review$
declare
  target record;
  edit record;
  definition text;
begin
  for target in select * from (values
    ('planner', 'private.plan_admin_native_ranking_awards(uuid,jsonb)'::regprocedure),
    ('snapshot', 'private.admin_native_ranking_award_snapshot(bigint,uuid,uuid,jsonb)'::regprocedure),
    ('review', 'public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb)'::regprocedure),
    ('confirm', 'public.confirm_admin_native_ranking_awards(bigint,uuid,uuid,uuid)'::regprocedure),
    ('handoff', to_regprocedure('private.tm_rankings_handoff_state(bigint,uuid,uuid)')),
    ('sapa', to_regprocedure('private.native_sapa_award_division(text,date,uuid)'))
  ) as routines(name, signature) loop
    -- Some installations have the award workflow before either reader.
    if target.signature is null then continue; end if;
    definition:=pg_get_functiondef(target.signature);
    for edit in select anchor, replacement from (values
      ('planner', $old$p_overrides jsonb DEFAULT '{}'::jsonb)$old$,
                  $new$p_overrides jsonb, p_skip_unlinked boolean)$new$),
      ('planner', $old$  missing text;$old$,
                  $new$  missing text;
  skipped_profiles jsonb;$new$),
      ('planner', $old$  ), pending as ($old$,
                  $new$  ), eligible_slots as (
    select * from slots where not p_skip_unlinked or id is not null
  ), pending as ($new$),
      ('planner', $old$join slots s on s.entry_id=p.entry_id and not s.recorded$old$,
                  $new$join eligible_slots s on s.entry_id=p.entry_id and not s.recorded$new$),
      ('planner', $old$  (select string_agg(s.name,', ' order by s.entry_id,s.slot) from slots s where s.id is null or s.id<=0),$old$,
                  $new$  (select string_agg(s.name,', ' order by s.entry_id,s.slot) from eligible_slots s where s.id is null or s.id<=0),
  (select coalesce(jsonb_agg(jsonb_build_object('entryId',s.entry_id,'slot',s.slot,'name',s.name)
    order by s.entry_id,s.slot),'[]'::jsonb) from slots s where p_skip_unlinked and s.id is null),$new$),
      ('planner', $old$into proposals,awards,missing,duplicate_players,invalid_override,unresolved,unconfigured;$old$,
                  $new$into proposals,awards,missing,skipped_profiles,duplicate_players,invalid_override,unresolved,unconfigured;$new$),
      ('planner', $old$  if invalid_override then$old$,
                  $new$  if p_skip_unlinked then
    result:=result||jsonb_build_object('skippedProfiles',skipped_profiles);
  end if;
  if invalid_override then$new$),
      ('planner', $old$  return result||jsonb_build_object('state',case when jsonb_array_length(awards)>0 then 'ready' else 'recorded' end,'awards',awards);$old$,
                  $new$  if jsonb_array_length(skipped_profiles)>0 and jsonb_array_length(awards)=0
      and not (skipped_profiles <@ private.confirmed_native_award_skips(draw.event_id,draw.division_id,draw.id)) then
    return result||jsonb_build_object('issue','No linked players are waiting for ranking points in this division.');
  end if;
  return result||jsonb_build_object('state',case when jsonb_array_length(awards)>0 then 'ready' else 'recorded' end,'awards',awards);$new$),
      ('snapshot', $old$p_overrides jsonb)$old$,
                   $new$p_overrides jsonb, p_skip_unlinked boolean)$new$),
      ('snapshot', $old$private.plan_admin_native_ranking_awards(p_draw,p_overrides)$old$,
                   $new$private.plan_admin_native_ranking_awards(p_draw,p_overrides,p_skip_unlinked)$new$),
      ('review', $old$p_overrides jsonb DEFAULT '{}'::jsonb)$old$,
                 $new$p_overrides jsonb, p_skip_unlinked boolean)$new$),
      ('review', $old$or jsonb_typeof(p_overrides) is distinct from 'object' then$old$,
                 $new$or p_skip_unlinked is null or jsonb_typeof(p_overrides) is distinct from 'object' then$new$),
      ('review', $old$private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,p_overrides)$old$,
                 $new$private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,p_overrides,p_skip_unlinked)$new$),
      ('review', $old$actor_id,event_id,division_id,draw_id,overrides,plan_hash,expires_at)$old$,
                 $new$actor_id,event_id,division_id,draw_id,overrides,skip_unlinked,plan_hash,expires_at)$new$),
      ('review', $old$values(actor,p_event,p_division,p_draw,p_overrides,$old$,
                 $new$values(actor,p_event,p_division,p_draw,p_overrides,p_skip_unlinked,$new$),
      ('confirm', $old$private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,review.overrides)$old$,
                  $new$private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,review.overrides,review.skip_unlinked)$new$),
      ('confirm', $old$  update private.admin_native_ranking_award_reviews r set confirmed_at=awarded_at,receipt=saved_receipt$old$,
                  $new$  if review.skip_unlinked then
    saved_receipt:=saved_receipt||jsonb_build_object('skippedProfiles',plan->'skippedProfiles');
  end if;
  update private.admin_native_ranking_award_reviews r set confirmed_at=awarded_at,receipt=saved_receipt$new$),
      ('handoff', $old$    plan jsonb:=private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,'{}'::jsonb);$old$,
                  $new$    plan jsonb:=private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,'{}'::jsonb);
    partial_plan jsonb;$new$),
      ('handoff', $old$    return case plan->>'state'$old$,
                  $new$    if plan->>'state'='blocked' and exists (
      select from jsonb_array_elements(plan->'rows') r(row)
      cross join lateral jsonb_array_elements(r.row->'players') p(player)
      where p.player->'id'='null'::jsonb
    ) then
      partial_plan:=private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,'{}'::jsonb,true);
      if partial_plan->>'state'='recorded' or (partial_plan->>'state'='ready'
          and partial_plan->'skippedProfiles' <@ private.confirmed_native_award_skips(p_event,p_division,p_draw)) then
        plan:=partial_plan;
      end if;
    end if;

    return case plan->>'state'$new$),
      ('sapa', $old$  ), missing_slots as ($old$,
               $new$  ), approved_skips as materialized (
    select private.confirmed_native_award_skips(event.id,p_division,draw.id) slots
  ), missing_slots as ($new$),
      ('sapa', $old$    cross join lateral (values(e.player_one_id),(e.player_two_id)) slots(player_id)
    where slots.player_id is null or slots.player_id<1 or e.player_one_id=e.player_two_id
      or not exists(select from ledger a where a.player_id=slots.player_id and a.reversal_of is null
        and a.config_snapshot->>'entry_id'=e.id::text)$old$,
               $new$    cross join approved_skips skipped
    cross join lateral (values(1,e.player_one_id,e.player_one_name),(2,e.player_two_id,e.player_two_name))
      slots(side,player_id,player_name)
    where case when slots.player_id is null then not (
      skipped.slots @> jsonb_build_array(jsonb_build_object('entryId',e.id,'slot',slots.side,
        'name',coalesce(nullif(btrim(slots.player_name),''),e.team_name))))
      else slots.player_id<1 or e.player_one_id is not distinct from e.player_two_id
        or not exists(select from ledger a where a.player_id=slots.player_id and a.reversal_of is null
          and a.config_snapshot->>'entry_id'=e.id::text)
      end$new$),
      ('sapa', $old$and e.player_one_id>0 and e.player_two_id>0 and e.player_one_id<>e.player_two_id$old$,
               $new$and coalesce(e.player_one_id>0,true) and coalesce(e.player_two_id>0,true)
        and e.player_one_id is distinct from e.player_two_id$new$)
    ) as changes(name, anchor, replacement) where name=target.name loop
      if strpos(definition,edit.anchor)=0 then
        raise exception 'Unexpected ranking award definition for %',target.signature;
      end if;
      definition:=replace(definition,edit.anchor,edit.replacement);
    end loop;
    execute definition;
  end loop;
end $extend_award_review$;

-- The existing callers and in-flight review tokens retain strict behavior.
create or replace function private.plan_admin_native_ranking_awards(p_draw uuid,p_overrides jsonb default '{}')
returns jsonb language sql stable security definer set search_path='' as $$
  select private.plan_admin_native_ranking_awards(p_draw,p_overrides,false);
$$;

create or replace function private.admin_native_ranking_award_snapshot(
  p_event bigint,p_division uuid,p_draw uuid,p_overrides jsonb
) returns jsonb language sql stable set search_path='' as $$
  select private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,p_overrides,false);
$$;

create or replace function public.review_admin_native_ranking_awards(
  p_event bigint,p_division uuid,p_draw uuid,p_overrides jsonb default '{}'
) returns jsonb language sql volatile security definer set search_path='' as $$
  select public.review_admin_native_ranking_awards(p_event,p_division,p_draw,p_overrides,false);
$$;

revoke all on function private.confirmed_native_award_skips(bigint,uuid,uuid),
  private.plan_admin_native_ranking_awards(uuid,jsonb,boolean),
  private.admin_native_ranking_award_snapshot(bigint,uuid,uuid,jsonb,boolean),
  public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.review_admin_native_ranking_awards(bigint,uuid,uuid,jsonb,boolean)
  to authenticated;
notify pgrst,'reload schema';
