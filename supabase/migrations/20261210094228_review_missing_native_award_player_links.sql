-- Attach an existing official profile to a named, presently unlinked
-- participant on a completed draw. Ranking confirmation remains separate.
create function private.native_award_missing_profile_slots(
  p_event bigint,p_division uuid,p_draw uuid,p_plan jsonb
) returns table(entry_id uuid,side integer,player_name text,team_name text,registration_id uuid,address text,other_address text)
language sql stable set search_path='' as $$
  select e.id,s.side,s.player_name,e.team_name,r.id,lower(btrim(s.address)),
    lower(btrim(case s.side when 1 then r.partner_email else r.email end))
  from jsonb_array_elements(p_plan->'rows') placed
  join public.draw_entries e on e.id=(placed->>'entry_id')::uuid and e.draw_id=p_draw
  join public.event_registrations r on r.id=e.source_registration_id
    and r.event_id=p_event and r.division_id=p_division
  cross join lateral (values
    (1,e.player_one_id,e.player_one_name,r.full_name,r.email),
    (2,e.player_two_id,e.player_two_name,r.partner_name,r.partner_email)
  ) s(side,player_id,player_name,registered_name,address)
  where s.player_id is null and nullif(btrim(s.player_name),'') is not null
    and nullif(btrim(s.address),'') is not null
    and regexp_replace(lower(btrim(s.player_name)),'[[:space:]]+',' ','g')=
        regexp_replace(lower(btrim(s.registered_name)),'[[:space:]]+',' ','g')
    and lower(coalesce(r.status,'')) not in ('withdrawn','cancelled','canceled')
    and exists (select from jsonb_array_elements(placed->'players') p where p->'id'='null'::jsonb);
$$;

create function private.native_award_profile_candidates(
  p_event bigint,p_division uuid,p_draw uuid,p_address text,p_other_address text
) returns table(player_id bigint,name text,address text,display_detail text)
language sql stable set search_path='' as $$
  with exact as materialized (
    select p.id from public.players p
    where p.approved is true and p.account_type='player' and lower(btrim(p.email))=p_address
  )
  select p.id,p.name,lower(btrim(p.email)),
    '4M player #'||p.id||case when strpos(btrim(p.email),'@')>1 then
      ' · '||left(btrim(p.email),1)||'•••@'||split_part(btrim(p.email),'@',2) else '' end
  from public.players p
  join public.players_public shown on shown.id=p.id
  where p.id>0 and p.approved is true and p.account_type='player'
    and nullif(btrim(p.name),'') is not null and nullif(btrim(p.email),'') is not null
    and lower(btrim(p.email)) is distinct from p_other_address
    and (not exists (select from exact) or p.id in (select id from exact))
    and not exists (select from public.draw_entries e where e.draw_id=p_draw
      and p.id in (e.player_one_id,e.player_two_id))
    and not exists (select from public.player_ranking_points a
      where a.event_id=p_event and a.division_id=p_division and a.player_id=p.id);
$$;

create function private.native_award_profile_link_snapshot(
  p_event bigint,p_division uuid,p_draw uuid,p_entry uuid,p_side integer,p_player bigint,p_reason text
) returns jsonb language plpgsql stable set search_path='' as $$
declare
  plan jsonb:=private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,'{}');
  slot record;
  candidate record;
  token text;
