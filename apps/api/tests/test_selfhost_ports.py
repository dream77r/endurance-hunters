"""Check the host bindings that Docker Compose will actually publish."""

import json
import os
import secrets
import subprocess
from pathlib import Path


def _compose(**settings: str) -> subprocess.CompletedProcess[str]:
    root = Path(__file__).resolve().parents[3]
    return subprocess.run(
        ["docker", "compose", "--env-file", ".env.example", "config", "--format", "json"],
        cwd=root,
        env={"PATH": os.environ["PATH"], "HOME": str(Path.home()), **settings},
        capture_output=True,
        text=True,
        check=False,
    )


def test_selfhost_requires_database_credentials():
    missing_password = _compose()
    assert missing_password.returncode != 0
    assert "POSTGRES_PASSWORD" in missing_password.stderr
    missing_url = _compose(POSTGRES_PASSWORD=secrets.token_hex(32), DATABASE_URL="")
    assert missing_url.returncode != 0
    assert "DATABASE_URL" in missing_url.stderr


def test_selfhost_publishes_only_local_http():
    password = secrets.token_hex(32)
    config = _compose(POSTGRES_PASSWORD=password, POSTGRES_USER="tester", POSTGRES_DB="diary")
    assert config.returncode == 0, config.stderr
    services = json.loads(config.stdout)["services"]
    assert services["db"]["environment"]["POSTGRES_PASSWORD"] == password
    assert services["api"]["environment"]["DATABASE_URL"] == (
        f"postgresql+psycopg://tester:{password}@db:5432/diary"
    )
    ports = [
        (service_name, port.get("host_ip"), port["target"])
        for service_name, service in services.items()
        for port in service.get("ports", [])
    ]
    assert ports == [("caddy", "127.0.0.1", 80)]
