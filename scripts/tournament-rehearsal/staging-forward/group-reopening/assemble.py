#!/usr/bin/env python3
"""Assemble the reviewed Staging group reopening routine without connecting to a database."""

import argparse
from hashlib import sha256
from pathlib import Path

PACKAGE = Path(__file__).resolve().parent
REPOSITORY = PACKAGE.parents[3]
SOURCE = "supabase/migrations/20261210092136_reopen_unstarted_group_qualification.sql"
SOURCE_DIGEST = "841e52bcebbad75094989bca858b95fda56c82fbf98e55d6b738ca5ee61fe262"


def assemble(body_only):
    checked = (REPOSITORY / SOURCE).read_bytes()
    if sha256(checked).hexdigest() != SOURCE_DIGEST:
        raise ValueError("The reviewed group reopening migration changed")

    content = checked.decode("utf-8")
    substitutions = [
        ("private.tm_finish_event_scope(p_event,p_organisation)",
         "private.tm_staging_group_tie_scope(p_event,p_organisation,false)", 2),
        ("private.tm_finish_event_lock(p_event,p_organisation)",
         "private.tm_staging_group_tie_scope(p_event,p_organisation,true)", 1),
        ("private.tm_host_group_remap_fixture_values(timetable.fixtures,booking_keys)",
         "private.tm_remap_qualification_fixtures(timetable.fixtures,booking_keys)", 1),
    ]
    for original, replacement, count in substitutions:
        if content.count(original) != count:
            raise ValueError(f"The reviewed group reopening hook changed: {original}")
        content = content.replace(original, replacement)

    body = (PACKAGE / "staging-group-reopening-guard.sql").read_text() + "\n" + content
    if body_only:
        return body
    return (PACKAGE.parent / "group-qualification-release-guard.sql").read_text() + "\n" + body + "\ncommit;\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New SQL file")
    parser.add_argument("--body-only", action="store_true", help="Generate the block for the disposable Stage replay")
    args = parser.parse_args()
    contents = assemble(args.body_only).encode("utf-8")
    with args.output.open("xb") as file:
        file.write(contents)
    print(f"{sha256(contents).hexdigest()}  {args.output}")


if __name__ == "__main__":
    main()
