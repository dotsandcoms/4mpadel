-- Profile history can read confirmed Quick Event awards before event sign-off.
-- Ordinary SAPA tournaments continue to use their signed publication evidence.
create or replace function private.sapa_profile_event_points(p_player_id bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
    with eligible as materialized (
        select distinct a.event_id from public.player_ranking_points a
        join private.native_sapa_main_public_players p on p.id=a.player_id
        join private.event_settlement_signoffs s on s.event_id=a.event_id
        where a.player_id=p_player_id and s.profile_published_at=s.signed_at
    ), reviewed as materialized (
        select c.id, c.event_name, c.start_date from eligible x join public.calendar c on c.id=x.event_id
        where private.tm_finish_public_tournament(c)
          and private.tm_tournament_finished_at(c.id) is not null
          and private.settlement_requires_sapa(c.sapa_status)
          and private.event_settlement_state(c)->>'signed_at' is not null
    ), player_awards as materialized (
        select a.* from public.player_ranking_points a
        join private.native_sapa_main_public_players p on p.id=a.player_id
        where a.player_id=p_player_id and a.reversal_of is null and a.points>=0
          and not exists (select from public.player_ranking_points r where r.reversal_of=a.id)
    ), awards as (
        select e.id as event_id,e.event_name,e.start_date,v.id as division_id,v.name as division,
            a.id,coalesce(a.config_snapshot->>'final_placement',a.config_snapshot#>>'{points_rule,round_label}',a.round_code) as position,a.points
        from reviewed e
        join lateral private.tm_rankings_handoff_candidates(e.id,null,null,null) h on true
        join public.tournament_divisions v on v.id=h.division_id and v.event_id=e.id
        join player_awards a on a.event_id=e.id and a.division_id=v.id
        where a.config_snapshot->>'source'='native_draw' and a.config_snapshot->>'draw_id'=h.draw_id::text

        union all

        select e.id,e.event_name,e.start_date,v.id,v.name,a.id,
            coalesce(a.config_snapshot->>'label',a.config_snapshot->>'final_placement',a.config_snapshot#>>'{points_rule,round_label}',a.round_code),a.points
        from player_awards a
        join public.calendar e on e.id=a.event_id
        join public.tournament_divisions v on v.id=a.division_id and v.event_id=e.id
        left join public.draws d on d.id::text=a.config_snapshot->>'draw_id'
          and d.event_id=e.id and d.division_id=v.id and d.draw_kind='main'
          and d.status='completed' and d.completed_at is not null
        left join public.tournament_finalisations f on f.division_id=v.id and f.event_id=e.id
        where e.is_quick_event is true and private.tm_confirmation_event(e)
          and private.settlement_requires_sapa(e.sapa_status)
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
            (a.config_snapshot->>'source'='quick_event_standings'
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
    select coalesce(jsonb_agg(jsonb_build_object(
        'eventId',event_id::text,'eventName',event_name,'date',start_date,
        'divisionId',division_id::text,'division',division,'position',position,'points',points
    ) order by start_date desc,event_id desc,division_id,id),'[]'::jsonb)
    from awards
$$;
