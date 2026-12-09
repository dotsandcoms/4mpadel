\set ON_ERROR_STOP on
do $fixture$
begin
    if current_database() <> 'fourm_admin_host_division_move_test'
      or to_regprocedure('private.guard_host_draft_roster(public.draws,public.draws,text)') is null
      or to_regprocedure('public.record_host_manual_payment(bigint,uuid,uuid,text,text,text)') is null then
        raise exception 'Use the disposable organiser fixture with manual payment and withdrawal contracts installed.';
    end if;
end
$fixture$;
alter table public.calendar add column if not exists is_visible boolean default true,
    add column if not exists registration_access text default 'public',
    add column if not exists sanction_status text default 'approved',
    add column if not exists registration_opens_at timestamptz;
alter table public.tournament_divisions add column if not exists entries_close_at timestamptz;
alter table public.players add column if not exists name text,add column if not exists city text;
alter table public.event_registrations add column if not exists pay_token uuid default gen_random_uuid();
\ir ../supabase/migrations/20261209102253_reviewed_host_directory_invite.sql

begin;
insert into public.calendar(id,event_status,organisation_id,event_name,is_visible,payment_method,registration_closes_at)
values
    (940,'active','41000000-0000-4000-8000-000000000001','Synthetic Invite Open',true,'platform',now()+interval '1 day'),
    (941,'active','41000000-0000-4000-8000-000000000001','Synthetic Invite Free',true,'free',now()+interval '1 day'),
    (942,'active','41000000-0000-4000-8000-000000000002','Synthetic Invite Other',true,'platform',now()+interval '1 day'),
    (943,'active','41000000-0000-4000-8000-000000000001','Synthetic Invite Closed',true,'platform',now()-interval '1 second'),
    (944,'active','41000000-0000-4000-8000-000000000001','Synthetic Invite Published',true,'platform',now()+interval '1 day'),
    (945,'active','41000000-0000-4000-8000-000000000001','Synthetic Invite Private',false,'platform',now()+interval '1 day'),
    (946,'active','41000000-0000-4000-8000-000000000001','Synthetic Invite Rollback',true,'platform',now()+interval '1 day'),
    (947,'active','41000000-0000-4000-8000-000000000001','Synthetic Invite Expiry',true,'platform',now()+interval '1 day');
insert into public.tournament_divisions(id,event_id,name,entry_fee,entry_limit)
select md5('invite-open-'||id)::uuid,id,'Open',case when id=941 then 0 else 500 end,case when id=940 then 1 else null end
from public.calendar where id between 940 and 947;
insert into public.players(id,email,name,city,approved,account_type)
values
    (9400,'invite-solo@example.invalid','Solo Player','Cape Town',true,'player'),
    (9401,'invite-partner@example.invalid','Directory Partner','Durban',true,'player'),
    (9402,'invite-alternate@example.invalid','Directory Alternate','Durban',true,'player'),
    (9403,'invite-held@example.invalid','Directory Hold','Johannesburg',true,'player'),
    (9404,'invite-blocked@example.invalid','Directory Blocked','Johannesburg',false,'player'),
    (9405,'invite-legacy@example.invalid','Directory Legacy','Pretoria',true,'player'),
    (9406,'invite-duplicate@example.invalid','Directory Duplicate One','Pretoria',true,'player'),
    (9407,'invite-duplicate@example.invalid','Directory Duplicate Two','Durban',true,'player');
insert into public.event_registrations(id,event_id,division_id,division,email,full_name,payment_status,payment_method,status)
select md5('invite-solo-'||id)::uuid,id,md5('invite-open-'||id)::uuid,'Open','invite-solo@example.invalid','Solo Player',
  case when id=940 then 'paid' else 'pending' end,case when id=940 then 'paystack' else null end,'registered'
from public.calendar where id between 940 and 947;
insert into public.event_registrations(id,event_id,division_id,division,email,full_name,payment_status,payment_method,status)
values (md5('invite-legacy')::uuid,940,md5('invite-open-940')::uuid,'Open','invite-legacy@example.invalid',
        'Old Entry','paid','eft','withdrawn'),
       (md5('invite-old-empty')::uuid,940,md5('invite-open-940')::uuid,'Open','invite-partner@example.invalid',
        'Old Empty Entry','unpaid',null,'withdrawn');
