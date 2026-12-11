#!/usr/bin/env python3
"""Rebuild the reviewed Staging adapters from exact source, without applying them."""

import argparse
from hashlib import sha256
from pathlib import Path
import subprocess

PACKAGE = Path(__file__).resolve().parent
REPOSITORY = PACKAGE.parents[2]
REVIEWED_RELEASE = "cbd4114a6f4ebff9a42d4ef747ab541e655b1da7"
DRAW_MIGRATION = "20261208115254_scoped_organiser_fixed_pair_draw_preparation.sql"
COURT_MIGRATION = "20261208123022_scoped_organiser_fixed_pair_court_scheduling.sql"

SOURCE_DIGESTS = {
    DRAW_MIGRATION: "09069b41a1683085ed64d4ae9d02e3827380cb707cd0397d273cfa36644942d2",
    COURT_MIGRATION: "565cac1762cf16388280addfb64b24a5f83fd727b42a06b9f5e012799e530cba",
}
DRAW_BRIDGE_DIGEST = "f283d40a039381dba8f243cce8ec82553078109ab9a9fcae972e51da8f44707f"
SCORER_BRIDGE_DIGEST = "e2ce6ae731b37355984b142b1bcf02ba81a95fa69666d26868b65df845144c65"
STAGING_BASELINE = "3c9c59a189e36bd4b92f93aadf983745f7c82d98"
GROUP_QUALIFICATION_PREDECESSOR_DIGEST = "b6e419d1d28d3e23cb86f1400f4fe7fb8a6cbacf6a05da55bae9934b36fad893"
GROUP_QUALIFICATION_CONNECTOR_DIGEST = "7169429e071e3ebd9e2d45845ffab5bc29cae0d6e1ae5d248d37e2245ad48156"
GROUP_QUALIFICATION_GUARD_DIGEST = "7f47063459ba78b92e5d9c7d237894bea8ab18fb4038ce99cedaa022b1352282"


def verified(data, expected_digest, name):
    if sha256(data).hexdigest() != expected_digest:
        raise ValueError(f"Unexpected reviewed source digest for {name}")
    return data


def read_migration(name):
    path = f"{REVIEWED_RELEASE}:supabase/migrations/{name}"
    try:
        data = subprocess.check_output(["git", "-C", str(REPOSITORY), "show", path], stderr=subprocess.DEVNULL)
    except subprocess.CalledProcessError as error:
        raise ValueError(f"Cannot read reviewed #102 source {path}. Fetch refs/pull/102/head.") from error
    return verified(data, SOURCE_DIGESTS[name], name).decode("utf-8")


def replace(source, previous, updated, count):
    if source.count(previous) != count:
        raise ValueError(f"Unexpected source occurrence count for {previous}")
    return source.replace(previous, updated)


def convert_gateway(source, old, new, action_anchor):
    source = replace(source, old, new, 3)
    position = source.index("create function " + new)
    prefix, gateway = source[:position], source[position:]
    return prefix + replace(
        gateway, action_anchor, "    perform private.tm_require_staging_fixed_pair_event(p_organisation,p_event);\n"
        + action_anchor, 1
    )


def write_group_qualification_overlay(output):
    predecessor = f"{STAGING_BASELINE}:scripts/tournament-rehearsal/08-group-qualification.sql"
    try:
        source = subprocess.check_output(["git", "-C", str(REPOSITORY), "show", predecessor], stderr=subprocess.DEVNULL)
    except subprocess.CalledProcessError as error:
        raise ValueError(f"Cannot read the checked Stage 08 predecessor {predecessor}. Fetch the Staging baseline.") from error
    verified(source, GROUP_QUALIFICATION_PREDECESSOR_DIGEST, "Stage 08 predecessor")
    connector = verified(
        (PACKAGE / "staging-group-qualification.sql").read_bytes(),
        GROUP_QUALIFICATION_CONNECTOR_DIGEST, "Staging group qualification connector",
    )
    guard = verified(
        (PACKAGE / "group-qualification-release-guard.sql").read_bytes(),
        GROUP_QUALIFICATION_GUARD_DIGEST, "Staging group qualification guard",
    )
    (output / "staging-group-qualification-body.sql").write_bytes(connector)
    release = guard + b"\n" + connector + b"\ncommit;\n"
    path = output / "staging-group-qualification-release.sql"
    path.write_bytes(release)
    print(f"{sha256(release).hexdigest()}  {path}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New directory for verified SQL")
    parser.add_argument("--group-qualification", action="store_true",
                        help="Also assemble the separately reviewed Stage 08 connector")
    args = parser.parse_args()
    draw = convert_gateway(
        read_migration(DRAW_MIGRATION),
        "public.tm_host_draw_preparation", "public.tm_host_fixed_draw_preparation",
        "    if p_event is null or p_organisation is null or p_action is null"
    )
    schedule = convert_gateway(
        read_migration(COURT_MIGRATION),
        "public.tm_host_schedule", "public.tm_host_fixed_court_schedule",
        "    if p_action is null or p_action not in ('snapshot','save_availability','save_schedule','publish_schedule')"
    )
    schedule = replace(schedule, "private.tm_group_booking_review", "private.tm_fixed_group_booking_review", 3)
    guard = (PACKAGE / "draw-schedule-guard.sql").read_bytes()
    draw_bridge = verified(guard + f"\n{draw}\n{schedule}".encode("utf-8"), DRAW_BRIDGE_DIGEST, "draw and schedule adapter")
    scorer_bridge = verified(
        (PACKAGE / "staging-scorer-finish.sql").read_bytes(), SCORER_BRIDGE_DIGEST, "scorer and finish adapter"
    )
    args.output.mkdir()
    (args.output / "staging-fixed-draw-forward.sql").write_bytes(draw_bridge)
    (args.output / "staging-scorer-finish.sql").write_bytes(scorer_bridge)
    if args.group_qualification:
        write_group_qualification_overlay(args.output)


if __name__ == "__main__":
    main()
