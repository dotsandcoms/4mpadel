create schema if not exists private;

create function private.claim_following_sources(p_limit integer,p_include_rankedin boolean) returns jsonb
language plpgsql set search_path='' as $$
declare item record; result jsonb:='[]'; lease uuid;
begin
  if p_limit not between 1 and 12 then raise exception 'Invalid batch size'; end if;
  for item in
    with targets as (
      select distinct 'local:'||p.id source_key,'local' source,p.id::text target_id,p.rankedin_id,p.name,p.image_url photo_url,interval '15 minutes' refresh
        from public.local_player_follows f join public.players p on p.id=f.player_id and p.approved=true
        where p_include_rankedin and nullif(p.rankedin_id,'') is not null
      union all
      select distinct 'pro_player:'||f.player_id,'pro_player',f.player_id::text,null,f.player_name,null,interval '6 hours' from public.pro_player_follows f
      union all
      select distinct 'pro_match:'||b.match_id,'pro_match',b.match_id::text,null,null,null,interval '15 minutes'
        from public.pro_match_bookmarks b where b.bookmarked and b.expires_at>now()
    ) select t.*,s.snapshot from targets t left join public.following_sync_state s using(source_key)
      where (t.source='local' or public.padel_api_retry_at() is null) and (s.checked_at is null or s.checked_at<now()-t.refresh) and (s.lease_until is null or s.lease_until<now())
      order by s.checked_at nulls first,t.source_key limit p_limit
  loop
    lease:=gen_random_uuid();
    insert into public.following_sync_state(source_key,lease_id,lease_until) values(item.source_key,lease,now()+interval '3 minutes')
    on conflict(source_key) do update set lease_id=excluded.lease_id,lease_until=excluded.lease_until
      where following_sync_state.lease_until is null or following_sync_state.lease_until<now();
    if found then result:=result||jsonb_build_array(to_jsonb(item)||jsonb_build_object('lease_id',lease)); end if;
  end loop;
  return result;
end $$;
revoke all on function private.claim_following_sources(integer,boolean) from public,anon,authenticated,service_role;

create or replace function public.claim_following_sources(p_limit integer default 6) returns jsonb
language sql security definer set search_path='' as $$
  select private.claim_following_sources(p_limit,true)
$$;
revoke all on function public.claim_following_sources(integer) from public,anon,authenticated;
grant execute on function public.claim_following_sources(integer) to service_role;

create function public.claim_pro_following_sources(p_limit integer default 6) returns jsonb
language sql security definer set search_path='' as $$
  select private.claim_following_sources(coalesce(p_limit,6),false)
$$;
revoke all on function public.claim_pro_following_sources(integer) from public,anon,authenticated;
grant execute on function public.claim_pro_following_sources(integer) to service_role;
