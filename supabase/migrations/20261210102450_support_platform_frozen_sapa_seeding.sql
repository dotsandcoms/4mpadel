-- Platform and event-delegated staff can explicitly choose an official 4M SAPA
-- Main edition. Keep organiser RPCs and the legacy ranking-source paths intact.

create function private.tm_platform_native_seeding_allowed(p_event bigint,p_capability text)
returns boolean language sql stable set search_path='' as $$
    select exists (
        select from public.admin_sidebar_permissions p
        where lower(p.email)=lower(auth.jwt()->>'email') and p.role='super_admin'
    ) or exists (
        select from public.tournament_access a
        where a.event_id=p_event and a.user_id=auth.uid() and p_capability=any(a.capabilities)
    )
$$;

create function private.tm_platform_native_seeding_scope(p_event bigint,p_capability text,p_lock boolean)
returns public.calendar language plpgsql set search_path='' as $$
declare
    event public.calendar;
begin
    if auth.jwt()->>'role' is distinct from 'authenticated'
        or private.permission_actor_active() is distinct from true then
        raise exception 'Sign in again to prepare this tournament' using errcode='42501';
    end if;
    if not private.tm_platform_native_seeding_allowed(p_event,p_capability) then
        raise exception 'You do not have % access for this tournament',p_capability using errcode='42501';
    end if;

    if p_lock then
        perform 1 from auth.users u join auth.sessions s on s.user_id=u.id
        where u.id=auth.uid() and s.id::text=auth.jwt()->>'session_id'
            and (s.not_after is null or s.not_after>clock_timestamp()) for share of u,s nowait;
        if not found or private.permission_actor_active() is distinct from true then
            raise exception 'Sign in again to prepare this tournament' using errcode='42501';
        end if;
        perform 1 from public.admin_sidebar_permissions p where lower(p.email)=lower(auth.jwt()->>'email')
            and p.role='super_admin' order by p.email for share nowait;
        perform 1 from public.tournament_access a where a.event_id=p_event and a.user_id=auth.uid() for share nowait;
        if not private.tm_platform_native_seeding_allowed(p_event,p_capability) then
            raise exception 'You do not have % access for this tournament',p_capability using errcode='42501';
        end if;
        select c.* into event from public.calendar c where c.id=p_event for share nowait;
    else
        select c.* into event from public.calendar c where c.id=p_event;
    end if;

    if event.id is null or event.is_manual is distinct from true or event.cancelled_at is not null
        or lower(btrim(coalesce(event.event_status,''))) in ('cancelled','canceled','withdrawn','archived')
        or private.tm_tournament_finished_at(p_event) is not null then
        raise exception 'Choose an active 4M event in the reviewed scope' using errcode='42501';
    end if;
    return event;
exception when lock_not_available then
    raise exception 'Tournament access or settings are changing. Reload and try again' using errcode='40001';
end;
$$;

create function private.tm_platform_native_roster_eligible(p_event bigint,p_division uuid,p_review jsonb)
returns boolean language sql stable set search_path='' as $$
    -- Use the current licence register and the same documented participation
    -- exceptions as organiser preparation.
    select not exists (
        select from public.event_registrations r
        where r.event_id=p_event and r.division_id=p_division
            and r.status not in ('withdrawn','cancelled','canceled') and not p_review->'excluded' ? r.id::text
            and not coalesce(jsonb_typeof(p_review->'exceptions'->r.id::text)='string'
                and nullif(btrim(p_review->'exceptions'->>r.id::text),'') is not null,false)
            and (lower(coalesce(r.payment_status,'')) not in ('paid','comped') or (
                not private.tm_division_licence_optional(p_division)
                and exists (
                    select from unnest(array[r.email,r.partner_email]) entry(email)
                    where nullif(btrim(entry.email),'') is not null and not exists (
                        select from public.players p
                        cross join lateral (select public.player_license_eligibility(p.id,p_event) details) licence
                        where btrim(lower(p.email))=btrim(lower(entry.email))
                            and (licence.details->'full'='true'::jsonb or licence.details->'temporary'='true'::jsonb)
                    )
                )
            ))
    )
$$;

revoke all on function private.tm_platform_native_seeding_allowed(bigint,text),
    private.tm_platform_native_seeding_scope(bigint,text,boolean),
    private.tm_platform_native_roster_eligible(bigint,uuid,jsonb)
from public,anon,authenticated,service_role;

-- The existing reviewed routines retain their signatures and grants. Refuse to
-- patch a predecessor if its insertion points differ from the reviewed source.
do $migration$
declare
    patch record;
    definition text;