insert into public.payments(id,event_id,amount,reference,metadata)
values
  (md5('invite-original-payment')::uuid,940,500,'SYNTHETIC-SOLO-RECEIPT','{"source":"manual_event","covers":[{"type":"entry","email":"invite-solo@example.invalid","division":"Open"}]}'),
  (md5('invite-old-payment')::uuid,940,500,'SYNTHETIC-OLD-RECEIPT','{"source":"manual_event_admin","email":"invite-legacy@example.invalid","division":"Open"}');
insert into private.event_checkout_holds(event_id,division_id,division,email,owner_email,state,expires_at)
values (940,md5('invite-open-940')::uuid,'Open','invite-held@example.invalid','invite-held@example.invalid','active',now()+interval '10 minutes');
insert into public.draws(id,event_id,division_id,status,generated_at,published_at)
values (md5('invite-draft')::uuid,940,md5('invite-open-940')::uuid,'draft',now()-interval '1 hour',null),
    (md5('invite-published')::uuid,944,md5('invite-open-944')::uuid,'published',now()-interval '1 hour',now());
insert into public.draw_entries(draw_id,source_registration_id,player_two_name)
values (md5('invite-draft')::uuid,md5('invite-solo-940')::uuid,null);
create temporary table before_directory_invite_payments as
    select id,to_jsonb(p) as snapshot from public.payments p where event_id=940;
create temporary table directory_invite_tokens(tag text primary key,receipt jsonb);
grant select,insert on directory_invite_tokens to authenticated,service_role;

create function pg_temp.directory_invite_actor(p_suffix text,p_email text)
returns void language sql as $$
    select set_config('request.jwt.claims',jsonb_build_object(
        'sub','31000000-0000-4000-8000-00000000000'||p_suffix,
        'email',p_email,'session_id','32000000-0000-4000-8000-00000000000'||p_suffix)::text,true)
$$;
create function pg_temp.directory_invite_reject(p_statement text,p_state text)
returns void language plpgsql as $$
begin
    begin execute p_statement;
    exception when others then
        if sqlstate = p_state then return; end if;
        raise;
    end;
    raise exception 'Expected directory invitation SQL state %',p_state;
end
$$;

create function pg_temp.reject_directory_invite_audit()
returns trigger language plpgsql as $$
begin
    if new.event_id=946 and new.action='admin.partner_invited' then
        raise exception 'Synthetic invite audit failure' using errcode='22000';
    end if;
    return new;
end
$$;
create trigger fixture_block_directory_invite_audit before insert on public.event_activity_log
for each row execute function pg_temp.reject_directory_invite_audit();

do $$
declare
    org constant uuid := '41000000-0000-4000-8000-000000000001';
    origin constant uuid := md5('invite-solo-940')::uuid;
    free_origin constant uuid := md5('invite-solo-941')::uuid;
    preview jsonb;
    receipt jsonb;
    listing jsonb;
    token text;