begin
  select * into slot from private.native_award_missing_profile_slots(p_event,p_division,p_draw,plan) s
    where s.entry_id=p_entry and s.side=p_side;
  if not found then
    raise exception 'This player slot or its registration changed. Review the current ranking points again.' using errcode='40001';
  end if;

  select * into candidate from private.native_award_profile_candidates(p_event,p_division,p_draw,slot.address,slot.other_address) p
    where p.player_id=p_player;
  if not found then
    raise exception 'Choose the eligible 4M player for this exact registration slot.' using errcode='40001';
  end if;

  -- The current ledger must still belong to saved players on this draw. Do
  -- not silently create a second award for an orphaned legacy ledger record.
  if exists (
    select from public.player_ranking_points a where a.event_id=p_event and a.division_id=p_division
      and not exists (select from public.draw_entries e where e.draw_id=p_draw and a.player_id in (e.player_one_id,e.player_two_id))
  ) then
    raise exception 'An existing award needs identity review before linking this player.' using errcode='40001';
  end if;

  token:=encode(sha256(convert_to(jsonb_build_array(
    auth.uid(),auth.jwt()->>'session_id',p_event,p_division,p_draw,to_jsonb(slot),to_jsonb(candidate),
    p_reason,plan->'completionEvidence',plan->'rows'
  )::text,'UTF8')),'hex');

  return jsonb_build_object('eventId',p_event::text,'divisionId',p_division,'drawId',p_draw,
    'entryId',p_entry,'side',p_side,'playerName',slot.player_name,'teamName',slot.team_name,
    'player',jsonb_build_object('id',p_player::text,'name',candidate.name,'displayDetail',candidate.display_detail),
    'reason',p_reason,'reviewToken',token);
end;
$$;

create function public.list_admin_native_award_profile_slots(p_event bigint,p_division uuid,p_draw uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  plan jsonb;
begin
  perform private.require_native_ranking_award_admin();
  plan:=private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,'{}');
  return jsonb_build_object('eventId',p_event::text,'divisionId',p_division,'drawId',p_draw,'slots',coalesce((
    select jsonb_agg(jsonb_build_object('entryId',s.entry_id,'side',s.side,
      'playerName',s.player_name,'teamName',s.team_name) order by s.team_name,s.entry_id,s.side)
    from private.native_award_missing_profile_slots(p_event,p_division,p_draw,plan) s
  ),'[]'));
end;
$$;

create function public.search_admin_native_award_profile_players(
  p_event bigint,p_division uuid,p_draw uuid,p_entry uuid,p_side integer,p_query text
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  query text:=lower(btrim(coalesce(p_query,'')));
  plan jsonb;
  slot record;
  players jsonb;
begin
  perform private.require_native_ranking_award_admin();
  if length(query) not between 2 and 254 then
    raise exception 'Enter a player name, email or 4M player ID.' using errcode='22023';
  end if;
  plan:=private.admin_native_ranking_award_snapshot(p_event,p_division,p_draw,'{}');
  select * into slot from private.native_award_missing_profile_slots(p_event,p_division,p_draw,plan) s
    where s.entry_id=p_entry and s.side=p_side;
  if not found then
    raise exception 'This player slot or its registration changed. Review the current ranking points again.' using errcode='40001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id',p.player_id::text,'name',p.name,
    'displayDetail',p.display_detail) order by p.name,p.player_id),'[]') into players
  from (
    select c.player_id,c.name,c.display_detail
    from private.native_award_profile_candidates(p_event,p_division,p_draw,slot.address,slot.other_address) c
    where position(query in lower(c.name))>0 or c.player_id::text=query or c.address=query
    order by c.name,c.player_id limit 12
  ) p;

  return jsonb_build_object('eventId',p_event::text,'divisionId',p_division,'drawId',p_draw,
    'entryId',p_entry,'side',p_side,'players',players);
end;
$$;