begin
    if exists (
        select from (values
            ('private.tm_fixed_native_sapa_review(bigint,uuid,text,integer,uuid)'::regprocedure,'b8c5c71ea21f2c581327557a7d5ec6e7'),
            -- Live has annual and revoked temporary licence checks (20261015093222)
            -- plus the per-division switch installed by 20261209064613 above.
            ('public.tm_confirm(bigint,uuid,text,jsonb,integer)'::regprocedure,'dfeaba47a4ff45bc649af72b5ef95159'),
            ('public.tm_save_draw(bigint,uuid,integer,jsonb)'::regprocedure,'94a0cf4801f1c53c201ffe370e0d8397'),
            ('public.tm_publish_draw(bigint,uuid,timestamptz)'::regprocedure,'87439086cf6fd14e455e931b6d8f146b')
        ) expected(routine,body_hash)
        join pg_proc p on p.oid=expected.routine
        where md5(regexp_replace(p.prosrc,'[[:space:]]+','','g')) is distinct from expected.body_hash
    ) then
        raise exception 'Platform frozen seeding requires the reviewed Tournament Manager predecessors' using errcode='55000';
    end if;

    for patch in select * from (values
        ('private.tm_fixed_native_sapa_review(bigint,uuid,text,integer,uuid)'::regprocedure,
         $old$    if p_organisation is null then
        raise exception 'Open the hosted event in its organisation workspace to use 4M SAPA seeds' using errcode='42501';
    end if;
$old$,$new$$new$),
        ('private.tm_fixed_native_sapa_review(bigint,uuid,text,integer,uuid)'::regprocedure,
         $old$    perform private.tm_fixed_draw_scope(p_event,p_organisation,false);$old$,
         $new$    if p_organisation is null then
        perform private.tm_platform_native_seeding_scope(p_event,'seeds',false);
    else
        perform private.tm_fixed_draw_scope(p_event,p_organisation,false);
    end if;$new$),
        ('private.tm_fixed_native_sapa_review(bigint,uuid,text,integer,uuid)'::regprocedure,
         $old$    perform private.tm_fixed_draw_scope(p_event,p_organisation,true);$old$,
         $new$    if p_organisation is null then
        perform private.tm_platform_native_seeding_scope(p_event,'seeds',true);
    else
        perform private.tm_fixed_draw_scope(p_event,p_organisation,true);
    end if;$new$),
        ('private.tm_fixed_native_sapa_review(bigint,uuid,text,integer,uuid)'::regprocedure,
         $old$        raise exception 'Confirm the current players and licence checks before reviewing SAPA Main seeds' using errcode='40001';
    end if;$old$,
         $new$        if p_organisation is null then
            raise exception 'Confirm the current players and licence checks before reviewing SAPA Main seeds'
                using errcode='40001',detail='TM_NATIVE_SEED_PLAYER_REVIEW_REQUIRED';
        end if;
        raise exception 'Confirm the current players and licence checks before reviewing SAPA Main seeds' using errcode='40001';
    end if;
    if p_organisation is null and not private.tm_platform_native_roster_eligible(p_event,p_division,reviewed_confirmation.review) then
        raise exception 'Review payment and licence exceptions for the current players before reviewing SAPA Main seeds'
            using errcode='40001',detail='TM_NATIVE_SEED_PLAYER_REVIEW_REQUIRED';
    end if;$new$),
        ('public.tm_confirm(bigint,uuid,text,jsonb,integer)'::regprocedure,
         $old$ IF c.revision<>p_expected THEN RAISE EXCEPTION 'Preparation changed elsewhere. Reload.'; END IF;
 IF p_kind='players' THEN$old$,
         $new$ IF c.revision<>p_expected THEN RAISE EXCEPTION 'Preparation changed elsewhere. Reload.'; END IF;
 IF c.configuration->>'ranking_source' LIKE 'fourm:sapa-main:%' THEN
  PERFORM private.tm_platform_native_seeding_scope(p_event,CASE WHEN p_kind='players' THEN 'players' ELSE 'seeds' END,true);
  PERFORM private.tm_fixed_draw_lock_division(p_event,p_division);
 END IF;
 IF p_kind='players' THEN$new$),
        ('public.tm_confirm(bigint,uuid,text,jsonb,integer)'::regprocedure,
         $old$  UPDATE public.tournament_confirmations SET review=v_review,players_fingerprint=public.tm_player_fingerprint(p_division),players_confirmed_at=now(),seeds_confirmed_at=NULL WHERE division_id=p_division;
 ELSIF p_kind='seeds' THEN$old$,
         $new$  IF private.permission_actor_active() AND private.tm_platform_native_seeding_allowed(p_event,'players') THEN
   v_review:=v_review||jsonb_build_object('_host_licences',private.tm_fixed_draw_licences(p_event,p_division));
  END IF;
  UPDATE public.tournament_confirmations SET review=v_review,players_fingerprint=public.tm_player_fingerprint(p_division),players_confirmed_at=now(),seeds_confirmed_at=NULL WHERE division_id=p_division;
 ELSIF p_kind='seeds' THEN
  IF c.configuration->>'ranking_source' LIKE 'fourm:sapa-main:%' THEN
   RAISE EXCEPTION 'Review the 4M edition to confirm native SAPA Main seeding' USING ERRCODE='22023';
  END IF;$new$),
        ('public.tm_confirm(bigint,uuid,text,jsonb,integer)'::regprocedure,
         $old$  cfg:=p_payload;
  IF COALESCE(cfg->>'format','')$old$,
         $new$  cfg:=p_payload;
  IF cfg ?| array['native_seed_edition','native_seeding'] OR cfg->>'ranking_source' LIKE 'fourm:sapa-main:%' THEN
   RAISE EXCEPTION 'Review the 4M edition to confirm native SAPA Main seeding' USING ERRCODE='22023';
  END IF;
  IF COALESCE(cfg->>'format','')$new$),
        ('public.tm_confirm(bigint,uuid,text,jsonb,integer)'::regprocedure,
         $old$  UPDATE public.tournament_confirmations SET configuration=cfg,format_confirmed_at=now(),seeds_confirmed_at=CASE WHEN configuration->>'format' IS DISTINCT FROM cfg->>'format' THEN NULL ELSE seeds_confirmed_at END WHERE division_id=p_division;$old$,
         $new$  UPDATE public.tournament_confirmations SET configuration=cfg,format_confirmed_at=now(),
   review=CASE WHEN configuration->>'ranking_source' LIKE 'fourm:sapa-main:%' THEN review-'native_seeding' ELSE review END,
   seeds_confirmed_at=CASE WHEN configuration->>'format' IS DISTINCT FROM cfg->>'format'
       OR configuration->>'ranking_source' LIKE 'fourm:sapa-main:%' THEN NULL ELSE seeds_confirmed_at END
   WHERE division_id=p_division;$new$),
        ('public.tm_save_draw(bigint,uuid,integer,jsonb)'::regprocedure,
         $old$ IF d.id IS NOT NULL AND d.status<>'draft' THEN RAISE EXCEPTION 'Published draws cannot be regenerated'; END IF;$old$,
         $new$ IF d.id IS NOT NULL AND d.status<>'draft' THEN RAISE EXCEPTION 'Published draws cannot be regenerated'; END IF;
 IF c.configuration->>'ranking_source' LIKE 'fourm:sapa-main:%'
     OR d.scoring_rules ? 'native_seed_edition' OR d.scoring_rules->>'ranking_source' LIKE 'fourm:sapa-main:%' THEN
  PERFORM private.tm_platform_native_seeding_scope(p_event,'draws',true);
  PERFORM private.tm_fixed_draw_lock_division(p_event,p_division);
  PERFORM private.tm_fixed_draw_lock_draft(p_event,d.id,private.tm_fixed_draw_token(d.id),true);
  IF c.configuration->>'ranking_source' LIKE 'fourm:sapa-main:%' THEN
   PERFORM private.tm_fixed_draw_save(p_event,p_division,d.id,p_expected,p_draw);
   RETURN;
  END IF;
 END IF;$new$),
        ('public.tm_publish_draw(bigint,uuid,timestamptz)'::regprocedure,
         $old$DECLARE d public.draws; c public.tournament_confirmations;$old$,
         $new$DECLARE d public.draws; c public.tournament_confirmations; reviewed_event public.calendar;$new$),
        ('public.tm_publish_draw(bigint,uuid,timestamptz)'::regprocedure,
         $old$ SELECT * INTO c FROM public.tournament_confirmations WHERE division_id=d.division_id;$old$,
         $new$ SELECT * INTO c FROM public.tournament_confirmations WHERE division_id=d.division_id;
 IF c.configuration->>'ranking_source' LIKE 'fourm:sapa-main:%'
     OR d.scoring_rules ? 'native_seed_edition' OR d.scoring_rules->>'ranking_source' LIKE 'fourm:sapa-main:%' THEN
  reviewed_event:=private.tm_platform_native_seeding_scope(p_event,'draws',true);
  PERFORM private.tm_fixed_draw_lock_division(p_event,d.division_id);
  PERFORM private.tm_fixed_draw_lock_draft(p_event,d.id,private.tm_fixed_draw_token(d.id),false);
  PERFORM private.tm_fixed_draw_publish(reviewed_event,d,p_expected);
  RETURN;
 END IF;$new$)
    ) reviewed(routine,previous,replacement) loop
        definition:=pg_get_functiondef(patch.routine);
        if cardinality(string_to_array(definition,patch.previous))<>2 then
            raise exception 'The installed Tournament Manager routine changed in %',patch.routine using errcode='55000';
        end if;
        execute replace(definition,patch.previous,patch.replacement);
    end loop;
end;
$migration$;

notify pgrst,'reload schema';
