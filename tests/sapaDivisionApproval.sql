-- Continues the existing lifecycle fixture in its disposable transaction.
reset role;
alter table public.calendar add column is_quick_event boolean, add column is_sapa_pro_tour boolean default false,
    add column federation_id uuid default '10000000-0000-0000-0000-000000000001', add column sanction_requested boolean;
alter table public.tournament_divisions add column id uuid primary key default gen_random_uuid(),
    add column ranking_tier_id uuid, add column ranking_category smallint, add column name text,
    add column entry_fee numeric, add column is_active boolean default true, add column cancelled_at timestamptz;
create table public.federations(id uuid primary key,slug text);
insert into public.federations values ('10000000-0000-0000-0000-000000000001','sapa');
create table public.federation_members(federation_id uuid,user_email text,role text);
insert into public.federation_members select id,'reviewer','admin' from public.federations;
create table public.ranking_tiers(id uuid primary key default gen_random_uuid(),code text, is_active boolean default true);
insert into public.ranking_tiers(code) values ('bronze'), ('silver');
create function public.protect_division_ranking_tags() returns trigger language plpgsql as $$
begin
    if not public.is_super_admin() and (new.ranking_category,new.ranking_tier_id)
        is distinct from (old.ranking_category,old.ranking_tier_id) then raise exception 'Protected ranking fields'; end if;
    return new;
end $$;
create trigger trg_protect_division_ranking_tags before insert or update on public.tournament_divisions
    for each row execute function public.protect_division_ranking_tags();

-- A published event may still have a pending federation endorsement at rollout.
set local test.actor='sapa';
insert into public.calendar(id,sapa_status,is_visible,sanction_status,sanction_requested,federation_sanction_status)
    values(50,'Bronze',true,'approved',true,'pending');

\ir ../supabase/migrations/20261218062500_sapa_division_approval.sql

set local role authenticated;
set local test.actor='host';
do $$ begin
    begin
        update public.calendar set federation_sanction_status='approved' where id=50;
        raise exception 'Host endorsed a legacy tournament';
    exception when insufficient_privilege then null; end;
end $$;
set local test.actor='sapa';
update public.calendar set federation_sanction_status='approved', sanction_status='approved', is_visible=true where id=50;
do $$ begin
    assert (select is_visible and sanction_status='approved' and federation_sanction_status='approved'
        and sapa_sanction_key is null from public.calendar where id=50), 'Existing public event lost its approval';
end $$;
reset role;

do $$ begin
    assert not has_function_privilege('anon','public.decide_sapa_sanction(bigint,uuid,uuid,boolean,text,jsonb)','execute');
    assert not has_table_privilege('authenticated','private.sapa_sanction_decisions','select');
end $$;
set local role authenticated;
set local test.actor='host';
do $$
declare
    fed uuid := '10000000-0000-0000-0000-000000000001';
    k uuid;
    a uuid;
    b uuid;
    categories jsonb;