create function public.review_admin_native_award_profile_link(
  p_event bigint,p_division uuid,p_draw uuid,p_entry uuid,p_side integer,p_player bigint,p_reason text
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  reason text:=regexp_replace(coalesce(p_reason,''),'^[[:space:]]+|[[:space:]]+$','','g');
begin
  perform private.require_native_ranking_award_admin();
  if length(reason) not between 1 and 500 then
    raise exception 'Enter the record you checked to verify this player.' using errcode='22023';
  end if;
  return private.native_award_profile_link_snapshot(p_event,p_division,p_draw,p_entry,p_side,p_player,reason);
end;
$$;

create function public.confirm_admin_native_award_profile_link(
  p_event bigint,p_division uuid,p_draw uuid,p_entry uuid,p_side integer,p_player bigint,p_reason text,p_token text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  request_actor uuid:=private.require_native_ranking_award_admin();
  reason text:=regexp_replace(coalesce(p_reason,''),'^[[:space:]]+|[[:space:]]+$','','g');
  slot public.draw_entries;
  receipt jsonb;
  reviewed jsonb;
  token_hash text;
begin
  if p_event is null or p_event<1 or p_division is null or p_draw is null or p_entry is null
    or p_side is null or p_side not in (1,2) or p_player is null or p_player<1
    or length(reason) not between 1 and 500 or p_token is null or p_token !~ '^[a-f0-9]{64}$' then
    raise exception 'Review the exact player and enter the record you checked.' using errcode='22023';
  end if;

  perform private.lock_admin_native_ranking_award_scope(p_event,p_division);
  perform private.require_native_ranking_award_admin();
  select e.* into slot from public.draw_entries e
  join public.draws d on d.id=e.draw_id
  where e.id=p_entry and d.id=p_draw and d.event_id=p_event and d.division_id=p_division
  for update of e nowait;
  if not found then
    raise exception 'This player slot changed. Review the current ranking points again.' using errcode='40001';
  end if;

  receipt:=jsonb_build_object('eventId',p_event::text,'divisionId',p_division,'drawId',p_draw,
    'entryId',p_entry,'side',p_side,'playerId',p_player::text,'linked',true);
  token_hash:=encode(sha256(convert_to(p_token,'UTF8')),'hex');
  -- A retry of the exact successful decision can read its receipt. It never
  -- relinks a slot or writes another audit record.
  if (case p_side when 1 then slot.player_one_id else slot.player_two_id end)=p_player
    and exists (select from public.tournament_audit a where a.event_id=p_event and a.actor=request_actor
      and a.action='rankings.player_linked' and a.details @> jsonb_build_object(
        'receipt',receipt,'reviewTokenHash',token_hash,'reason',reason)) then
    return receipt;
  end if;

  perform 1 from public.event_registrations r where r.id=slot.source_registration_id
    and r.event_id=p_event and r.division_id=p_division for share nowait;
  perform 1 from public.players p where p.id=p_player for share nowait;
  reviewed:=private.native_award_profile_link_snapshot(p_event,p_division,p_draw,p_entry,p_side,p_player,reason);
  if p_token is distinct from reviewed->>'reviewToken' then
    raise exception 'The player, registration or ranking review changed. Review the link again.' using errcode='40001';
  end if;

  update public.draw_entries e
  set player_one_id=case p_side when 1 then p_player else e.player_one_id end,
      player_two_id=case p_side when 2 then p_player else e.player_two_id end
  where e.id=p_entry and e.draw_id=p_draw;
  perform public.tm_log(p_event,'rankings.player_linked',jsonb_build_object(
    'receipt',receipt,'reviewTokenHash',token_hash,'reason',reason,'registration_id',slot.source_registration_id));
  return receipt;
exception when lock_not_available then
  raise exception 'This division is being updated. Review the current ranking points again.' using errcode='40001';
end;
$$;

revoke all on function private.native_award_missing_profile_slots(bigint,uuid,uuid,jsonb),
  private.native_award_profile_candidates(bigint,uuid,uuid,text,text),
  private.native_award_profile_link_snapshot(bigint,uuid,uuid,uuid,integer,bigint,text),
  public.list_admin_native_award_profile_slots(bigint,uuid,uuid),
  public.search_admin_native_award_profile_players(bigint,uuid,uuid,uuid,integer,text),
  public.review_admin_native_award_profile_link(bigint,uuid,uuid,uuid,integer,bigint,text),
  public.confirm_admin_native_award_profile_link(bigint,uuid,uuid,uuid,integer,bigint,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.list_admin_native_award_profile_slots(bigint,uuid,uuid),
  public.search_admin_native_award_profile_players(bigint,uuid,uuid,uuid,integer,text),
  public.review_admin_native_award_profile_link(bigint,uuid,uuid,uuid,integer,bigint,text),
  public.confirm_admin_native_award_profile_link(bigint,uuid,uuid,uuid,integer,bigint,text,text)
  to authenticated;

notify pgrst,'reload schema';
