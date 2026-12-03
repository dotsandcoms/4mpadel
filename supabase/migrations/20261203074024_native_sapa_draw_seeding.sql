-- Preserve approved decimal ranking totals in the frozen draw entries.
alter table public.draw_entries alter column seeding_value type numeric;

create function private.tm_native_sapa_registrations(p_event bigint,p_division uuid,p_excluded jsonb)
returns table(registration_id uuid,player_email text,partner_email text,partner_name text)
language sql stable set search_path='' as $$
  with included as (
    select r.id,lower(btrim(coalesce(r.email,''))) as player_email,lower(btrim(coalesce(r.partner_email,''))) as partner_email,
      r.partner_name,
      (nullif(r.partner_name,'') is not null)::integer+(nullif(r.partner_email,'') is not null)::integer as preferred,
      coalesce(to_jsonb(r)->>'created_at','') as added
    from public.event_registrations r where r.event_id=p_event and r.division_id=p_division
      and r.status is distinct from 'withdrawn' and not (coalesce(p_excluded,'[]'::jsonb)?r.id::text)
  ), ranked as (
    select i.*,row_number() over (partition by case when i.player_email<>'' and i.partner_email<>''
      then jsonb_build_array(least(i.player_email,i.partner_email),greatest(i.player_email,i.partner_email))
      else jsonb_build_array(i.id) end order by i.preferred desc,i.added collate "C",i.id) as pair_position
    from included i
  ), in_pair as (
    select email.value from ranked r cross join lateral (values(r.player_email),(r.partner_email)) email(value)
    where r.pair_position=1 and r.player_email<>'' and r.partner_email<>'' and r.player_email<>r.partner_email
      and nullif(btrim(r.partner_name),'') is not null
  )
  select r.id,r.player_email,r.partner_email,r.partner_name from ranked r
  where r.pair_position=1 and (nullif(btrim(r.partner_name),'') is not null or r.partner_email<>''
    or not exists(select from in_pair p where p.value=r.player_email))
$$;

create function private.tm_native_sapa_review(p_event bigint,p_division uuid,p_source text,p_expected integer,p_organisation uuid)
returns jsonb language plpgsql volatile set search_path='' as $$
declare
  actor uuid:=auth.uid();
  v_category text;
  confirmed public.tournament_confirmations;
  edition private.native_sapa_main_ranking_editions;
  teams jsonb;
  incomplete boolean;
  duplicated boolean;
  token text;