begin
    assert not has_function_privilege('anon','public.search_host_directory_invite_players(bigint,uuid,uuid,text)','execute');
    assert not has_function_privilege('authenticated','public.claim_host_directory_invite_email(bigint,uuid,text,uuid,uuid)','execute');
    assert not has_function_privilege('service_role','public.confirm_host_directory_invite(bigint,uuid,uuid,bigint,text)','execute');
    assert not has_table_privilege('authenticated','private.host_directory_invites','select');
    set local role authenticated;
    perform pg_temp.directory_invite_actor('4','viewer@example.invalid');
    assert not public.host_directory_invites_available(940,org);
    perform pg_temp.directory_invite_reject(format('select public.search_host_directory_invite_players(940,%L,%L,%L)',org,origin,'Directory'),'42501');
    perform pg_temp.directory_invite_actor('1','host@example.invalid');
    assert public.host_directory_invites_available(940,org) and public.host_directory_invites_available(941,org);
    assert not public.host_directory_invites_available(942,org)
        and not public.host_directory_invites_available(943,org) and not public.host_directory_invites_available(945,org);
    listing := public.search_host_directory_invite_players(940,org,origin,'Directory');
    assert jsonb_array_length(listing) = 4 and not listing::text like '%example.invalid%';
    assert listing @> '[{"id":"9401","name":"Directory Partner"}]';
    assert public.search_host_directory_invite_players(940,org,origin,'invite-partner@example.invalid') @> '[{"id":"9401"}]';
    perform pg_temp.directory_invite_reject(format('select public.review_host_directory_invite(940,%L,%L,9403)',org,origin),'40001');
    perform pg_temp.directory_invite_reject(format('select public.review_host_directory_invite(940,%L,%L,9404)',org,origin),'40001');
    perform pg_temp.directory_invite_reject(format('select public.review_host_directory_invite(940,%L,%L,9405)',org,origin),'40001');
    perform pg_temp.directory_invite_reject(format('select public.review_host_directory_invite(944,%L,%L,9401)',org,md5('invite-solo-944')::uuid),'40001');

    preview := public.review_host_directory_invite(940,org,origin,9401);
    token := preview->>'reviewToken';
    assert preview @> '{"eventId":"940","playerId":"9401","playerName":"Solo Player","invitedPlayerName":"Directory Partner","amountCents":50000}';
    assert not preview::text like '%example.invalid%' and not (preview ? 'invited');
    assert public.read_host_directory_invite_for_entry(940,org,origin) is null;
    reset role;
    assert not exists(select from private.host_directory_invites where event_id=940);
    update public.tournament_divisions set entry_fee=525 where id=md5('invite-open-940')::uuid;
    set local role authenticated;
    perform pg_temp.directory_invite_reject(format('select public.confirm_host_directory_invite(940,%L,%L,9401,%L)',org,origin,token),'40001');
    reset role;
    update public.tournament_divisions set entry_fee=500 where id=md5('invite-open-940')::uuid;
    set local role authenticated;
    preview := public.review_host_directory_invite(940,org,origin,9401);
    token := preview->>'reviewToken';
    perform pg_temp.directory_invite_reject(format('select public.confirm_host_directory_invite(940,%L,%L,9402,%L)',org,origin,token),'40001');
    perform pg_temp.directory_invite_actor('2','other-host@example.invalid');
    perform pg_temp.directory_invite_reject(format('select public.confirm_host_directory_invite(940,%L,%L,9401,%L)',org,origin,token),'40001');
    perform pg_temp.directory_invite_actor('1','host@example.invalid');
    perform pg_temp.directory_invite_reject(format('select public.confirm_host_directory_invite(940,%L,%L,9401,%L)',org,origin,'00000001'||substr(token,9)),'40001');

    receipt := public.confirm_host_directory_invite(940,org,origin,9401,token);
    assert receipt @> preview and receipt @> '{"invited":true}' and receipt ? 'invitedRegistrationId';
    assert receipt = public.confirm_host_directory_invite(940,org,origin,9401,token);
    assert public.read_host_directory_invite_for_entry(940,org,origin) = receipt;
    assert public.read_host_directory_invite_for_entry(940,org,(receipt->>'invitedRegistrationId')::uuid) = receipt;
    assert public.read_host_directory_invite_status(940,org,token) @> '{"state":"pending","accepted":0,"pending":1}';
    perform pg_temp.directory_invite_actor('2','other-host@example.invalid');
    assert public.read_host_directory_invite_for_entry(940,org,origin) is null;
    perform pg_temp.directory_invite_reject(format('select public.read_host_directory_invite_status(940,%L,%L)',org,token),'42501');
    perform pg_temp.directory_invite_actor('1','host@example.invalid');
    insert into directory_invite_tokens values ('paid',receipt);
    preview := public.review_host_directory_invite(941,org,free_origin,9402);
    assert preview->>'amountCents' = '0';
    receipt := public.confirm_host_directory_invite(941,org,free_origin,9402,preview->>'reviewToken');
    insert into directory_invite_tokens values ('free',receipt);
    preview := public.review_host_directory_invite(946,org,md5('invite-solo-946')::uuid,9402);
    perform pg_temp.directory_invite_reject(format('select public.confirm_host_directory_invite(946,%L,%L,9402,%L)',
        org,md5('invite-solo-946')::uuid,preview->>'reviewToken'),'22000');
    preview := public.review_host_directory_invite(947,org,md5('invite-solo-947')::uuid,9402);
    receipt := public.confirm_host_directory_invite(947,org,md5('invite-solo-947')::uuid,9402,preview->>'reviewToken');
    insert into directory_invite_tokens values ('expires',receipt);
    reset role;
end
$$;

do $$
declare
    org constant uuid := '41000000-0000-4000-8000-000000000001';
    actor constant uuid := '31000000-0000-4000-8000-000000000001';
    session constant uuid := '32000000-0000-4000-8000-000000000001';
    token text;
    free_token text;
    expires_token text;
    claim jsonb;
    notice_id uuid;
    claim_id uuid;
