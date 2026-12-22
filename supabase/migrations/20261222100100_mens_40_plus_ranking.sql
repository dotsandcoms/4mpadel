set local lock_timeout='3s';

-- Age determines the destination. The reviewed award still stores the exact
-- points calculated from the event's tier, ranking category and placement.
create function private.is_mens_40_plus_division(gender text, age_category text)
returns boolean language sql immutable set search_path='' as $$
    select coalesce(lower(btrim(gender))='men' and btrim(age_category)='40+',false)
$$;
revoke all on function private.is_mens_40_plus_division(text,text)
    from public,anon,authenticated,service_role;

-- Use the same live sign-off, reversal and finalisation evidence as award
-- history. For a 40+ event outside SAPA, require the confirmed 4M result and
-- award receipt, since there is no SAPA sign-off for that event.
create function private.ranking_award_history(p_player_id bigint, p_mens_40_only boolean)
returns table (
    event_id bigint, event_name text, start_date date, division_id uuid, division text,
    award_id uuid, player_id bigint, mens_40_plus boolean, award_position text, points integer
)
language sql stable set search_path='' as $$
    with eligible as materialized (
        select distinct a.event_id from public.player_ranking_points a
        join private.native_sapa_main_public_players p on p.id=a.player_id
        join private.event_settlement_signoffs s on s.event_id=a.event_id
        join public.tournament_divisions v on v.id=a.division_id and v.event_id=a.event_id
        where (p_player_id is null or a.player_id=p_player_id)
          and (not p_mens_40_only or private.is_mens_40_plus_division(v.gender,v.age_category))
          and s.profile_published_at=s.signed_at
    ), reviewed as materialized (
        select c.id, c.event_name, c.start_date from eligible x join public.calendar c on c.id=x.event_id
        where private.tm_finish_public_tournament(c)
          and private.tm_tournament_finished_at(c.id) is not null
          and private.settlement_requires_sapa(c.sapa_status)
          and private.event_settlement_state(c)->>'signed_at' is not null
    ), player_awards as materialized (
        select a.* from public.player_ranking_points a
        join private.native_sapa_main_public_players p on p.id=a.player_id
        join public.tournament_divisions v on v.id=a.division_id and v.event_id=a.event_id
        where (p_player_id is null or a.player_id=p_player_id)
          and (not p_mens_40_only or private.is_mens_40_plus_division(v.gender,v.age_category))
          and a.reversal_of is null and a.points>=0
          and not exists (select from public.player_ranking_points r where r.reversal_of=a.id)
    ), awards as (
        select e.id as event_id,e.event_name,e.start_date,v.id as division_id,v.name as division,
            a.id,a.player_id,private.is_mens_40_plus_division(v.gender,v.age_category) as mens_40_plus,
            coalesce(a.config_snapshot->>'final_placement',a.config_snapshot#>>'{points_rule,round_label}',a.round_code) as award_position,a.points
        from reviewed e
        join lateral private.tm_rankings_handoff_candidates(e.id,null,null,null) h on true
        join public.tournament_divisions v on v.id=h.division_id and v.event_id=e.id
        join player_awards a on a.event_id=e.id and a.division_id=v.id
        where a.config_snapshot->>'source'='native_draw' and a.config_snapshot->>'draw_id'=h.draw_id::text

        union all

        select e.id,e.event_name,e.start_date,v.id,v.name,a.id,a.player_id,private.is_mens_40_plus_division(v.gender,v.age_category),
            coalesce(a.config_snapshot->>'label',a.config_snapshot->>'final_placement',a.config_snapshot#>>'{points_rule,round_label}',a.round_code),a.points
        from player_awards a
        join public.calendar e on e.id=a.event_id
        join public.tournament_divisions v on v.id=a.division_id and v.event_id=e.id
        left join public.draws d on d.id::text=a.config_snapshot->>'draw_id'
          and d.event_id=e.id and d.division_id=v.id and d.draw_kind='main'
          and d.status='completed' and d.completed_at is not null
        left join public.tournament_finalisations f on f.division_id=v.id and f.event_id=e.id
        where private.tm_confirmation_event(e)
          and (
            (e.is_quick_event is true and private.settlement_requires_sapa(e.sapa_status))
            or (private.is_mens_40_plus_division(v.gender,v.age_category)
                and not coalesce(private.settlement_requires_sapa(e.sapa_status),false)
                and (e.is_quick_event is true or private.tm_tournament_finished_at(e.id) is not null))
          )
          and v.cancelled_at is null and v.is_active is distinct from false
          and (
            -- Tournament Manager awards have a durable receipt for the exact
            -- player, placement rule and amount. A newer review supersedes it.
            (a.config_snapshot->>'source'='native_draw' and d.format in ('knockout','group_knockout','group_only')
              and f.fingerprint=public.tm_result_fingerprint(v.id)
              and exists (
                select from private.admin_native_ranking_award_reviews r
                where r.event_id=e.id and r.division_id=v.id and r.draw_id=d.id
                  and r.confirmed_at>=f.finalised_at
                  and r.receipt @> jsonb_build_object('version',1,'reviewToken',r.token,
                    'eventId',e.id::text,'divisionId',v.id::text,'drawId',d.id::text,
                    'awards',jsonb_build_array(jsonb_build_object('id',a.id::text,
                      'playerId',a.player_id::text,'roundCode',a.round_code,'points',a.points)))))
            or
            -- The standalone Quick Event workflow saves the reviewed award
            -- directly, including official standings that have no draw.
            (e.is_quick_event is true and a.config_snapshot->>'source'='quick_event_standings'
              and a.config_snapshot#>>'{points_rule,round_code}'=a.round_code
              and a.config_snapshot#>'{points_rule,points}'=to_jsonb(a.points)
              and ((a.config_snapshot->>'method'='official_standings' and a.config_snapshot->'draw_id'='null'::jsonb
                    and not exists (select from public.draws current_draw
                      where current_draw.event_id=e.id and current_draw.status<>'archived'))
                or (d.format=a.config_snapshot->>'method' and d.completed_at<=a.created_at
                    and (f.division_id is null or (f.finalised_at<=a.created_at
                      and f.fingerprint=public.tm_result_fingerprint(v.id)))
                    and not exists (select from public.draw_matches m
                      where m.draw_id=d.id and m.updated_at>a.created_at))))
          )
    )
    select a.event_id::bigint,a.event_name::text,a.start_date,a.division_id,a.division::text,
        a.id,a.player_id,a.mens_40_plus,a.award_position,a.points
    from awards a
$$;

create or replace function private.sapa_profile_event_points(p_player_id bigint) returns jsonb
language sql stable security definer set search_path='' as $$
    select coalesce(jsonb_agg(jsonb_build_object(
        'eventId',a.event_id::text,'eventName',a.event_name,'date',a.start_date,
        'divisionId',a.division_id::text,'division',a.division,'position',a.award_position,'points',a.points,
        'rankingScope',case when a.mens_40_plus then 'mens-40-plus' else 'sapa-main' end
    ) order by a.start_date desc,a.event_id desc,a.division_id,a.award_id),'[]'::jsonb)
    from private.ranking_award_history(p_player_id,false) a
    where p_player_id is not null
$$;

-- Older mobile versions add every row from this endpoint to SAPA Main.
-- Keep that contract safe while offering a separate all-awards history read.
create function private.sapa_main_profile_awards(p_player_id bigint) returns jsonb
language sql stable security definer set search_path='' as $$
    select coalesce(jsonb_agg(award order by ordinal),'[]'::jsonb)
    from jsonb_array_elements(private.sapa_profile_event_points(p_player_id))
        with ordinality as history(award,ordinal)
    where award->>'rankingScope'='sapa-main'
$$;
create or replace function public.sapa_profile_event_points(p_player_id bigint) returns jsonb
language sql stable security invoker set search_path=''
    return private.sapa_main_profile_awards(p_player_id);

create function public.sapa_profile_award_history(p_player_id bigint) returns jsonb
language sql stable security invoker set search_path=''
    return private.sapa_profile_event_points(p_player_id);

revoke all on function private.ranking_award_history(bigint,boolean)
    from public,anon,authenticated,service_role;
revoke all on function private.sapa_main_profile_awards(bigint), public.sapa_profile_award_history(bigint)
    from public,anon,authenticated,service_role;
grant execute on function private.sapa_main_profile_awards(bigint), public.sapa_profile_award_history(bigint)
    to anon,authenticated;

do $profile_readers$
declare
    edit record;
    definition text;
begin
    for edit in select * from (values
        ('private.refresh_sapa_profile_points()'::regprocedure,
            'private.sapa_profile_event_points(profile.id)', 'private.sapa_main_profile_awards(profile.id)'),
        ('public.admin_latest_player_sapa_awards(bigint[])'::regprocedure,
            'public.sapa_profile_event_points(id)', 'public.sapa_profile_award_history(id)')
    ) as readers(routine,original,replacement) loop
        definition:=pg_get_functiondef(edit.routine);
        if cardinality(string_to_array(definition,edit.original))<>2 then
            raise exception 'Unexpected award reader definition for %',edit.routine using errcode='55000';
        end if;
        execute replace(definition,edit.original,edit.replacement);
    end loop;
end $profile_readers$;

-- Use the existing SAPA Men Over 40 edition. Both cache keys identify
-- SAPA men's doubles exactly. A short or ambiguous cache cannot establish
-- positions across the full field.
create function private.sapa_mens_40_baseline()
returns table (participant_id text, provider_id text, player_name text, points numeric)
language sql stable set search_path='' as $$
    with category as (
        select 'https://api.rankedin.com/v1/Ranking/GetRankingsAsync?rankingId=15809&rankingType=3&ageGroup=3&weekFromNow=0&language=en&skip=0&take=' as url
    ), snapshots as materialized (
        select c.url,c.updated_at,c.payload::jsonb as payload
        from public.rankedin_cache c cross join category k
        where c.url in (k.url||'1000',k.url||'10000')
    ), provider_rows as materialized (
        select s.url,r#>>'{Participant,Id}' participant_id,
            nullif(upper(btrim(r->>'RankedinId')),'') declared_id,
            upper(substring(r->>'ParticipantUrl' from '(?i)^(?:https://(?:www\.)?rankedin\.com)?/en/player/(R[0-9]{9})(?:[/#?]|$)')) url_id,
            btrim(r->>'Name') player_name,
            case when jsonb_typeof(r#>'{ParticipantPoints,Points}')='number'
                then (r#>>'{ParticipantPoints,Points}')::numeric end points,
            r#>>'{ParticipantPoints,AgeGroup}' age_group,
            r#>>'{ParticipantPoints,RankingParticipantId}' points_participant_id,
            left(r#>>'{ParticipantPoints,RankingDate}',10) edition
        from snapshots s
        cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload->'Payload')='array'
            then s.payload->'Payload' else '[]'::jsonb end) r
    ), candidates as materialized (
        select p.*,coalesce(p.declared_id,p.url_id) as provider_id,
            p.declared_id is null or p.url_id is null or p.declared_id=p.url_id as consistent_id
        from provider_rows p
    ), verified as (
        select s.url
        from snapshots s
        join lateral (
            select count(*) entries,count(distinct participant_id) participants,
                count(provider_id) linked,count(distinct provider_id) unique_links,
                count(distinct edition) editions,
                bool_and(coalesce(participant_id ~ '^[1-9][0-9]*$',false)
                    and (provider_id is null or provider_id ~ '^R[0-9]{9}$') and consistent_id
                    and coalesce(player_name<>'',false) and coalesce(points>=0,false)
                    and (points_participant_id is null or points_participant_id=participant_id)
                    and (age_group is null or age_group='3')) valid_rows
            from candidates c where c.url=s.url
        ) checkup on true
        where checkup.entries between 1 and 10000
          and s.payload->'TotalCount'=to_jsonb(checkup.entries)
          and checkup.entries=checkup.participants and checkup.linked=checkup.unique_links
          and checkup.editions<=1 and checkup.valid_rows is true
        order by s.updated_at desc,s.url
        limit 1
    )
    select c.participant_id,c.provider_id,c.player_name,c.points
    from verified v join candidates c on c.url=v.url
$$;

-- Only native, self-run events are added to the historic SAPA totals.
-- Provider-linked events stay on the provider side of this calculation.
create function private.sapa_mens_40_native_awards()
returns table (
    event_id bigint,event_name text,start_date date,division_id uuid,division text,
    award_id uuid,player_id bigint,award_position text,points integer
)
language sql stable set search_path='' as $$
    with ranking_day as (
        select (now() at time zone 'Africa/Johannesburg')::date as today
    )
    select a.event_id,a.event_name,a.start_date,a.division_id,a.division,
        a.award_id,a.player_id,a.award_position,a.points
    from private.ranking_award_history(null,true) a
    join public.calendar c on c.id=a.event_id
    cross join ranking_day d
    where a.start_date>d.today-interval '1 year' and a.start_date<=d.today
      and nullif(btrim(c.rankedin_id::text),'') is null
      and nullif(btrim(c.rankedin_url),'') is null
$$;

create function private.sapa_mens_40_standings()
returns table (
    player_id bigint,provider_id text,participant_id text,player_name text,standing bigint,points numeric
)
language sql stable set search_path='' as $$
    with baseline as materialized (
        select * from private.sapa_mens_40_baseline()
    ), identities as materialized (
        select upper(btrim(p.rankedin_id::text)) as provider_id,min(p.id) player_id,count(*) profiles
        from public.players p
        where upper(btrim(p.rankedin_id::text)) ~ '^R[0-9]{9}$'
        group by 1
    ), public_links as materialized (
        select i.provider_id,i.player_id
        from identities i join private.native_sapa_main_public_players p on p.id=i.player_id
        where i.profiles=1
    ), totals as materialized (
        select a.player_id,sum(a.points) as points
        from private.sapa_mens_40_native_awards() a
        group by a.player_id having sum(a.points)>0
    ), merged as (
        select i.player_id,b.provider_id,b.participant_id,b.player_name,
            b.points+coalesce(t.points,0) as points
        from baseline b
        left join public_links i on i.provider_id=b.provider_id
        left join totals t on t.player_id=i.player_id
        union all
        select t.player_id,i.provider_id,null::text,p.name,t.points::numeric
        from totals t
        join private.native_sapa_main_public_players p on p.id=t.player_id
        join public.players stored on stored.id=t.player_id
        left join public_links i on i.player_id=t.player_id
        where (nullif(btrim(stored.rankedin_id::text),'') is null or i.provider_id is not null)
          and not exists (select from baseline b where b.provider_id=i.provider_id)
    )
    select m.player_id,m.provider_id,m.participant_id,m.player_name,
        rank() over(order by m.points desc),m.points
    from merged m
    where exists(select from baseline)
$$;

create function public.get_public_mens_40_plus_rankings(p_take integer default 1000)
returns jsonb language sql stable security definer set search_path='' as $$
    with page as (
        select *
        from private.sapa_mens_40_standings() s
        order by s.standing,s.player_id,s.participant_id
        limit least(greatest(coalesce(p_take,1000),1),10000)
    )
    select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'playerId',p.player_id::text,'rankedinId',p.provider_id,'participantId',p.participant_id,
        'name',p.player_name,'rank',p.standing,'points',p.points
    )) order by p.standing,p.player_id,p.participant_id)
    from page p