begin
  if actor is null or public.account_is_active() is distinct from true then
    raise exception 'An active tournament administrator or organisation host is required.' using errcode='42501';
  end if;
  if p_organisation is null then
    perform public.tm_require(p_event,'seeds');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
  if p_organisation is not null then
    perform 1 from public.organisation_members m where m.organisation_id=p_organisation
      and lower(btrim(m.user_email))=lower(btrim(auth.email())) and m.role in ('owner','admin') for share;
    if not found then
      raise exception 'Current owner or admin access to the host organisation is required.' using errcode='42501';
    end if;
    perform 1 from public.organisations o where o.id=p_organisation and o.status='approved' for share;
    if not found then raise exception 'Choose an approved host organisation.' using errcode='42501'; end if;
  end if;
  perform 1 from public.calendar c where c.id=p_event and c.is_manual is true and c.event_status is distinct from 'cancelled'
    and (p_organisation is null or c.organisation_id=p_organisation) for share;
  if not found then raise exception 'Choose an active 4M event in the reviewed scope.' using errcode='42501'; end if;

  v_category:=case p_source when 'fourm:sapa-main:men' then 'men' when 'fourm:sapa-main:women' then 'women' end;
  if v_category is null then raise exception 'Choose a 4M SAPA Main ranking.' using errcode='22023'; end if;
  perform 1 from public.tournament_divisions v where v.id=p_division and v.event_id=p_event
    and v.is_active is distinct from false and v.cancelled_at is null for update;
  if not found then raise exception 'Choose an active division in the reviewed event.' using errcode='42501'; end if;
  perform 1 from public.event_registrations r where r.division_id=p_division order by r.id for share;
  if exists(select from public.event_registrations r where r.division_id=p_division and r.event_id is distinct from p_event)
    or exists(select from public.draws d where d.division_id=p_division and d.event_id is distinct from p_event) then
    raise exception 'A registration or draw belongs to another event. Ask an administrator to review this division.';
  end if;
  if exists(select from public.draws d where d.division_id=p_division and d.status in ('published','in_progress','completed')) then
    raise exception 'Published preparation is locked. Reopen the draw before reviewing seeding.';
  end if;
  select * into confirmed from public.tournament_confirmations c where c.event_id=p_event and c.division_id=p_division for update;
  if confirmed.revision is distinct from p_expected then
    raise exception 'Preparation changed. Reload the division and review the seeds again.' using errcode='40001';
  end if;
  if confirmed.players_confirmed_at is null or confirmed.players_fingerprint is distinct from public.tm_player_fingerprint(p_division) then
    raise exception 'Confirm the current player list before reviewing SAPA Main seeds.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('native-sapa-main-ranking:'||v_category,0));
  select * into edition from private.native_sapa_main_ranking_editions e where e.category=v_category
    order by e.revision desc limit 1;
  if edition.revision is null then
    raise exception 'No 4M SAPA Main edition has been published for this category. Ask the administrator to publish one.';
  end if;

  with registrations as materialized (
    select * from private.tm_native_sapa_registrations(p_event,p_division,confirmed.review->'excluded')
  ), people as (
    select distinct email.value from registrations r cross join lateral (values(r.player_email),(r.partner_email)) email(value)
    where email.value<>''
  ), matches as (
    select person.value, count(p.id) as matches,
      case when count(p.id)=1 then min(p.id) filter(where p.approved is true) end as player_id
    from people person left join public.players p on lower(btrim(p.email))=person.value and p.account_type='player'
    group by person.value
  ), evidence as (
    select m.value,coalesce(r.points,0) as points,jsonb_build_object('playerId',m.player_id::text,'points',coalesce(r.points,0),
      'status',case when m.matches>1 then 'ambiguous' when m.player_id is null then 'unmatched'
        when r.player_id is null then 'unranked' else 'ranked' end) as player
    from matches m left join private.native_sapa_main_public_players p on p.id=m.player_id
    left join private.native_sapa_main_ranking_rows r on r.category=edition.category and r.revision=edition.revision and r.player_id=p.id
  ), duplicate_people as (
    select email.value from registrations r cross join lateral (values(r.player_email),(r.partner_email)) email(value)
    group by email.value having count(*)>1
  )
  select jsonb_agg(jsonb_build_object('registrationId',r.registration_id::text,'points',a.points+b.points,
      'players',jsonb_build_array(a.player,b.player)) order by r.registration_id),
    bool_or(r.player_email='' or r.partner_email='' or nullif(btrim(r.partner_name),'') is null),
    exists(select from duplicate_people)
  into teams,incomplete,duplicated from registrations r left join evidence a on a.value=r.player_email
    left join evidence b on b.value=r.partner_email;

  if coalesce(jsonb_array_length(teams),0)<2 or incomplete or duplicated then
    raise exception 'The draw needs at least two complete pairs, with each player in one team. Review the player list.';
  end if;
  if exists(select from jsonb_array_elements(teams) t where (t->>'points')::numeric>'1.7976931348623157e308'::numeric) then
    raise exception 'A team ranking total exceeds the supported point range. Review the published SAPA Main edition.';
  end if;
  token:=encode(sha256(convert_to(jsonb_build_array(actor,p_event,p_division,p_organisation,p_source,confirmed.revision,
    confirmed.players_fingerprint,edition.revision,teams)::text,'UTF8')),'hex');
  return jsonb_build_object('category',edition.category,'edition',to_char(edition.edition,'YYYY-MM-DD'),
    'editionRevision',edition.revision,'reviewToken',token,'entries',teams);
end $$;

create function public.tm_review_native_sapa_seeding(
  p_event bigint,p_division uuid,p_source text,p_expected integer,p_organisation uuid default null
) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.tm_native_sapa_review(p_event,p_division,p_source,p_expected,p_organisation)
$$;

create function public.tm_confirm_native_sapa_seeding(
  p_event bigint,p_division uuid,p_configuration jsonb,p_seeds jsonb,p_expected integer,p_review_token text,p_organisation uuid default null
) returns void language plpgsql volatile security definer set search_path='' as $$
declare
  reviewed jsonb;
  configuration jsonb;
  source text:=p_configuration->>'ranking_source';
  protected_count numeric;
