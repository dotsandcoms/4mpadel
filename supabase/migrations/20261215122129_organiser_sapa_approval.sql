-- A saved higher-tier draft is neither public nor a submitted 4M request.
-- The existing pending queue, notifications and public visibility filters stay intact.
alter table public.calendar
    drop constraint calendar_sanction_status_check,
    add constraint calendar_sanction_status_check
        check (sanction_status in ('draft', 'pending', 'approved', 'rejected'));

-- Replace the handler of trg_enforce_event_sanctioning in place. Existing events
-- are not reclassified. Only platform reviewers may approve a submitted tier.
create or replace function public.enforce_event_sanctioning()
returns trigger
language plpgsql security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
    automatic boolean := lower(btrim(coalesce(new.sapa_status, ''))) in ('', 'none', 'bronze', 'silver');
    same_tier boolean := false;
begin
    if new.organisation_id is null or public.is_super_admin() then
        return new;
    end if;

    if tg_op = 'UPDATE' then
        same_tier := old.organisation_id = new.organisation_id
            and lower(btrim(old.sapa_status)) is not distinct from lower(btrim(new.sapa_status));
        -- Preserve the existing host editor's legacy amendment clean-up.
        if not public.is_4m_admin() then
            new.pending_changes := null;
            new.pending_changes_status := null;
            new.pending_changes_notes := null;
            new.pending_changes_submitted_at := null;
        end if;
    end if;

    if same_tier and old.sanction_status = 'rejected' and new.sanction_status is distinct from 'pending' then
        new.sanction_status := 'rejected';
        new.rejection_notes := old.rejection_notes;
    elsif same_tier and old.sanction_status = 'approved' then
        -- An ordinary edit does not undo a prior 4M decision.
        new.sanction_status := 'approved';
    elsif same_tier and old.sanction_status in ('pending', 'rejected') then
        new.sanction_status := 'pending';
    elsif automatic then
        new.sanction_status := 'approved';
    elsif new.sanction_status = 'draft' or (same_tier and old.sanction_status = 'draft'
          and new.sanction_status is distinct from 'pending') then
        new.sanction_status := 'draft';
    else
        new.sanction_status := 'pending';
    end if;

    if new.sanction_status <> 'approved' then
        new.is_visible := false;
    end if;
    if new.sanction_status <> 'rejected' and new.federation_sanction_status is distinct from 'rejected' then
        new.rejection_notes := null;
    end if;
    return new;
end;
$$;
revoke all on function public.enforce_event_sanctioning() from public, anon, authenticated;