begin
    -- A non-SAPA federation cannot be substituted by changing the request id.
    insert into public.calendar(id,sapa_status,is_visible,sanction_status,federation_sanction_status)
        values(11,'Bronze',true,'approved','approved'), (12,'Silver',false,'draft','not_requested');
    assert (select bool_and(not is_visible and sanction_status='draft' and sapa_sanction_key is not null)
        from public.calendar where id in (11,12));
    insert into public.tournament_divisions(event_id,name,requested_ranking_category) values(11,'A',1) returning id into a;
    insert into public.tournament_divisions(event_id,name) values(11,'B') returning id into b;
    insert into public.tournament_divisions(event_id,name,is_active) values(11,'C',false);
    begin
        update public.calendar set federation_sanction_status='pending',sanction_status='pending' where id=11;
        raise exception 'incomplete categories allowed';
    exception when raise_exception then assert sqlerrm like 'Choose a SAPA category%'; end;
    begin
        update public.tournament_divisions set ranking_category=1 where id=a;
        raise exception 'direct award setting allowed';
    exception when raise_exception then assert sqlerrm='Protected ranking fields'; end;
    update public.tournament_divisions set requested_ranking_category=3 where id=b;
    begin
        update public.calendar set federation_id=gen_random_uuid(), federation_sanction_status='pending' where id=11;
        raise exception 'arbitrary federation allowed';
    exception when raise_exception then assert sqlerrm like 'Select SAPA%'; end;
    update public.calendar set federation_sanction_status='pending',sanction_status='pending' where id=11
        returning sapa_sanction_key into k;
    assert (select not is_visible and sanction_status='pending' and federation_sanction_status='pending' from public.calendar where id=11);
    categories := jsonb_build_object(a,1,b,2);
    begin
        perform public.decide_sapa_sanction(11,k,fed,true,'',categories);
        raise exception 'host approved own submission';
    exception when insufficient_privilege then null; end;
    update public.tournament_divisions set requested_ranking_category=2 where id=a;
    perform set_config('test.actor','reviewer',true);
    begin
        perform public.decide_sapa_sanction(11,k,fed,true,'',categories);
        raise exception 'stale review allowed';
    exception when raise_exception then assert sqlerrm like 'The SAPA submission changed%'; end;
    select sapa_sanction_key into k from public.calendar where id=11;
    begin
        perform public.decide_sapa_sanction(11,k,fed,true,'',jsonb_build_object(a,4));
        raise exception 'incorrect category set allowed';
    exception when raise_exception then assert sqlerrm like 'Review the category%'; end;
    perform public.decide_sapa_sanction(11,k,fed,false,'Changes requested: Confirm A','{}');
    assert (select not is_visible and sanction_status='rejected' and rejection_notes like 'Changes requested%' from public.calendar where id=11);
    perform set_config('test.actor','host',true);
    update public.calendar set federation_sanction_status='not_requested',sanction_status='draft' where id=11;
    update public.calendar set federation_sanction_status='pending',sanction_status='pending' where id=11 returning sapa_sanction_key into k;
    perform set_config('test.actor','reviewer',true);
    perform public.decide_sapa_sanction(11,k,fed,true,'',categories);
    begin
        perform public.decide_sapa_sanction(11,k,fed,true,'',categories);
        raise exception 'duplicate approval allowed';
    exception when raise_exception then assert sqlerrm like 'The SAPA submission changed%'; end;
    assert (select is_visible and sanction_status='approved' and federation_sanction_status='approved' from public.calendar where id=11);
    assert (select ranking_category=1 and ranking_tier_id is not null from public.tournament_divisions where id=a);
    assert (select ranking_category=2 from public.tournament_divisions where id=b);
    assert (select ranking_category is null from public.tournament_divisions where event_id=11 and not is_active);
    perform set_config('test.actor','host',true);
    begin
        update public.tournament_divisions set requested_ranking_category=3 where id=a;
        raise exception 'unreviewed category change';
    exception when raise_exception then assert sqlerrm like 'Resubmit the division%'; end;
    update public.calendar set start_date='2027-06-15' where id=11;
    assert (select not is_visible and sanction_status='pending' and federation_sanction_status='pending'
        from public.calendar where id=11);
    -- Neither the organiser nor a direct status write can replace a decision.
    update public.calendar set sanction_status='approved', federation_sanction_status='approved',is_visible=true where id=11;
    assert (select not is_visible and sanction_status<>'approved' from public.calendar where id=11);
    -- Existing high tiers and independent tour designations cannot disable the licence.
    insert into public.tournament_divisions(event_id,license_required) values (9,false),(3,false),(12,true);
    assert (select license_required from public.tournament_divisions where event_id=9);
    assert (select not license_required from public.tournament_divisions where event_id=3);
    assert (select not license_required from public.tournament_divisions where event_id=12);
    perform set_config('test.actor','sapa',true);
    update public.calendar set is_sapa_pro_tour=true where id=3;
    assert (select license_required from public.tournament_divisions where event_id=3);
    update public.tournament_divisions set license_required=false where event_id=3;
    assert (select license_required from public.tournament_divisions where event_id=3);
end $$;
reset role;
do $$ begin
    assert (select count(*)=2 from private.sapa_sanction_decisions where event_id=11);
end $$;
