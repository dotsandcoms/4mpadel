-- Event poster uploads use the same event and draft permissions as sponsor logos.
begin;

insert into storage.buckets (id, name, public, allowed_mime_types)
values ('event-posters', 'event-posters', true, array['image/jpeg', 'application/pdf']);

create policy "Event managers can upload event posters"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'event-posters'
  and case
    when name ~ '^events/[1-9][0-9]{0,18}/posters_[a-z0-9_]+[.](jpg|pdf)$' then
      exists (
        select 1 from public.calendar c
        where c.id = case
          when pg_catalog.pg_input_is_valid(split_part(objects.name, '/', 2), 'bigint')
          then split_part(objects.name, '/', 2)::bigint
        end
        and private.edit_event(c.id)
      )
    when name ~ '^drafts/(calendar|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/posters_[a-z0-9_]+[.](jpg|pdf)$' then
      (select private.admin_module('calendar'))
      or (
        (select private.permission_actor_active())
        and public.can_manage_calendar_event(nullif(split_part(name, '/', 2), 'calendar')::uuid, null)
      )
    else false
  end
);

commit;
