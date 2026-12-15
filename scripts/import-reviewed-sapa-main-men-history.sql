-- Run separately as the archive owner after the schema and the import have
-- each been approved. Uses only the reviewed snapshots already in the 4M cache.
\set ON_ERROR_STOP on
begin;
select private.archive_reviewed_sapa_main_men_edition(date '2026-10-26','aaa41cfee89862cb2949021e4fdc8503');
select private.archive_reviewed_sapa_main_men_edition(date '2026-11-09','037174ffb4fa3b01705b2dcf601d3bd7');
commit;