begin
  reviewed:=private.tm_native_sapa_review(p_event,p_division,source,p_expected,p_organisation);
  if reviewed->>'reviewToken' is distinct from p_review_token then
    raise exception 'The SAPA Main edition or player list changed. Review the current seeds again.' using errcode='40001';
  end if;
  if jsonb_typeof(p_seeds) is distinct from 'array' or coalesce(p_configuration->>'format','') not in ('knockout','group_only','group_knockout')
    or jsonb_typeof(p_configuration->'seeded_team_count') is distinct from 'number' then
    raise exception 'Choose a fixed-pair format, protected team count and complete seed order.' using errcode='22023';
  end if;
  protected_count:=(p_configuration->>'seeded_team_count')::numeric;
  if protected_count not between 0 and least(32767,jsonb_array_length(reviewed->'entries'))
    or protected_count<>trunc(protected_count) or jsonb_array_length(p_seeds)<>jsonb_array_length(reviewed->'entries')
    or (select count(distinct s.value) from jsonb_array_elements(p_seeds) s)<>jsonb_array_length(p_seeds)
    or exists(select from jsonb_array_elements(p_seeds) s where not exists (
      select from jsonb_array_elements(reviewed->'entries') r where r->'registrationId'=s.value)) then
    raise exception 'Include every reviewed team exactly once and choose a valid protected team count.' using errcode='22023';
  end if;

  -- Reuse the existing format authority and write the already validated native
  -- seed order and evidence together, keeping the usual two revision changes.
  select jsonb_object_agg(o.key,o.value) into configuration from jsonb_each(p_configuration) o
    where o.key in ('format','groups','group_seeding','advancers','sets_to_win','match_tiebreak','seeded_team_count','plate_mode','playoff_mode');
  configuration:=configuration||jsonb_build_object('ranking_source','active','seeded_team_count',protected_count::integer);
  if p_organisation is null then
    perform private.tm_review_confirm(p_event,p_division,'format',configuration,p_expected,null);
  else
    perform public.tm_host_draw_preparation(p_organisation,p_event,'confirm',jsonb_build_object('p_division',p_division,
      'p_kind','format','p_expected',p_expected,'p_payload',configuration));
  end if;
  update public.tournament_confirmations c set configuration=c.configuration||jsonb_build_object('ranking_source',source),
    review=c.review||jsonb_build_object('seeds',p_seeds,'native_seeding',reviewed-'reviewToken'),
    seeds_confirmed_at=now(),revision=c.revision+1,updated_by=auth.uid()
    where c.event_id=p_event and c.division_id=p_division;
  update public.tournament_divisions v set seeding_ranking_source=source where v.id=p_division and v.event_id=p_event;
  perform public.tm_log(p_event,'seeds.confirmed',jsonb_build_object('division_id',p_division));
end $$;