begin
    assert (select scoring_rules->>'host_directory_invite_roster_stale' = 'true' from public.draws where id=md5('invite-draft')::uuid);
    perform pg_temp.directory_invite_reject(
        $q$update public.draws set status='published' where id=md5('invite-draft')::uuid$q$,'40001');
    assert (select count(*)=2 and bool_and(snapshot=to_jsonb(p)) from before_directory_invite_payments b join public.payments p using(id));
    assert (select count(*)=2 from public.payments where event_id=940);
    assert (select count(*)=2 and bool_and(actor_role='ORGANISER') from public.event_activity_log
        where event_id in (940,941) and action='admin.partner_invited');
    assert (select payment_status='paid' and payment_method='paystack' and partner_email='invite-partner@example.invalid'
        from public.event_registrations where id=md5('invite-solo-940')::uuid);
    assert (select payment_status='pending' and partner_payment_status='paid' and partner_email='invite-solo@example.invalid'
        from public.event_registrations where event_id=940 and email='invite-partner@example.invalid' and status='registered');
    assert (select status='withdrawn' and division_id is null and division='__archived__/'||id from public.event_registrations
        where id=md5('invite-old-empty')::uuid);
    assert (select status='withdrawn' and division='Open' from public.event_registrations where id=md5('invite-legacy')::uuid);
    select receipt->>'reviewToken' into token from directory_invite_tokens where tag='paid';
    select receipt->>'reviewToken' into free_token from directory_invite_tokens where tag='free';
    select receipt->>'reviewToken' into expires_token from directory_invite_tokens where tag='expires';
    assert (select count(*) = 1 and bool_and(partner_email is null) from public.event_registrations where event_id=946);
    assert not exists(select from private.host_directory_invites where event_id=946);
    set local role service_role;
    perform pg_temp.directory_invite_reject(format('select public.claim_host_directory_invite_email(940,%L,%L,%L,%L)',
        org,token,actor,gen_random_uuid()),'42501');
    claim := public.claim_host_directory_invite_email(940,org,token,actor,session);
    assert claim @> '{"eventId":"940","state":"claimed","notice":{"to":"invite-partner@example.invalid","amountCents":50000,"playerName":"Directory Partner","partnerName":"Solo Player","isTest":false}}';
    assert claim->>'reviewToken'=token and claim->>'organisationId'=org::text;
    notice_id := (claim#>>'{notice,id}')::uuid;
    claim_id := (claim->>'claimId')::uuid;
    assert public.claim_host_directory_invite_email(940,org,token,actor,session) @> '{"state":"pending"}';
    assert not (public.claim_host_directory_invite_email(940,org,token,actor,session) ? 'notice');
    assert not public.finish_host_directory_invite_email(notice_id,gen_random_uuid(),actor,session,'sent','provider-1');
    assert not public.finish_host_directory_invite_email(notice_id,claim_id,actor,session,'sent');
    assert public.finish_host_directory_invite_email(notice_id,claim_id,actor,session,'sent','provider-1');
    assert public.finish_host_directory_invite_email(notice_id,claim_id,actor,session,'sent','provider-1');
    assert not public.finish_host_directory_invite_email(notice_id,claim_id,actor,session,'pending');
    assert public.claim_host_directory_invite_email(940,org,token,actor,session) @> '{"state":"sent","accepted":1}';
    claim := public.claim_host_directory_invite_email(941,org,free_token,actor,session);
    assert claim @> '{"state":"claimed","notice":{"amountCents":0,"to":"invite-alternate@example.invalid"}}';
    assert (claim#>>'{notice,paymentToken}')::uuid is not null;
    assert public.finish_host_directory_invite_email((claim#>>'{notice,id}')::uuid,(claim->>'claimId')::uuid,actor,session,'simulated');
    assert public.claim_host_directory_invite_email(941,org,free_token,actor,session) @> '{"state":"simulated","accepted":0}';
    claim := public.claim_host_directory_invite_email(947,org,expires_token,actor,session);
    assert claim->>'state'='claimed';
    reset role;
    update private.host_directory_invites set claim_expires_at=clock_timestamp()-interval '1 second' where event_id=947;
    set local role service_role;
    claim := public.claim_host_directory_invite_email(947,org,expires_token,actor,session);
    assert claim->>'state'='needs_review' and not (claim ? 'notice');
    reset role;
end
$$;
rollback;