$$;

create function public.get_public_mens_40_plus_player(p_player_id bigint)
returns jsonb language sql stable security definer set search_path='' as $$
    select jsonb_build_object(
        'playerId',s.player_id::text,'rank',s.standing,'points',s.points,
        'participantId',s.participant_id,
        'details',coalesce((
            select jsonb_agg(jsonb_build_object(
                'date',to_char(a.start_date,'DD/MM/YYYY'),'name',a.event_name,'class',a.division,
                'place',a.award_position,'event_type','Tournament','points',a.points,
                'eventId',a.event_id::text,'counted',true
            ) order by a.start_date desc,a.event_id desc,a.division_id,a.award_id)
            from private.sapa_mens_40_native_awards() a where a.player_id=s.player_id
        ),'[]'::jsonb)
    )
    from private.sapa_mens_40_standings() s where s.player_id=p_player_id
$$;

revoke all on function private.sapa_mens_40_baseline(),private.sapa_mens_40_native_awards(),
    private.sapa_mens_40_standings(),public.get_public_mens_40_plus_rankings(integer),
    public.get_public_mens_40_plus_player(bigint) from public,anon,authenticated,service_role;
grant execute on function public.get_public_mens_40_plus_rankings(integer),
    public.get_public_mens_40_plus_player(bigint) to anon,authenticated;