revoke all on function private.tm_native_sapa_registrations(bigint,uuid,jsonb),
  private.tm_native_sapa_review(bigint,uuid,text,integer,uuid),public.tm_review_native_sapa_seeding(bigint,uuid,text,integer,uuid),
  public.tm_confirm_native_sapa_seeding(bigint,uuid,jsonb,jsonb,integer,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.tm_review_native_sapa_seeding(bigint,uuid,text,integer,uuid),
  public.tm_confirm_native_sapa_seeding(bigint,uuid,jsonb,jsonb,integer,text,uuid) to authenticated;

-- Keep the existing preparation entry points and rules, reserving the native source for the reviewed path.
create or replace function private.tm_review_confirm(p_event bigint, p_division uuid, p_kind text, p_payload jsonb, p_expected integer, p_host_organisation uuid) returns void
language plpgsql security definer set search_path = public
as $$
#variable_conflict use_column
DECLARE c public.tournament_confirmations; r record; cfg jsonb; v_review jsonb; participant text;
BEGIN
 IF p_host_organisation IS NULL THEN PERFORM public.tm_require(p_event,CASE WHEN p_kind='players' THEN 'players' ELSE 'seeds' END); END IF;
 IF p_kind IS NULL OR p_kind NOT IN ('players','seeds','format') THEN RAISE EXCEPTION 'Unknown confirmation'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
 IF NOT EXISTS(SELECT 1 FROM public.tournament_divisions WHERE id=p_division AND event_id=p_event) THEN RAISE EXCEPTION 'Wrong division'; END IF;
 IF EXISTS(SELECT 1 FROM public.draws WHERE division_id=p_division AND status IN('published','in_progress','completed')) THEN RAISE EXCEPTION 'Published preparation is locked. Reopen the draw through the existing correction workflow first.'; END IF;
 INSERT INTO public.tournament_confirmations(division_id,event_id) VALUES(p_division,p_event) ON CONFLICT DO NOTHING;
 SELECT * INTO c FROM public.tournament_confirmations WHERE division_id=p_division FOR UPDATE;
 IF c.revision IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Preparation changed elsewhere. Reload.'; END IF;
 IF p_kind='players' THEN
  v_review:=jsonb_build_object('excluded',COALESCE(p_payload->'excluded','[]'),'exceptions',COALESCE(p_payload->'exceptions','{}'),'seeds','[]'::jsonb);
  IF NOT EXISTS(SELECT 1 FROM public.event_registrations r WHERE division_id=p_division AND status<>'withdrawn' AND NOT (v_review->'excluded')?r.id::text) THEN RAISE EXCEPTION 'Include at least one registration'; END IF;
  FOR r IN SELECT * FROM public.event_registrations WHERE division_id=p_division AND status<>'withdrawn' AND NOT (v_review->'excluded')?id::text LOOP
   IF lower(COALESCE(r.payment_status,'')) NOT IN('paid','comped') AND length(trim(COALESCE(v_review->'exceptions'->>r.id::text,'')))=0 THEN RAISE EXCEPTION 'Payment check needs an exception: %',r.full_name; END IF;
   FOREACH participant IN ARRAY ARRAY[r.email,r.partner_email] LOOP
    IF NULLIF(trim(participant),'') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.players p WHERE lower(p.email)=lower(participant) AND (public.has_full_license(p.id,(select extract(year from start_date)::integer from public.calendar where id=p_event)) OR EXISTS(SELECT 1 FROM public.temporary_licenses t WHERE t.player_id=p.id AND t.event_id=p_event and t.revoked_at is null))) AND length(trim(COALESCE(v_review->'exceptions'->>r.id::text,'')))=0 THEN RAISE EXCEPTION 'Licence check needs an exception: %',participant; END IF;
   END LOOP;
  END LOOP;
  UPDATE public.tournament_confirmations SET review=v_review,players_fingerprint=public.tm_player_fingerprint(p_division),players_confirmed_at=now(),seeds_confirmed_at=NULL WHERE division_id=p_division;
 ELSIF p_kind='seeds' THEN
  IF c.configuration->>'ranking_source' LIKE 'fourm:sapa-main:%' OR p_payload ? 'native_seeding' THEN
   RAISE EXCEPTION 'Review the 4M edition to confirm native SAPA Main seeding.';
  END IF;
  IF c.players_confirmed_at IS NULL OR c.players_fingerprint IS DISTINCT FROM public.tm_player_fingerprint(p_division) THEN RAISE EXCEPTION 'Confirm the current players first'; END IF;
  IF jsonb_typeof(p_payload->'seeds') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Seed order is required'; END IF;
  IF EXISTS(SELECT seed FROM jsonb_array_elements_text(p_payload->'seeds') seed GROUP BY seed HAVING count(*)>1) OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(p_payload->'seeds') seed WHERE NOT EXISTS(SELECT 1 FROM public.event_registrations r WHERE r.id::text=seed AND r.division_id=p_division AND r.status<>'withdrawn' AND NOT (c.review->'excluded')?r.id::text)) THEN RAISE EXCEPTION 'Seed order contains duplicate or ineligible registrations'; END IF;
  UPDATE public.tournament_confirmations SET review=jsonb_set(tournament_confirmations.review,'{seeds}',p_payload->'seeds'),seeds_confirmed_at=now() WHERE division_id=p_division;
 ELSE
  cfg:=p_payload;
  IF cfg->>'ranking_source' LIKE 'fourm:sapa-main:%' OR cfg ?| ARRAY['native_seed_edition','native_seeding'] THEN
   RAISE EXCEPTION 'Review the 4M edition to confirm native SAPA Main seeding.';
  END IF;
  IF COALESCE(cfg->>'format','') NOT IN('knockout','group_only','group_knockout','americano','team_americano') THEN RAISE EXCEPTION 'Choose a valid format'; END IF;
  IF COALESCE((cfg->>'sets_to_win')::integer,2) NOT IN(1,2) OR (cfg->>'format' IN('group_only','group_knockout') AND COALESCE((cfg->>'groups')::integer,0)<1) OR (cfg->>'format'='group_knockout' AND COALESCE((cfg->>'groups')::integer,0)*COALESCE((cfg->>'advancers')::integer,0)<2) THEN RAISE EXCEPTION 'Check format settings'; END IF;
  UPDATE public.tournament_confirmations SET configuration=cfg,format_confirmed_at=now(),
    review=review-'native_seeding',
    seeds_confirmed_at=CASE WHEN configuration->>'format' IS DISTINCT FROM cfg->>'format'
      OR configuration->>'ranking_source' LIKE 'fourm:sapa-main:%' THEN NULL ELSE seeds_confirmed_at END
    WHERE division_id=p_division;
  IF c.configuration->>'ranking_source' LIKE 'fourm:sapa-main:%' THEN
    UPDATE public.tournament_divisions SET seeding_ranking_source=COALESCE(cfg->>'ranking_source','active')
      WHERE id=p_division AND event_id=p_event;
  END IF;
 END IF;
 UPDATE public.tournament_confirmations SET revision=revision+1,updated_by=auth.uid() WHERE division_id=p_division;
 PERFORM public.tm_log(p_event,p_kind||'.confirmed',jsonb_build_object('division_id',p_division));
