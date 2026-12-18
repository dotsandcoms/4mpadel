set local lock_timeout = '3s';

-- Policy follows the date of the standings, including when an older edition
-- is reviewed again. Eligibility remains a single rolling 12-month window.
create function private.sapa_main_event_limit(edition date) returns integer
language sql immutable strict set search_path = '' as $$
    select case when edition >= date '2027-01-01' then 10 else 8 end
$$;
revoke all on function private.sapa_main_event_limit(date) from public,anon,authenticated,service_role;

alter table private.native_sapa_award_edition_reviews
    drop constraint native_sapa_award_edition_reviews_counted_limit_check,
    add constraint native_sapa_award_edition_reviews_counted_limit_check
        check (counted_limit = private.sapa_main_event_limit(edition));

-- Keep the reviewed award planner, receipt checks, evidence and RPC grants.
-- The planner already orders each player's results by points, date and IDs,
-- rejects overlapping divisions and records the full history with counted flags.
do $limits$
declare
    target record;
    definition text;
    revised text;
begin
    for target in select * from (values
        ('public.list_admin_native_sapa_award_divisions(text,date,date,date,integer,integer,text)','357d010b61fba1b7aac0b70953ef75fe'),
        ('private.plan_admin_native_sapa_ranking_edition(text,date,uuid[],integer)','44f619bf134de09f21d13e65c6f062e8'),
        ('public.review_admin_native_sapa_ranking_edition(text,date,uuid[],text,integer)','38521665192feb66017d7f26d5a0e6b0'),
        ('private.write_native_sapa_awards_breakdown(private.native_sapa_main_ranking_editions,text,jsonb,uuid)','515d36f3da4e46952acfb2a299db926d'),
        ('public.get_public_native_ranking_breakdown(text,text,integer)','e9982e55ff96f0b1913fb37abf244b40')
    ) as f(signature,hash) loop
        select pg_get_functiondef(p.oid) into definition from pg_proc p
          where p.oid=to_regprocedure(target.signature)
            and md5(regexp_replace(p.prosrc,'[[:space:]]+','','g'))=target.hash;
        revised := replace(definition, 'p_counted_limit is distinct from 8',
            'p_counted_limit is distinct from private.sapa_main_event_limit(p_edition)');
        revised := replace(revised, 'Best 8 tournaments policy', 'event limit for that edition');
        revised := replace(revised, 'approved Best 8 tournament policy', 'approved event limit for that edition');
        revised := replace(revised, $old$'sapa_main_best_8_rolling_12_months'$old$,
            $new$format('sapa_main_best_%s_rolling_12_months',private.sapa_main_event_limit(p_edition))$new$);
        revised := replace(revised, 't.counted>8', 't.counted>private.sapa_main_event_limit(p_edition.edition)');
        revised := replace(revised, 'filter(where r.counted) between 1 and 8',
            'filter(where r.counted) between 1 and private.sapa_main_event_limit((select edition from selected))');
        if revised is not distinct from definition then
            raise exception 'Unexpected SAPA ranking predecessor for %',target.signature;
        end if;
        execute revised;
    end loop;
end $limits$;
