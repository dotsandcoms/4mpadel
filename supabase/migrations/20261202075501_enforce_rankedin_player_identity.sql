create schema if not exists private;

-- Reserve the IDs of existing shared groups until their owners are reviewed.
-- The primary key also serializes new claims made by concurrent transactions.
lock table public.players in share row exclusive mode;

create table private.rankedin_player_claims (
  rankedin_id text primary key check (rankedin_id ~ '^R[0-9]{9}$'),
  player_ids bigint[] not null
);
alter table private.rankedin_player_claims enable row level security;
revoke all on private.rankedin_player_claims from public, anon, authenticated, service_role;

-- Recovery data stays on the database server and is never served by the API.
create table private.rankedin_reconciliation_receipts (
  id bigint generated always as identity primary key,
  saved_at timestamptz not null default now(),
  action text not null check (action in ('repair_link', 'merge_apple_relay')),
  player_id bigint not null,
  keeper_id bigint,
  before_state jsonb not null
);
alter table private.rankedin_reconciliation_receipts enable row level security;
revoke all on private.rankedin_reconciliation_receipts from public, anon, authenticated, service_role;
revoke all on sequence private.rankedin_reconciliation_receipts_id_seq from public, anon, authenticated, service_role;

insert into private.rankedin_player_claims (rankedin_id, player_ids)
select upper(btrim(rankedin_id)), array_agg(id::bigint order by id)
from public.players
where approved and account_type = 'player' and upper(btrim(rankedin_id)) ~ '^R[0-9]{9}$'
group by 1;

create function private.track_rankedin_player_claim()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  prior_id text;
  next_id text;
  profile_id text;
begin
  if tg_op <> 'DELETE'
      and (auth.uid() is not null or current_setting('role', true) in ('anon', 'authenticated'))
      and (new.rankedin_id is distinct from old.rankedin_id or new.rankedin_profile_url is distinct from old.rankedin_profile_url) then
    raise exception using errcode = '42501', message = 'Rankedin profile links are managed by 4M Padel.';
  end if;

  if tg_op <> 'INSERT' and old.approved and old.account_type = 'player' then
    prior_id := nullif(upper(btrim(old.rankedin_id)), '');
  end if;
  if tg_op <> 'DELETE' and new.approved and new.account_type = 'player' then
    next_id := nullif(upper(btrim(new.rankedin_id)), '');
    if next_id is not null and (prior_id is distinct from next_id
        or new.rankedin_profile_url is distinct from old.rankedin_profile_url) then
      profile_id := upper(substring(new.rankedin_profile_url from
        '(?i)^https://(?:www\.)?rankedin\.com/(?:[a-z]{2}/)?player/(R[0-9]{9})(?:[/?#]|$)'));
      if next_id !~ '^R[0-9]{9}$' or (nullif(btrim(new.rankedin_profile_url), '') is not null
          and profile_id is distinct from next_id) then
        raise exception using errcode = '23514', message = 'Use a valid Rankedin player ID and its corresponding profile link.';
      end if;
    end if;
  end if;

  if prior_id is distinct from next_id then
    if next_id is not null then
      insert into private.rankedin_player_claims (rankedin_id, player_ids)
      values (next_id, array[new.id::bigint])
      on conflict (rankedin_id) do nothing;
      if not found then
        raise exception using errcode = '23505', message = 'This Rankedin ID is already linked to a 4M Padel player.';
      end if;
    end if;
    if prior_id is not null then
      update private.rankedin_player_claims
        set player_ids = array_remove(player_ids, old.id::bigint)
        where rankedin_id = prior_id;
      delete from private.rankedin_player_claims where rankedin_id = prior_id and cardinality(player_ids) = 0;
    end if;
  end if;
  return null;
end;
$$;

revoke all on function private.track_rankedin_player_claim() from public, anon, authenticated, service_role;
create trigger track_rankedin_player_claim
after insert or update of rankedin_id, rankedin_profile_url, approved, account_type or delete on public.players
for each row execute function private.track_rankedin_player_claim();

-- A new login with matching identity and phone is directed to account recovery.
create function private.guard_duplicate_player_signup()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  identity_number text := regexp_replace(coalesce(new.id_number, ''), '[[:space:]-]', '', 'g');
  phone text := right(regexp_replace(coalesce(new.contact_number, ''), '[^0-9]', '', 'g'), 9);
  email_key text := lower(btrim(new.email));
begin
  if auth.uid() is null or new.account_type is distinct from 'player'
      or identity_number !~ '^[0-9]{13}$' or identity_number ~ '^([0-9])\1{12}$'
      or length(phone) <> 9 then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(identity_number || ':' || phone, 550412));
  if not exists (select from public.players p where lower(btrim(p.email)) = email_key)
      and exists (
        select from public.players p
        where p.account_type = 'player'
          and regexp_replace(coalesce(p.id_number, ''), '[[:space:]-]', '', 'g') = identity_number
          and right(regexp_replace(coalesce(p.contact_number, ''), '[^0-9]', '', 'g'), 9) = phone
      ) then
    raise exception using errcode = '23505',
      message = 'Use your existing 4M Padel sign-in or contact support for help setting up your profile.';
  end if;
  return new;
end;
$$;

revoke all on function private.guard_duplicate_player_signup() from public, anon, authenticated, service_role;
create trigger guard_duplicate_player_signup
before insert on public.players for each row execute function private.guard_duplicate_player_signup();