END $$;

create or replace function private.tm_review_save_draw(p_event bigint,p_division uuid,p_expected integer,p_draw jsonb, p_host_organisation uuid) returns void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
#variable_conflict use_column
DECLARE
 c public.tournament_confirmations; d public.draws; x jsonb; v_draw uuid; rotation jsonb;
 format_name text; r public.event_registrations; native jsonb; native_entry jsonb; rule_snapshot jsonb;
BEGIN
 IF p_host_organisation IS NULL THEN PERFORM public.tm_require(p_event,'draws'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('tm:'||p_event,0));
 SELECT * INTO c FROM public.tournament_confirmations WHERE division_id=p_division AND event_id=p_event FOR UPDATE;
 IF c.division_id IS NULL OR c.revision IS DISTINCT FROM p_expected OR c.players_confirmed_at IS NULL OR c.format_confirmed_at IS NULL OR c.players_fingerprint IS DISTINCT FROM public.tm_player_fingerprint(p_division) OR (c.configuration->>'format' NOT IN('americano','team_americano') AND c.seeds_confirmed_at IS NULL) THEN RAISE EXCEPTION 'Confirm the current players, seeds and format first'; END IF;
 SELECT * INTO d FROM public.draws WHERE division_id=p_division AND draw_kind='main' FOR UPDATE;
 IF d.id IS NOT NULL AND d.status<>'draft' THEN RAISE EXCEPTION 'Published draws cannot be regenerated'; END IF;
 format_name:=CASE WHEN c.configuration->>'format'='team_americano' THEN 'americano' ELSE c.configuration->>'format' END;
 IF p_draw->>'format' IS DISTINCT FROM format_name THEN RAISE EXCEPTION 'Format changed. Generate a fresh preview'; END IF;
 rule_snapshot:=(c.configuration-ARRAY['native_seeding','native_seed_edition'])||jsonb_build_object('preparation_revision',c.revision);
 IF c.configuration->>'ranking_source' LIKE 'fourm:sapa-main:%' THEN
  native:=c.review->'native_seeding';
  IF jsonb_typeof(native->'entries') IS DISTINCT FROM 'array'
    OR c.configuration->>'ranking_source' IS DISTINCT FROM 'fourm:sapa-main:'||(native->>'category')
    OR format_name='americano' THEN
   RAISE EXCEPTION 'Confirm the current 4M SAPA Main seeds before saving the draw.';
  END IF;
  rule_snapshot:=rule_snapshot||jsonb_build_object('native_seed_edition',native-'entries');
 END IF;
 v_draw:=COALESCE(d.id,gen_random_uuid());
 INSERT INTO public.draws(id,event_id,division_id,draw_kind,format,status,seeding_method,scoring_rules,group_count,advancers_per_group,generated_at)
 VALUES(v_draw,p_event,p_division,'main',format_name,'draft','manual',rule_snapshot,(c.configuration->>'groups')::integer,(c.configuration->>'advancers')::integer,now())
 ON CONFLICT(id) DO UPDATE SET format=excluded.format,scoring_rules=excluded.scoring_rules,group_count=excluded.group_count,advancers_per_group=excluded.advancers_per_group,generated_at=now(),updated_at=clock_timestamp();
 DELETE FROM public.draw_matches WHERE draw_id=v_draw;
 DELETE FROM public.draw_entries WHERE draw_id=v_draw;
 DELETE FROM public.draw_groups WHERE draw_id=v_draw;
 IF format_name='americano' THEN
  rotation:=p_draw->'rotation';
  IF jsonb_typeof(rotation->'players') IS DISTINCT FROM 'array' OR jsonb_array_length(rotation->'players')<4 OR (rotation->>'points')::integer IS DISTINCT FROM (c.configuration->>'points')::integer OR jsonb_array_length(rotation->'fixtures')<1 THEN RAISE EXCEPTION 'Invalid rotation'; END IF;
  FOR x IN SELECT value FROM jsonb_array_elements(rotation->'players') LOOP
   IF NOT EXISTS(SELECT 1 FROM public.event_registrations WHERE division_id=p_division AND id::text=replace(x->>'id',':partner','') AND status<>'withdrawn' AND NOT (c.review->'excluded')?id::text) THEN RAISE EXCEPTION 'Unknown rotation entrant'; END IF;
  END LOOP;
  UPDATE public.draws SET scoring_rules=scoring_rules||jsonb_build_object('americano',rotation) WHERE id=v_draw;
  FOR x IN SELECT value FROM jsonb_array_elements(rotation->'fixtures') LOOP
   IF jsonb_array_length(x->'one')<>2 OR jsonb_array_length(x->'two')<>2 OR x->'score'<>'null'::jsonb THEN RAISE EXCEPTION 'Invalid new fixture'; END IF;
   INSERT INTO public.draw_matches(draw_id,americano_fixture_key,stage,round_code,round_label,round_number,bracket_position,status,court_name,notes)
   VALUES(v_draw,x->>'id','group','americano_r'||(x->>'round'),'Americano · Round '||(x->>'round'),(x->>'round')::integer,(x->>'wave')::integer,'pending','Court '||(x->>'court'),'Americano');
  END LOOP;
 ELSE
  IF native IS NOT NULL THEN
   IF jsonb_typeof(p_draw->'entries') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Every reviewed team must appear once'; END IF;
   IF jsonb_array_length(p_draw->'entries')<>jsonb_array_length(native->'entries') OR EXISTS(
     SELECT 1 FROM jsonb_array_elements(p_draw->'entries') supplied
     WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(native->'entries') reviewed
       WHERE reviewed->'registrationId'=supplied->'source_registration_id')
   ) OR (SELECT count(DISTINCT supplied->'source_registration_id') FROM jsonb_array_elements(p_draw->'entries') supplied)
     <>jsonb_array_length(native->'entries') THEN
    RAISE EXCEPTION 'Every reviewed team must appear once';
   END IF;
  ELSIF jsonb_array_length(p_draw->'entries') IS DISTINCT FROM (SELECT count(DISTINCT ARRAY[least(lower(trim(email)),lower(trim(partner_email))),greatest(lower(trim(email)),lower(trim(partner_email)))])::integer FROM public.event_registrations WHERE division_id=p_division AND status<>'withdrawn' AND NOT (c.review->'excluded')?id::text) THEN
   RAISE EXCEPTION 'Every included team must appear once';
  END IF;
  IF jsonb_array_length(p_draw->'entries')<2 OR jsonb_array_length(p_draw->'matches')<1 THEN RAISE EXCEPTION 'At least two teams are required'; END IF;
  FOR x IN SELECT value FROM jsonb_array_elements(p_draw->'groups') LOOP
   INSERT INTO public.draw_groups(id,draw_id,name,display_order) VALUES((x->>'id')::uuid,v_draw,x->>'name',(x->>'display_order')::integer);
  END LOOP;
  FOR x IN SELECT value FROM jsonb_array_elements(p_draw->'entries') LOOP
   SELECT * INTO r FROM public.event_registrations WHERE id=(x->>'source_registration_id')::uuid AND division_id=p_division
    AND (status<>'withdrawn' OR (native IS NOT NULL AND status IS NULL)) AND NOT (c.review->'excluded')?id::text;
   IF r.id IS NULL OR NULLIF(trim(r.partner_email),'') IS NULL OR NULLIF(trim(r.partner_name),'') IS NULL THEN RAISE EXCEPTION 'Each team needs an included registration and partner'; END IF;
   IF x->>'group_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.draw_groups WHERE id=(x->>'group_id')::uuid AND draw_id=v_draw) THEN RAISE EXCEPTION 'Group belongs to another draw'; END IF;
   IF native IS NOT NULL THEN
    SELECT value INTO STRICT native_entry FROM jsonb_array_elements(native->'entries') WHERE value->>'registrationId'=r.id::text;
   END IF;
   INSERT INTO public.draw_entries(id,draw_id,source_registration_id,player_one_id,player_two_id,team_name,player_one_name,player_two_name,seed_number,seeding_value,group_id,snapshot)
   VALUES((x->>'id')::uuid,v_draw,r.id,
    CASE WHEN native IS NULL THEN (SELECT id FROM public.players WHERE lower(email)=lower(r.email) LIMIT 1)
      ELSE (SELECT id FROM public.players WHERE id=(native_entry#>>'{players,0,playerId}')::bigint) END,
    CASE WHEN native IS NULL THEN (SELECT id FROM public.players WHERE lower(email)=lower(r.partner_email) LIMIT 1)
      ELSE (SELECT id FROM public.players WHERE id=(native_entry#>>'{players,1,playerId}')::bigint) END,
    r.full_name||' / '||r.partner_name,r.full_name,r.partner_name,
    (SELECT ord::integer FROM jsonb_array_elements_text(c.review->'seeds') WITH ORDINALITY seed(value,ord)
      WHERE value=r.id::text AND (native IS NULL OR ord<=(c.configuration->>'seeded_team_count')::integer)),
    (native_entry->>'points')::numeric,(x->>'group_id')::uuid,jsonb_build_object('registration_email',r.email,'partner_email',r.partner_email));
  END LOOP;
  IF EXISTS(SELECT email FROM (SELECT lower(snapshot->>'registration_email') email FROM public.draw_entries WHERE draw_id=v_draw UNION ALL SELECT lower(snapshot->>'partner_email') FROM public.draw_entries WHERE draw_id=v_draw) people GROUP BY email HAVING count(*)>1) THEN RAISE EXCEPTION 'Each player must belong to one team only'; END IF;
  FOR x IN SELECT value FROM jsonb_array_elements(p_draw->'matches') LOOP
   IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(jsonb_build_array(x->>'entry_one_id',x->>'entry_two_id',x->>'winner_entry_id')) candidate(value) WHERE candidate.value IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.draw_entries WHERE draw_id=v_draw AND draw_entries.id=candidate.value::uuid)) THEN RAISE EXCEPTION 'Match entrant belongs to another draw'; END IF;
   INSERT INTO public.draw_matches(id,draw_id,group_id,stage,round_code,round_label,round_number,bracket_position,entry_one_id,entry_two_id,winner_entry_id,status,result_type)
   VALUES((x->>'id')::uuid,v_draw,(x->>'group_id')::uuid,x->>'stage',x->>'round_code',x->>'round_label',(x->>'round_number')::integer,(x->>'bracket_position')::integer,(x->>'entry_one_id')::uuid,(x->>'entry_two_id')::uuid,(x->>'winner_entry_id')::uuid,CASE WHEN x->>'result_type'='walkover' AND (x->>'entry_one_id' IS NULL OR x->>'entry_two_id' IS NULL) THEN 'walkover' ELSE 'pending' END,CASE WHEN x->>'result_type'='walkover' THEN 'walkover' ELSE NULL END);
  END LOOP;
  FOR x IN SELECT value FROM jsonb_array_elements(p_draw->'matches') LOOP
   IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(jsonb_build_array(x->>'winner_to_match_id',x->>'loser_to_match_id')) candidate(value) WHERE candidate.value IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.draw_matches WHERE draw_id=v_draw AND draw_matches.id=candidate.value::uuid)) THEN RAISE EXCEPTION 'Feeder belongs to another draw'; END IF;
   UPDATE public.draw_matches SET winner_to_match_id=(x->>'winner_to_match_id')::uuid,winner_to_slot=(x->>'winner_to_slot')::integer,loser_to_match_id=(x->>'loser_to_match_id')::uuid,loser_to_slot=(x->>'loser_to_slot')::integer WHERE id=(x->>'id')::uuid AND draw_id=v_draw;
  END LOOP;
 END IF;
 PERFORM public.tm_log(p_event,'draw.saved',jsonb_build_object('division_id',p_division,'draw_id',v_draw));
