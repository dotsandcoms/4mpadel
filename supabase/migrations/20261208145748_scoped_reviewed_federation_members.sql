-- Current federation owners and platform admins manage exactly the member they reviewed.
create function public.admin_federation_member_action(
  p_federation_id uuid,
  p_action text,
  p_expected jsonb,
  p_role text default null
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor_email text := lower(btrim(auth.email()));
  target public.federation_members;
  player_id_text text := p_expected->>'playerId';
  player_email text;
begin
  if auth.uid() is null or private.permission_actor_active() is distinct from true or nullif(actor_email,'') is null then
    raise exception 'An active account is required.' using errcode='42501';
  end if;
  if p_federation_id is null or p_action is null or p_action not in ('add_member','change_role','remove_member')
    or jsonb_typeof(p_expected) is distinct from 'object'
    or (p_action <> 'remove_member' and (p_role is null or p_role not in ('owner','admin','staff')))
    or (p_action = 'remove_member' and p_role is not null) then
    raise exception 'Choose a federation member action and valid role.' using errcode='22023';
  end if;

  -- Serialize membership changes within the federation and recheck the current owner.
  perform id from public.federations where id=p_federation_id for update;
  if not found or (public.is_super_admin(auth.email()) is distinct from true and not exists (
    select from public.federation_members
    where federation_id=p_federation_id and lower(btrim(user_email))=actor_email and role='owner' for share
  )) then
    raise exception 'Current platform or federation owner access is required.' using errcode='42501';
  end if;

  if p_action='add_member' then
    if player_id_text is null or player_id_text !~ '^[1-9][0-9]{0,18}$'
      or (length(player_id_text)=19 and player_id_text>'9223372036854775807')
      or nullif(btrim(p_expected->>'email'),'') is null then
      raise exception 'Choose an existing player with an email address.' using errcode='22023';
    end if;
    select email into player_email from public.players where id=player_id_text::bigint for share;
    if player_email is distinct from p_expected->>'email' then
      raise exception 'The selected player changed. Review the current player.' using errcode='40001';
    end if;
    if exists(select from public.federation_members where federation_id=p_federation_id
      and (player_id=player_id_text::bigint or lower(btrim(user_email))=lower(btrim(player_email)))) then
      raise exception 'The player already belongs to this federation.' using errcode='23505';
    end if;
    insert into public.federation_members(federation_id,player_id,user_email,role)
      values(p_federation_id,player_id_text::bigint,player_email,p_role) returning * into target;
  else
    if coalesce(p_expected->>'memberId','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      or not (p_expected ? 'playerId') or not (p_expected ? 'email') or not (p_expected ? 'role') then
      raise exception 'Review the current federation member.' using errcode='22023';
    end if;
    select * into target from public.federation_members
    where id=(p_expected->>'memberId')::uuid and federation_id=p_federation_id for update;
    if not found or target.role is distinct from p_expected->>'role' or target.user_email is distinct from p_expected->>'email'
      or target.player_id::text is distinct from player_id_text then
      raise exception 'The selected membership changed. Review the current member.' using errcode='40001';
    end if;
    if p_action='remove_member' then
      delete from public.federation_members where id=target.id and federation_id=p_federation_id;
    else
      update public.federation_members set role=p_role where id=target.id and federation_id=p_federation_id returning * into target;
    end if;
  end if;

  return jsonb_build_object('action',p_action,'federationId',p_federation_id,'memberId',target.id,
    'playerId',target.player_id::text,'email',target.user_email,'role',target.role);
end $$;

revoke all on function public.admin_federation_member_action(uuid,text,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.admin_federation_member_action(uuid,text,jsonb,text) to authenticated;

-- A federation owner can verify a known player email without opening the player directory.
create function public.find_admin_federation_member_player(p_federation_id uuid,p_email text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  actor_email text := lower(btrim(auth.email()));
  address text := lower(btrim(p_email));
  candidates jsonb;
  candidate jsonb;
begin
  if auth.uid() is null or private.permission_actor_active() is distinct from true or nullif(actor_email,'') is null
    or not exists(select from public.federation_members
      where federation_id=p_federation_id and lower(btrim(user_email))=actor_email and role='owner') then
    raise exception 'Current federation owner access is required.' using errcode='42501';
  end if;
  if address is null or length(address)>254 or address !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    return null;
  end if;
  select jsonb_agg(row_to_json(p)) into candidates from (
    select id::text as id,name,email from public.players where lower(btrim(email))=address order by id limit 2
  ) p;
  if jsonb_array_length(candidates) is distinct from 1 then return null; end if;
  candidate := candidates->0;
  if exists(select from public.federation_members where federation_id=p_federation_id
    and (lower(btrim(user_email))=address or player_id=(candidate->>'id')::bigint)) then return null; end if;
  return jsonb_build_object('federationId',p_federation_id,'player',candidate);
end $$;

revoke all on function public.find_admin_federation_member_player(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.find_admin_federation_member_player(uuid,text) to authenticated;
notify pgrst,'reload schema';
