-- Reviewed single-division results. The caller can supply official places only
-- when the event has no native draw. Never accept player IDs or points.
create function public.admin_quick_event_standings(
  p_event_id bigint, p_places jsonb default null, p_expected text default null
) returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  today date := (now() at time zone 'Africa/Johannesburg')::date;
  ev public.calendar;
  div_row public.tournament_divisions;
  rule public.ranking_points_table;
  tier public.ranking_tiers;
  bracket public.draws;
  rotation jsonb;
  individual boolean;
  entrant public.event_registrations;
  partner public.event_registrations;
  person public.players;
  addresses text[];
  address text;
  ids bigint[] := '{}';
  members jsonb;
  entries jsonb := '[]';
  entry jsonb;
  placements jsonb;
  ranks jsonb := '{}';
  rows_to_award jsonb := '[]';
  result jsonb;
  reviewed text;
  stamp timestamptz := now();
  pos int;
  tied int;
  place_codes text[];
  final_round int;
  field_size int;
  method text := 'official_standings';
begin
  if actor is null or not coalesce(public.account_is_active(),false)
      or not coalesce(public.is_super_admin(auth.email()),false) then
    raise exception 'An active platform administrator is required' using errcode='42501';
  end if;

  -- Serialize competing confirmations, even for different proposed standings.
  select * into ev from public.calendar where id=p_event_id for update;
  if not found or ev.is_manual is not true or ev.is_quick_event is not true
      or ev.is_league or ev.is_weekly or ev.cancelled_at is not null
      or coalesce(ev.event_status,'') not in ('active','completed','complete','finished')
      or ev.sanction_status is distinct from 'approved'
      or nullif(trim(ev.rankedin_id::text),'') is not null or nullif(trim(ev.rankedin_url),'') is not null then
    raise exception 'Select an approved, active 4M Quick Event.';
  end if;

  select jsonb_agg(jsonb_build_object('id',a.player_id::text,'name',p.name,'points',a.points,
      'place',(a.config_snapshot->>'final_placement')::int,'label',a.config_snapshot->>'label')
      order by (a.config_snapshot->>'final_placement')::int,a.player_id)
    into result from public.player_ranking_points a join public.players p on p.id=a.player_id
    where a.event_id=ev.id and a.config_snapshot->>'source'='quick_event_standings';
  if result is not null then
    if p_expected is not null then raise exception 'Points have already been awarded for this event.'; end if;
    return jsonb_build_object('state','awarded','awards',result);
  end if;
  if exists (select from public.player_ranking_points where event_id=ev.id) then
    raise exception 'This event already has ranking awards.';
  end if;
  if ev.start_date is null or coalesce(ev.end_date,ev.start_date) < ev.start_date
      or coalesce(ev.end_date,ev.start_date) > today then
    raise exception 'Final standings can be confirmed from the final event day in South Africa.';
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

  if coalesce(div_row.format,'') not in ('Americano','Mexicano','King of the Court','Round Robin','Knockout','Team Americano','Team Mexicano') then
    raise exception 'Choose a competitive format before awarding points.';
  end if;
  select * into bracket from public.draws d where d.event_id=ev.id and d.division_id=div_row.id and d.draw_kind='main' for share;
  if exists(select from public.draws d where d.event_id=ev.id and (bracket.id is null or
      (d.draw_kind='main' and d.id<>bracket.id))) then
    raise exception 'Review the main draw for this division.';
  end if;
  if bracket.id is not null then
    if p_places is not null then raise exception 'Use the saved draw standings.'; end if;
    if bracket.status is distinct from 'completed' then raise exception 'Complete the draw before reviewing points.'; end if;
    perform 1 from public.draw_entries where draw_id=bracket.id for share;
    perform 1 from public.draw_matches where draw_id=bracket.id for share;
    if not found or exists (select from public.draw_matches where draw_id=bracket.id
        and coalesce(status,'') not in ('completed','walkover','retired','cancelled')) then
      raise exception 'Resolve every scheduled match before awarding points.';
    end if;
    method:=bracket.format;
    rotation:=bracket.scoring_rules->'americano';
  end if;

  -- Rotating partners compete individually. A saved Team Americano uses
  -- fixed pairs. Other formats follow the actual registered entry.
  individual:=case when method='americano' then coalesce(rotation->>'variant','solo')<>'team'
    else coalesce(ev.partner_requirement,'')='Not required' or
      (div_row.format in ('Americano','Mexicano') and ev.partner_requirement is distinct from 'Required') end;
  for entrant in select * from public.event_registrations r where r.event_id=ev.id
      and r.status='registered' and r.withdrawn_at is null order by r.id for share loop
    if (entrant.division_id is not null and entrant.division_id<>div_row.id)
      or (entrant.division_id is null and entrant.division is distinct from div_row.name)
      or nullif(trim(entrant.email),'') is null then
      raise exception 'Check each registration’s division and player link.';
    end if;
    addresses:=array[lower(trim(entrant.email))];
    partner:=null;
    if not individual and nullif(trim(entrant.partner_email),'') is not null then
      begin
        select * into strict partner from public.event_registrations r
          where r.event_id=ev.id and r.status='registered' and r.withdrawn_at is null
            and r.id<>entrant.id and lower(trim(r.email))=lower(trim(entrant.partner_email))
            and lower(trim(r.partner_email))=addresses[1] for share;
      exception when no_data_found or too_many_rows then
        raise exception 'Confirm the matching active registration for both partners.';
      end;
      if partner.id<entrant.id then continue; end if;
      addresses:=array_append(addresses,lower(trim(partner.email)));
    elsif not individual and (ev.partner_requirement='Required' or nullif(trim(entrant.partner_name),'') is not null
        or (method='americano' and rotation->>'variant'='team')) then
      raise exception 'Confirm both partners before awarding points.';
    end if;
    members:='[]';
    foreach address in array addresses loop
      begin
        select * into strict person from public.players p where lower(trim(p.email))=address
          and p.approved and p.account_type='player' for share;
      exception when no_data_found or too_many_rows then
        raise exception 'Each entrant needs exactly one approved player profile matching their registration.';
      end;
      if person.id=any(ids) then raise exception 'A player appears in more than one entry.'; end if;
      ids:=array_append(ids,person.id);
      members:=members || jsonb_build_object('id',person.id::text,'name',person.name);
    end loop;
    entries:=entries || jsonb_build_object('id',entrant.id,'partner',partner.id,'members',members);
  end loop;
  field_size:=jsonb_array_length(entries);
  if field_size<2 then raise exception 'At least two active entries are needed for final standings.'; end if;
  result:=jsonb_build_object('event',ev.id,'eventName',ev.event_name,'date',coalesce(ev.end_date,ev.start_date),
    'division',div_row.id,'divisionName',div_row.name,'tier',tier.name,'category',rule.category,
    'format',div_row.format,'method',method,'draw',bracket.id,'entries',entries);
  if bracket.id is null then
    if p_places is null and p_expected is null then return result || jsonb_build_object('state','ready'); end if;
    if jsonb_typeof(p_places) is distinct from 'object' or (select count(*) from jsonb_object_keys(p_places))<>field_size then
      raise exception 'Enter the complete official standings.';
    end if;
    placements:=p_places;
  elsif method='americano' then
    -- Same tiebreaks as americanoStandings and teamAmericanoStandings.
    if jsonb_typeof(rotation->'fixtures') is distinct from 'array' or
       (select count(distinct f->>'id') from jsonb_array_elements(rotation->'fixtures') f)<>jsonb_array_length(rotation->'fixtures') or
       jsonb_array_length(rotation->'fixtures')<>(select count(*) from public.draw_matches where draw_id=bracket.id)
       or exists(select from jsonb_array_elements(rotation->'fixtures') f where
          not exists(select from public.draw_matches m where m.draw_id=bracket.id
            and m.status='completed' and m.americano_fixture_key=f->>'id')
          or jsonb_array_length(f->'one') is distinct from 2 or jsonb_array_length(f->'two') is distinct from 2
          or jsonb_array_length(f->'score') is distinct from 2
          or coalesce(f#>>'{score,0}','') !~ '^[0-9]+$' or coalesce(f#>>'{score,1}','') !~ '^[0-9]+$'
          or (f#>>'{score,0}')::int+(f#>>'{score,1}')::int is distinct from (rotation->>'points')::int
          or (select count(distinct id) from jsonb_array_elements_text((f->'one')||(f->'two')) id)<>4) then
      raise exception 'Resolve the rotation fixtures and scores before awarding points.';
    end if;
    with sides as (
      select f->>'id' fixture, side, player,
        (f->'score'->>side)::integer scored,(f->'score'->>(1-side))::integer against
      from jsonb_array_elements(rotation->'fixtures') f cross join generate_series(0,1) side
        cross join lateral jsonb_array_elements_text(f->(case side when 0 then 'one' else 'two' end)) player
    ), matched as (
      select s.*,e->>'id' entry from sides s left join jsonb_array_elements(entries) e on
        s.player in (e->>'id',e->>'partner') or
        (e->>'partner' is not null and s.player in ((e->>'id')||':partner',(e->>'partner')||':partner'))
    ), games as (
      select fixture,matched.entry,min(scored) points,min(against) conceded,
        count(distinct side)=1 and count(*)=(case when individual then 1 else 2 end) as valid
      from matched group by fixture,matched.entry
    ), ranked as (
      select games.entry,rank() over(order by sum(points) desc,sum(points-conceded) desc,
        count(*) filter(where points>conceded) desc) place,bool_and(valid and games.entry is not null) valid
      from games group by games.entry
    ) select case when bool_and(valid) then jsonb_object_agg(coalesce(ranked.entry,''),place) end into placements from ranked;
  elsif method in ('group_only','round_robin','mexicano','king_of_the_court') then
    perform 1 from public.draw_standings where draw_id=bracket.id for share;
    if (select count(distinct group_id) from public.draw_standings where draw_id=bracket.id)>1
      or exists(select from public.draw_standings where draw_id=bracket.id and
        (requires_manual_resolution or played<1 or position is null)) then
      raise exception 'Resolve the overall standings and tiebreaks first.';
    end if;
    select jsonb_object_agg(de.source_registration_id::text,ds.position) into placements
      from public.draw_standings ds join public.draw_entries de on de.id=ds.entry_id and de.draw_id=ds.draw_id
      where ds.draw_id=bracket.id and de.source_registration_id is not null;
  elsif method='knockout' then
    select max(round_number) into final_round from public.draw_matches where draw_id=bracket.id and stage='knockout';
    if final_round is null or final_round not between 1 and 15 or
      (select count(*) from public.draw_matches where draw_id=bracket.id and stage='knockout')<>((1<<final_round)-1)
      or (select count(*) from public.draw_matches where draw_id=bracket.id and stage='knockout' and round_number=final_round)<>1 then
      raise exception 'The knockout bracket is incomplete.';
    end if;
    -- A placement playoff refines an elimination band. Never pick winners by seed.
    with matches as (
      select m.*,case when round_code='3_4' then array['3','4','1']
        else regexp_match(round_code,'^places_([0-9]{1,5})_([0-9]{1,5})_r([0-9]{1,2})$') end band
      from public.draw_matches m where draw_id=bracket.id
    ), playoffs as (
      select m.*,band[1]::int lo,band[2]::int-band[1]::int+1 span,1<<band[3]::int width
        from matches m where m.stage='placement' and m.band is not null and m.status<>'cancelled'
    ), positions as (
      select winner_entry_id entry,1 place,0 priority from matches where stage='knockout' and round_number=final_round
      union all select loser_entry_id,1+(1<<(final_round-round_number)),100000 from matches where stage='knockout'
      union all select winner_entry_id,lo,0 from playoffs where span=width
      union all select loser_entry_id,lo+span/width,span/width from playoffs
    ), ranked as (
      select distinct on (positions.entry) positions.entry,place from positions where positions.entry is not null order by positions.entry,priority
    ) select jsonb_object_agg(de.source_registration_id::text,r.place) into placements
      from ranked r join public.draw_entries de on de.id=r.entry where de.draw_id=bracket.id and de.source_registration_id is not null;
  else
    raise exception 'This draw does not provide a single final ranking for this Quick Event.';
  end if;

  if placements is null or (select count(*) from jsonb_object_keys(placements))<>field_size then
    raise exception 'The result must include each active entry exactly once.';
  end if;
  for entry in select value from jsonb_array_elements(entries) loop
    if coalesce(placements->>(entry->>'id'),placements->>(entry->>'partner'),'') !~ '^[1-9][0-9]{0,5}$' then
      raise exception 'Choose a valid final place for every entry.';
    end if;
    pos:=coalesce(placements->>(entry->>'id'),placements->>(entry->>'partner'))::int;
    if pos is null or pos<1 or pos>field_size then
      raise exception 'Choose a valid final place for every entry.';
    end if;
    ranks:=ranks || jsonb_build_object(entry->>'id',pos);
  end loop;

  -- Keep these bands aligned with native_award_placement, including Major playoffs.
  select array_agg(case when n=1 then 'winner' when n=2 then 'finalist' when n<=4 then 'semifinal'
      when n<=8 then case when tier.code='major' then 'quarterfinal_5_8' else 'quarterfinal' end
      when n<=16 then case when tier.code<>'major' then 'r16'
        when n=9 then 'r16_9' when n=10 then 'r16_10' when n<=12 then 'r16_11_12' else 'r16_13_16' end
      when n<=32 then case when tier.code='major' then 'r32_17' else 'r32' end end order by n)
    into place_codes from generate_series(1,field_size) n;
  for entry in select value from jsonb_array_elements(entries) loop
    pos:=(ranks->>(entry->>'id'))::int;
    select count(*) into tied from jsonb_each_text(ranks) where value::int=pos;
    if pos<>1+(select count(*) from jsonb_each_text(ranks) where value::int<pos)
       or place_codes[pos] is distinct from place_codes[pos+tied-1] then
      raise exception 'Resolve missing places or ties across different points bands. Check place %.',pos;
    end if;
    select * into rule from public.ranking_points_table r where r.tier_id=tier.id
      and r.category=div_row.ranking_category and r.round_code=place_codes[pos] for share;
    if not found and pos<=32 then raise exception 'Missing SAPA points rule for place %.',pos; end if;
    for members in select value from jsonb_array_elements(entry->'members') loop
      rows_to_award:=rows_to_award || (members || jsonb_build_object('entry',entry->>'id','place',pos,
        'rule',rule.id,'code',rule.round_code,'label',coalesce(rule.round_label,'Outside points table'),'points',rule.points));
    end loop;
  end loop;
  select jsonb_agg(w order by (w->>'place')::int,w->>'id') into rows_to_award from jsonb_array_elements(rows_to_award) w;
  result:=result||jsonb_build_object('awards',rows_to_award);
  reviewed:=md5(jsonb_build_array(actor,tier.id,result)::text);
  if p_expected is null then return result || jsonb_build_object('state','review','version',reviewed); end if;
  if reviewed<>p_expected then raise exception 'Standings or points changed. Review the results again.'; end if;

  insert into public.player_ranking_points
    (player_id,event_id,division_id,points_table_id,round_code,points,event_date,date_awarded,config_snapshot)
    select (w->>'id')::bigint,ev.id,div_row.id,(w->>'rule')::uuid,w->>'code',(w->>'points')::int,
      coalesce(ev.end_date,ev.start_date),today,jsonb_build_object('source','quick_event_standings',
        'awarded_at',stamp,'awarded_by',actor,'final_placement',(w->>'place')::int,'method',method,
        'draw_id',bracket.id,'registration_id',w->>'entry','ranking_tier_id',tier.id,'tier',tier.name,
        'category',div_row.ranking_category,'label',w->>'label','points_rule',jsonb_build_object(
          'round_code',w->>'code','points',(w->>'points')::int))
    from jsonb_array_elements(rows_to_award) w where w->>'rule' is not null;
  return result || jsonb_build_object('state','awarded');
end;
$$;

revoke all on function public.admin_quick_event_standings(bigint,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.admin_quick_event_standings(bigint,jsonb,text) to authenticated;
notify pgrst,'reload schema';