END $$;

-- Older direct draw editors may manage their own draws, but only the reviewed
-- RPC can attach verified SAPA Main provenance or change its frozen evidence.
create function private.tm_guard_native_sapa_draw_metadata()
returns trigger language plpgsql set search_path='' as $$
declare old_value jsonb; new_value jsonb;
begin
  if current_user not in ('anon','authenticated','service_role') then return new; end if;
  if tg_table_name='draws' then
    new_value:=jsonb_build_object('hasEdition',new.scoring_rules?'native_seed_edition','edition',new.scoring_rules->'native_seed_edition',
      'source',case when new.scoring_rules->>'ranking_source' like 'fourm:sapa-main:%' then new.scoring_rules->'ranking_source' end);
    old_value:=case when tg_op='INSERT' then '{"hasEdition":false,"edition":null,"source":null}'::jsonb else
      jsonb_build_object('hasEdition',old.scoring_rules?'native_seed_edition','edition',old.scoring_rules->'native_seed_edition',
        'source',case when old.scoring_rules->>'ranking_source' like 'fourm:sapa-main:%' then old.scoring_rules->'ranking_source' end) end;
  else
    new_value:=case when new.seeding_ranking_source like 'fourm:sapa-main:%' then to_jsonb(new.seeding_ranking_source) end;
    if tg_op='UPDATE' and old.seeding_ranking_source like 'fourm:sapa-main:%' then
      old_value:=to_jsonb(old.seeding_ranking_source);
    end if;
  end if;
  if new_value is distinct from old_value then
    raise exception 'Use reviewed 4M seeding to change SAPA Main provenance.' using errcode='42501';
  end if;
  return new;
