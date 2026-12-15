-- The inbox reads live records, never copies their contents or writes to the source tables.
-- Keep a separate receipt per operator. Reading a request never decides it.
create table private.admin_inbox_reads (
    operator_id uuid not null references auth.users(id) on delete cascade,
    item_key text not null check (length(item_key) between 1 and 150),
    primary key (operator_id,item_key)
);
alter table private.admin_inbox_reads enable row level security;
revoke all on private.admin_inbox_reads from public,anon,authenticated,service_role;

create function public.admin_live_inbox(p_read text[] default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
    actor uuid:=auth.uid();
    items jsonb;
    counts jsonb;
begin
    if actor is null or private.permission_actor_active() is distinct from true
        or public.is_super_admin(auth.email()) is distinct from true then
        raise exception 'A signed-in super admin is required' using errcode='42501';
    end if;
    if cardinality(p_read)>100 then raise exception 'Refresh notifications first'; end if;

    -- Counts are uncapped. Keep each approval on the screen where it can be decided.
    with queue as materialized (
        select 'calendar' page,'event_approval' kind,c.id::text source,c.event_name detail,c.created_at happened
        from public.calendar c where c.organisation_id is not null and c.sanction_status='pending'
            and c.cancelled_at is null and c.event_status is distinct from 'cancelled'
        union all select 'federations','federation_approval',c.id::text,c.event_name,c.created_at from public.calendar c
            where c.federation_id is not null and c.federation_sanction_status='pending'
              and c.cancelled_at is null and c.event_status is distinct from 'cancelled'
        union all select case when c.organisation_id is not null then 'organisations' else 'federations' end,
            'amendment',c.id::text,c.event_name,coalesce(c.pending_changes_submitted_at,c.created_at) from public.calendar c
            where c.pending_changes_status='pending' and (c.organisation_id is not null or c.federation_id is not null)
              and c.cancelled_at is null and c.event_status is distinct from 'cancelled'
        union all select 'organisations','organisation',id::text,name,created_at from public.organisations where status='pending'
        union all select 'clubs','club',id::text,name,created_at from public.clubs where status in ('pending','in_review')
        union all select 'clubs','claim',id::text,full_name,created_at from public.club_claim_requests where status='pending'
        union all select 'coaches','coach',id::text,full_name,created_at from public.coach_applications where status='pending'
        union all select 'payouts','payout',id::text,'Review the payout request',created_at from banking_private.payout_requests where status='pending'
        union all select 'help','help',id::text,'Open the conversation',coalesce(updated_at,created_at) from public.help_requests where status='open'
    ), recent as (
        (select 'players' page,'player' kind,id::text source,name detail,created_at happened
         from public.players order by created_at desc nulls last,id limit 20)
        union all
        (select 'calendar','event',id::text,title,created_at from public.events order by created_at desc nulls last,id limit 20)
        union all
        (select 'calendar','calendar_event',id::text,event_name,created_at from public.calendar
            where is_manual and sanction_status is distinct from 'pending' and cancelled_at is null
            order by created_at desc nulls last,id limit 20)
        union all
        select 'payments','payment',p.id::text,
            coalesce(nullif(btrim(person.name),''),'A player')||' paid R'||p.amount::text||
            coalesce(' for '||ev.title,''),p.created_at
        from (select id,amount,player_id,event_id,created_at from public.payments
            where status='success' and is_test is not true order by created_at desc nulls last,id limit 20) p
        left join public.players person on person.id=p.player_id
        left join public.events ev on ev.id=p.event_id
    ), feed as (
        (select q.*,true pending from queue q order by happened desc nulls last,kind,source limit 50)
        union all
        (select r.*,false pending from recent r order by happened desc nulls last,kind,source limit 20)
    )
    select coalesce((select jsonb_object_agg(page,total) from (select page,count(*) total from queue group by page) q),'{}'),
        coalesce(jsonb_agg(to_jsonb(f)||jsonb_build_object('id',f.kind||':'||f.source||':'||
            coalesce(extract(epoch from f.happened)::text,'')) order by f.pending desc,f.happened desc nulls last,f.kind,f.source),'[]')
    into counts,items from feed f;

    if cardinality(p_read)>0 then
        insert into private.admin_inbox_reads(operator_id,item_key)
        select actor,item->>'id' from jsonb_array_elements(items) item where item->>'id'=any(p_read)
        on conflict do nothing;
    end if;
    return jsonb_build_object('counts',counts,'items',coalesce((
        select jsonb_agg(item||jsonb_build_object('read',r.item_key is not null) order by position)
        from jsonb_array_elements(items) with ordinality x(item,position)
        left join private.admin_inbox_reads r on r.operator_id=actor and r.item_key=item->>'id'
    ),'[]'));
end;
$$;
revoke all on function public.admin_live_inbox(text[]) from public,anon,authenticated,service_role;
grant execute on function public.admin_live_inbox(text[]) to authenticated;