-- A previously published edition must keep its reviewed totals and evidence.
-- If a counted source is now disallowed, let readers use the provider baseline
-- until a corrected edition is reviewed and activated.
create function private.sapa_main_edition_has_counted_mens_40_plus(
    p_category text, p_edition_revision integer, p_breakdown_revision integer
) returns boolean language sql stable strict set search_path='' as $$
    select p_category='men' and exists (
        select from private.native_ranking_breakdown_rows r
        join public.tournament_divisions d on d.event_id=r.event_id and d.id=case
            when private.native_breakdown_is_uuid(r.division_id) then r.division_id::uuid end
        where r.category=p_category and r.edition_revision=p_edition_revision
            and r.revision=p_breakdown_revision and r.counted is true
            and private.is_mens_40_plus_division(d.gender,d.age_category)
    )
$$;
revoke all on function private.sapa_main_edition_has_counted_mens_40_plus(text,integer,integer)
    from public,anon,authenticated,service_role;

-- Preserve the deployed functions' permissions, result contracts and later
-- changes to ranking limits, round robins and unlinked-player awards. Require
-- one matching insertion point per function so schema drift fails the migration.
do $mens_40_main_editions$
declare
    target record;
    definition text;
begin
    for target in select * from (values
        ('private.native_sapa_award_division(text,date,uuid)',
         $old$  event_date:=coalesce(event.end_date,event.start_date);$old$,
         $new$  if private.is_mens_40_plus_division(division.gender,division.age_category) then
    return jsonb_build_object('issue',label||' is reserved for Men Over 40 standings.');
  end if;
  event_date:=coalesce(event.end_date,event.start_date);$new$),
        ('public.list_admin_native_sapa_award_divisions(text,date,date,date,integer,integer,text)',
         $old$        and lower(btrim(d.gender))=(case p_category when 'men' then 'men' else 'ladies' end)$old$,
         $new$        and lower(btrim(d.gender))=(case p_category when 'men' then 'men' else 'ladies' end)
        and private.is_mens_40_plus_division(d.gender,d.age_category) is not true$new$),
        ('private.review_native_sapa_public_edition(text,integer,uuid,uuid)',
         $old$    select a.* into current_public from private.native_sapa_public_editions a where a.category=p_category;$old$,
         $new$    if private.sapa_main_edition_has_counted_mens_40_plus(p_category,p_revision,breakdown.revision) then
        raise exception 'Review a corrected SAPA Main edition without Men Over 40 awards' using errcode='40001';
    end if;
    select a.* into current_public from private.native_sapa_public_editions a where a.category=p_category;$new$),
        ('public.activate_native_sapa_public_edition(text,integer,text,boolean)',
         $old$    if active.edition_revision=p_revision and active.actor_id=actor and active.session_id=session_id and active.review_key=p_review_key then$old$,
         $new$    if active.edition_revision=p_revision and active.actor_id=actor and active.session_id=session_id
        and active.review_key=p_review_key
        and not private.sapa_main_edition_has_counted_mens_40_plus(active.category,active.edition_revision,active.breakdown_revision) then$new$),
        ('public.get_public_native_sapa_main_ranking_edition(text,integer)',
         $old$        where a.category=p_category$old$,
         $new$        where a.category=p_category
            and not private.sapa_main_edition_has_counted_mens_40_plus(a.category,a.edition_revision,a.breakdown_revision)$new$),
        ('public.get_public_native_sapa_main_ranking_player(text)',
         $old$    left join private.native_sapa_public_editions a on a.category=c.category$old$,
         $new$    left join private.native_sapa_public_editions a on a.category=c.category
        and not private.sapa_main_edition_has_counted_mens_40_plus(a.category,a.edition_revision,a.breakdown_revision)$new$),
        ('public.get_public_native_ranking_breakdown(text,text,integer)',
         $old$        where a.category=p_category and s.revision=p_edition_revision and r.player_id=p_player_id::bigint$old$,
         $new$        where a.category=p_category and s.revision=p_edition_revision and r.player_id=p_player_id::bigint
            and not private.sapa_main_edition_has_counted_mens_40_plus(a.category,a.edition_revision,a.breakdown_revision)$new$)
    ) as edits(signature,anchor,replacement) loop
        definition := pg_get_functiondef(to_regprocedure(target.signature));
        if definition is null or length(definition)-length(replace(definition,target.anchor,''))<>length(target.anchor) then
            raise exception 'Unexpected SAPA rankings predecessor for %',target.signature;
        end if;
        execute replace(definition,target.anchor,target.replacement);
    end loop;
end $mens_40_main_editions$;

-- Remove previously cached Main contributions during rollout. The scheduled
-- refresh also continues to handle corrections, reversals and expiry.
select private.refresh_sapa_profile_points();
notify pgrst,'reload schema';