end $$;

create function private.tm_guard_native_sapa_draw_entry()
returns trigger language plpgsql set search_path='' as $$
begin
  if current_user not in ('anon','authenticated','service_role') then return new; end if;
  if tg_op='UPDATE' and row(new.draw_id,new.source_registration_id,new.player_one_id,new.player_two_id,new.seed_number,new.seeding_value)
    is not distinct from row(old.draw_id,old.source_registration_id,old.player_one_id,old.player_two_id,old.seed_number,old.seeding_value) then
    return new;
  end if;
  if exists(select from public.draws d where d.id in (new.draw_id,case when tg_op='UPDATE' then old.draw_id end)
    and d.scoring_rules ? 'native_seed_edition') then
    raise exception 'Use reviewed 4M seeding to change frozen SAPA Main teams or points.' using errcode='42501';
  end if;
  return new;
end $$;

create trigger tm_guard_native_sapa_draw_metadata before insert or update of scoring_rules on public.draws
for each row execute function private.tm_guard_native_sapa_draw_metadata();
create trigger tm_guard_native_sapa_division_source before insert or update of seeding_ranking_source on public.tournament_divisions
for each row execute function private.tm_guard_native_sapa_draw_metadata();
create trigger tm_guard_native_sapa_draw_entry before insert or update on public.draw_entries
for each row execute function private.tm_guard_native_sapa_draw_entry();
revoke all on function private.tm_guard_native_sapa_draw_metadata(),private.tm_guard_native_sapa_draw_entry()
  from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
