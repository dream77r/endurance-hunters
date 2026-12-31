#!/usr/bin/env python3
"""Inspect or explicitly activate the seasonal «Войти в ритм» pilot.

Dry-run is the default and prints the exact API payload.  ``--apply`` is an
explicit owner-approved step; it never sends messages, changes legacy
challenges or backdates an expired campaign.  Use ``preview_rhythm_invite.py``
to build synthetic invitation previews without a database.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from uuid import UUID

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "api"))

from endurance_api.services import rhythm_pilot  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--owner", type=UUID, help="owner user id (required with --apply)")
    parser.add_argument("--club", type=UUID, help="optional diary club id for a public club page")
    parser.add_argument("--timezone", default="UTC")
    parser.add_argument("--locale", choices=("ru", "en"), default="ru")
    parser.add_argument("--apply", action="store_true", help="write the challenge and its levels")
    args = parser.parse_args()
    name = rhythm_pilot.PILOT_NAME if args.locale == "ru" else "Find your rhythm"
    description = (
        rhythm_pilot.PILOT_DESCRIPTION if args.locale == "ru"
        else rhythm_pilot.PILOT_EN_DESCRIPTION
    )
    payload = rhythm_pilot.pilot_payload(
        name=name, description=description, scope="club" if args.club else "group",
        club_id=args.club, timezone=args.timezone,
    )
    if not args.apply:
        print(json.dumps({"action": "dry-run", "payload": payload}, ensure_ascii=False, indent=2))
        return
    if args.owner is None:
        parser.error("--owner is required with --apply")
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session

    from endurance_api.core.config import database_url

    engine = create_engine(database_url())
    try:
        with Session(engine) as db, db.begin():
            result = rhythm_pilot.ensure_pilot(
                db, args.owner, club_id=args.club, timezone=args.timezone,
                name=name, description=description, dry_run=False,
            )
        print(json.dumps(result, ensure_ascii=False, indent=2))
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
