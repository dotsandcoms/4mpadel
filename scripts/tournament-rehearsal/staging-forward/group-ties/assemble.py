#!/usr/bin/env python3
"""Assemble the reviewed Stage-only fixed group tie adapter without connecting to a database."""

import argparse
from hashlib import sha256
from pathlib import Path

PACKAGE = Path(__file__).resolve().parent
REPOSITORY = PACKAGE.parents[3]
SOURCE = "supabase/migrations/20261210083931_reviewed_group_tie_resolution.sql"
SOURCE_DIGEST = "3c3a5c1e8cfe564bf04ceefae4546e4833fdcf79f2d5f278598afeb753405b75"


def replace_once(source, original, replacement):
    if source.count(original) != 1:
        raise ValueError(f"Reviewed group-tie anchor changed: {original}")
    return source.replace(original, replacement, 1)


def assemble(body_only):
    reviewed = (REPOSITORY / SOURCE).read_bytes()
    if sha256(reviewed).hexdigest() != SOURCE_DIGEST:
        raise ValueError("The reviewed fixed-group tie source digest changed")
    content = reviewed.decode("utf-8")
    start = "\nCREATE OR REPLACE FUNCTION public.tm_refresh_standings(p_draw uuid)"
    finish = "\ncreate function private.tm_reviewable_group_draw(p_event bigint,p_draw uuid)"
    if content.count(start) != 1 or content.count(finish) != 1:
        raise ValueError("The production standings replacement anchors changed")
    before, after = content.split(start)
    _, retained = after.split(finish)
    content = before + finish + retained
    content = replace_once(
        content,
        "create or replace function private.tm_score_refresh_standings(p_draw uuid)",
        "create function private.tm_staging_score_refresh_standings(p_draw uuid)",
    )
    content = replace_once(
        content,
        "    perform private.tm_score_refresh_standings(p_draw);",
        "    perform private.tm_staging_score_refresh_standings(p_draw);",
    )
    content = replace_once(
        content,
        "    perform private.tm_finish_event_scope(p_event,p_organisation);\n    if not private.tm_reviewable_group_draw",
        "    perform private.tm_staging_group_tie_scope(p_event,p_organisation,false);\n"
        "    if not private.tm_reviewable_group_draw",
    )
    content = replace_once(
        content,
        "    perform private.tm_finish_event_scope(p_event,p_organisation);\n"
        "    perform private.tm_fixed_schedule_lock_event(p_event);\n"
        "    perform private.tm_finish_event_lock(p_event,p_organisation);",
        "    perform private.tm_staging_group_tie_scope(p_event,p_organisation,false);\n"
        "    perform private.tm_fixed_schedule_lock_event(p_event);\n"
        "    perform private.tm_staging_group_tie_scope(p_event,p_organisation,true);",
    )
    content = replace_once(
        content,
        "begin\n    select d.first_place + array_position(d.entry_order,new.entry_id) - 1 into reviewed_position",
        "begin\n    if not private.tm_staging_group_ties_enrolled(new.draw_id) then return new; end if;\n"
        "    select d.first_place + array_position(d.entry_order,new.entry_id) - 1 into reviewed_position",
    )
    content = replace_once(content, "notify pgrst,'reload schema';\n", "")
    body = (
        (PACKAGE / "staging-group-tie-guard.sql").read_text()
        + "\n"
        + content
        + "\n"
        + (PACKAGE / "staging-group-tie-refresh.sql").read_text()
    )

    if body_only:
        return body
    return (PACKAGE.parent / "group-qualification-release-guard.sql").read_text() + "\n" + body + "\ncommit;\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New file for the reviewed Stage-only adapter SQL")
    parser.add_argument("--body-only", action="store_true", help="Generate the block for the disposable Stage replay")
    args = parser.parse_args()
    assembled = assemble(args.body_only).encode("utf-8")
    with args.output.open("xb") as file:
        file.write(assembled)
    print(f"{sha256(assembled).hexdigest()}  {args.output}")


if __name__ == "__main__":
    main()
