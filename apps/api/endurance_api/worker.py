"""Background worker for the PostgreSQL queue. No Redis or scheduled job needed.

Run one drain and exit (cron-friendly)::

    PYTHONPATH=apps/api uv run --no-sync python -m endurance_api.worker --once

Run continuously (Compose sidecar or systemd)::

    docker compose exec api .venv/bin/python -m endurance_api.worker
"""

from __future__ import annotations

import argparse
import signal
import socket
import sys
import threading
from uuid import uuid4

from sqlalchemy import create_engine

from endurance_api.core.config import Settings
from endurance_api.services.storage import build_archive_store
from endurance_api.services.worker_queue import POLL_SECONDS, drain


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Endurance Hunters ingestion worker")
    parser.add_argument("--once", action="store_true", help="drain the queue and exit")
    parser.add_argument("--max-jobs", type=int, default=None, help="stop after this many jobs")
    parser.add_argument(
        "--poll-seconds", type=float, default=POLL_SECONDS, help="idle sleep between claims"
    )
    parser.add_argument(
        "--worker-id",
        default=f"{socket.gethostname()}-{uuid4().hex[:8]}",
        help="shown in ingestion_jobs.locked_by while a job runs",
    )
    args = parser.parse_args(argv)

    settings = Settings.from_env()
    engine = create_engine(settings.database_url, pool_pre_ping=True, hide_parameters=True)
    store = build_archive_store(settings)
    stop = threading.Event()

    def handle_signal(signum: int, frame: object) -> None:
        stop.set()

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)
    total = 0
    try:
        while not stop.is_set():
            remaining = None if args.max_jobs is None else args.max_jobs - total
            total += drain(engine, store, args.worker_id, max_jobs=remaining)
            if args.once or (args.max_jobs is not None and total >= args.max_jobs):
                break
            stop.wait(args.poll_seconds)
    finally:
        engine.dispose()
    print(f"processed {total} job(s)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
