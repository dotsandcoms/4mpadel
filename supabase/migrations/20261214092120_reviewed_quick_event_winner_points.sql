-- One reviewed result for a single-division Quick Event. Use the caller's
-- existing policies. The client supplies neither points nor a player ID.
create function public.admin_quick_event_winner_points(
  p_event_id bigint, p_registration_id uuid default null, p_expected text default null
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  today date := (now() at time zone 'Africa/Johannesburg')::date;
  ev public.calendar;
  div_row public.tournament_divisions;
  rule public.ranking_points_table;
  tier public.ranking_tiers;
  entrant public.event_registrations;
  partner public.event_registrations;
  person public.players;
  addresses text[];
  address text;
  winners jsonb := '[]';
  result jsonb;
  reviewed text;
  stamp timestamptz := now();
begin
  if actor is null or not coalesce(public.account_is_active(),false)
      or not coalesce(public.is_super_admin(auth.email()),false) then
    raise exception 'An active platform administrator is required' using errcode='42501';
  end if;

  -- Serialize competing confirmations, including selections of different winners.
  select * into ev from public.calendar where id=p_event_id for update;
  if not found or ev.is_manual is not true or ev.is_quick_event is not true
      or ev.is_league or ev.is_weekly or ev.cancelled_at is not null
      or coalesce(ev.event_status,'') not in ('active','completed','complete','finished')
      or ev.sanction_status is distinct from 'approved'
      or nullif(trim(ev.rankedin_id::text),'') is not null or nullif(trim(ev.rankedin_url),'') is not null then
    raise exception 'Select an approved, active 4M Quick Event.';
  end if;

  select jsonb_agg(jsonb_build_object('id',a.player_id::text,'name',p.name,'points',a.points)
                   order by a.player_id)
    into result from public.player_ranking_points a join public.players p on p.id=a.player_id
    where a.event_id=ev.id and a.config_snapshot->>'source'='quick_event_winner';
  if result is not null then
    if p_expected is not null then raise exception 'Points have already been awarded for this event.'; end if;
    return jsonb_build_object('state','awarded','winners',result);
  end if;
  if exists (select from public.player_ranking_points where event_id=ev.id)
    or exists (select from public.draws where event_id=ev.id) then
    raise exception 'Check existing draws or awards before recording a Quick Event result.';
  end if;
  if ev.start_date is null or coalesce(ev.end_date,ev.start_date) < ev.start_date
      or coalesce(ev.end_date,ev.start_date) > today then
    raise exception 'Winners can be confirmed from the final event day in South Africa.';
  end if;

  select * into div_row from public.tournament_divisions where event_id=ev.id for share;
  if not found or div_row.is_active is not true or div_row.cancelled_at is not null
    or exists (select from public.tournament_divisions where event_id=ev.id and id<>div_row.id) then
    raise exception 'Quick Events require a single active division.';
  end if;
  select * into tier from public.ranking_tiers
    where id=div_row.ranking_tier_id and name=ev.sapa_status and is_active for share;
  select * into rule from public.ranking_points_table
    where tier_id=tier.id and category=div_row.ranking_category and round_code='winner' and points>0 for share;
  if not found or ev.points is distinct from rule.points then
    raise exception 'Review the SAPA status and category in Event setup before awarding points.';
  end if;
  result := jsonb_build_object('event',ev.id,'eventName',ev.event_name,'date',coalesce(ev.end_date,ev.start_date),
    'division',div_row.id,'divisionName',div_row.name,'tier',tier.name,'category',rule.category,'points',rule.points);
  if p_registration_id is null then
    if p_expected is not null then raise exception 'Select the winning entry.'; end if;
    return result || jsonb_build_object('state','ready');
  end if;

  select * into entrant from public.event_registrations r where r.id=p_registration_id and r.event_id=ev.id
    and (r.division_id=div_row.id or (r.division_id is null and r.division=div_row.name))
    and r.status='registered' and r.withdrawn_at is null for share;
  if not found or nullif(trim(entrant.email),'') is null then
    raise exception 'Select an active registration for this event and division.';
  end if;
  addresses := array[lower(trim(entrant.email))];
  if nullif(trim(entrant.partner_email),'') is not null then
    begin
      select * into strict partner from public.event_registrations r
        where r.event_id=ev.id and r.status='registered' and r.withdrawn_at is null
        and (r.division_id=div_row.id or (r.division_id is null and r.division=div_row.name))
        and r.id<>entrant.id and lower(trim(r.email))=lower(trim(entrant.partner_email))
        and lower(trim(r.partner_email))=addresses[1] for share;
    exception when no_data_found or too_many_rows then
      raise exception 'Confirm the matching active registration for both partners.';
    end;
    if ev.partner_requirement='Not required' or lower(trim(partner.email))=addresses[1] then
      raise exception 'Check the pair and entry option before awarding points.';
    end if;
    addresses := array_append(addresses,lower(trim(partner.email)));
  elsif ev.partner_requirement='Required' or nullif(trim(entrant.partner_name),'') is not null
    or exists (select from public.event_registrations r where r.event_id=ev.id and r.status='registered'
      and r.withdrawn_at is null and lower(trim(r.partner_email))=addresses[1]) then
    raise exception 'Confirm both partners before awarding points.';
  end if;

  foreach address in array addresses loop
    begin
      select * into strict person from public.players p where lower(trim(p.email))=address
        and p.approved and p.account_type='player' for share;
    exception when no_data_found or too_many_rows then
      raise exception 'Each winner needs exactly one approved player profile matching their registration.';
    end;
    winners := winners || jsonb_build_object('id',person.id::text,'name',person.name,'points',rule.points);
  end loop;
  result := result || jsonb_build_object('winners',winners);
  reviewed := md5(jsonb_build_array(actor,entrant.id,partner.id,rule.id,tier.id,ev.partner_requirement,result)::text);
  if p_expected is null then
    return result || jsonb_build_object('state','review','version',reviewed);
  end if;
  if reviewed<>p_expected then
    raise exception 'The result or ranking rule changed. Review the winners again.';
  end if;

  insert into public.player_ranking_points
      (player_id,event_id,division_id,points_table_id,round_code,points,event_date,date_awarded,config_snapshot)
    select (w->>'id')::bigint,ev.id,div_row.id,rule.id,'winner',rule.points,coalesce(ev.end_date,ev.start_date),today,
      jsonb_build_object('source','quick_event_winner','awarded_at',stamp,'awarded_by',actor,'final_placement',1,
        'registration_id',entrant.id,'partner_registration_id',partner.id,'ranking_tier_id',tier.id,
        'tier',tier.name,'category',rule.category,'points_rule',jsonb_build_object('round_code','winner','points',rule.points))
      from jsonb_array_elements(winners) w;
  return result || jsonb_build_object('state','awarded');
end;
$$;

revoke all on function public.admin_quick_event_winner_points(bigint,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.admin_quick_event_winner_points(bigint,uuid,text) to authenticated;
notify pgrst,'reload schema';
